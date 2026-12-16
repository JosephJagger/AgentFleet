import type {ControlPlaneDatabase} from './db.js';
import type {Principal} from './auth.js';
import {invariant} from './errors.js';
import {nowIso} from './crypto.js';
import {
  applyHostAntigravityModels,
  antigravityDraftOptionsForModel,
  parseAntigravityCommands,
  parseAntigravityModels,
  parseAntigravityOptions,
  parseAntigravitySettings,
  supportsAntigravitySettings,
  supportsAntigravitySandboxFlag,
} from './antigravity-settings.js';

export class AntigravityPreferencesService {
  constructor(private readonly db:ControlPlaneDatabase){}
  private host(principal:Principal,id:string){
    const host=this.db.get<{managed:number;has_native:number;provider:string;agent_version:string;platform:string;discovery_json:string|null}>(`SELECT s.managed,CASE WHEN EXISTS(SELECT 1 FROM execution_segments e WHERE e.logical_session_id=s.logical_session_id AND e.ended_at IS NULL AND e.native_thread_id IS NOT NULL) THEN 1 ELSE 0 END AS has_native,p.provider,m.agent_version,m.platform,m.discovery_json FROM logical_sessions s JOIN projects p USING(project_id) JOIN machines m ON m.machine_id=s.machine_id WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL AND m.identity_state='active'`,id,principal.workspaceId);
    invariant(host,404,'SESSION_NOT_FOUND','Session was not found');
    invariant(host.provider==='antigravity',400,'ANTIGRAVITY_SESSION_REQUIRED','Settings belong to a Antigravity session');return host;
  }
  /** Native configuration metadata is separate from expiring conversation bodies. */
  record(sessionId:string,payload:unknown,occurredAt:string){
    if(!payload||typeof payload!=='object')return;
    const p=payload as Record<string,unknown>,policy=p.effectivePolicy as Record<string,unknown>|undefined;
    const raw=p.antigravityOptions??policy?.antigravityOptions;
    const rawCommands=p.antigravityCommands??policy?.antigravityCommands;
    if(!Array.isArray(raw)&&!Array.isArray(rawCommands))return;
    const session=this.db.get<{workspace_id:string}>(`SELECT s.workspace_id FROM logical_sessions s JOIN projects p USING(project_id) WHERE logical_session_id=? AND p.provider='antigravity' AND s.deleted_at IS NULL`,sessionId);
    if(!session)return;
    const existing=this.db.get<{options_json:string}>('SELECT options_json FROM antigravity_native_options WHERE workspace_id=? AND logical_session_id=?',session.workspace_id,sessionId);
    const parsedExisting=existing?JSON.parse(existing.options_json):[];
    const options=Array.isArray(raw)?parseAntigravityOptions(raw):parseAntigravityOptions(Array.isArray(parsedExisting)?parsedExisting:parsedExisting?.options);
    const commands=Array.isArray(rawCommands)?parseAntigravityCommands(rawCommands):parseAntigravityCommands(Array.isArray(parsedExisting)?[]:parsedExisting?.commands);
    const stored=commands.length?JSON.stringify({options,commands}):JSON.stringify(options);
    this.db.run(`INSERT INTO antigravity_native_options(workspace_id,logical_session_id,options_json,observed_at) VALUES(?,?,?,?) ON CONFLICT(workspace_id,logical_session_id) DO UPDATE SET options_json=excluded.options_json,observed_at=excluded.observed_at WHERE excluded.observed_at>=antigravity_native_options.observed_at`,session.workspace_id,sessionId,stored,occurredAt);
  }
  read(principal:Principal,id:string){
    const host=this.host(principal,id);
    const saved=this.db.get<{settings_json:string;revision:number}>('SELECT settings_json,revision FROM antigravity_preferences WHERE workspace_id=? AND logical_session_id=?',principal.workspaceId,id);
    const native=this.db.get<{options_json:string;observed_at:string}>('SELECT options_json,observed_at FROM antigravity_native_options WHERE workspace_id=? AND logical_session_id=?',principal.workspaceId,id);
    const rawStored=native?JSON.parse(native.options_json):[];
    let options=parseAntigravityOptions(Array.isArray(rawStored)?rawStored:rawStored?.options);
    const storedCommands=Array.isArray(rawStored)?[]:parseAntigravityCommands(rawStored?.commands);

    const runtime=JSON.parse(host.discovery_json??'{}').agentRuntimes?.antigravity;
    const runtimeCommands=parseAntigravityCommands(runtime?.antigravityCommands);
    const commands=storedCommands.length?storedCommands:runtimeCommands;
    const hostModels=parseAntigravityModels(runtime?.antigravityModels);
    const draft=host.managed===1 && !host.has_native && !native && runtime?.installed && runtime.state==='ready';
    const draftOptions=draft?parseAntigravityOptions(runtime.antigravityDraftOptions):[];
    if(draftOptions.length) options=draftOptions;
    if (runtime?.installed && runtime.state==='ready' && (!native || runtime.modelCatalogReadAt)){
      applyHostAntigravityModels(options,hostModels,!native && Boolean(host.managed) && (!host.has_native || !!runtime.modelCatalogReadAt));
    }
    const models=draftOptions.length?hostModels:[];
    const terminalSandboxSupported=host.platform==='linux'&&supportsAntigravitySettings(host.agent_version,213)&&runtime?.installed===true&&supportsAntigravitySandboxFlag(runtime.version);
    const unsandboxedAutoApprovalSupported=terminalSandboxSupported&&supportsAntigravitySettings(host.agent_version,215);
    const projectEditAutoApprovalSupported=unsandboxedAutoApprovalSupported&&supportsAntigravitySettings(host.agent_version,217);
    const shopifyQueryAutoApprovalSupported=unsandboxedAutoApprovalSupported&&supportsAntigravitySettings(host.agent_version,225);
    const turboSupported=terminalSandboxSupported&&supportsAntigravitySettings(host.agent_version,226);
    const nativePresetsSupported=terminalSandboxSupported&&supportsAntigravitySettings(host.agent_version,227);
    const sandboxAvailable=runtime?.antigravitySandboxAvailable===true||options.some(o=>o.id==='mode'&&o.values.some(v=>v.value==='auto'));
    return {nativePresetsSupported,sandboxAvailable,turboSupported,terminalSandboxSupported,unsandboxedAutoApprovalSupported,projectEditAutoApprovalSupported,shopifyQueryAutoApprovalSupported,settings:saved?parseAntigravitySettings(JSON.parse(saved.settings_json))??null:null,revision:saved?.revision??0,options,models,commands,observedAt:native?.observed_at??null,supported:supportsAntigravitySettings(host.agent_version)};
  }
  validate(principal:Principal,id:string,input:unknown){
    const state=this.read(principal,id),settings=parseAntigravitySettings(input);
    invariant(state.supported,409,'ANTIGRAVITY_AGENT_UPDATE_REQUIRED','Antigravity 会话配置需要 Agent 0.30.178 或更新版本');
    invariant(settings,400,'ANTIGRAVITY_SETTINGS_INVALID','Unsupported Antigravity settings');
    invariant(!settings.terminalSandbox||state.terminalSandboxSupported,409,'ANTIGRAVITY_SANDBOX_UNAVAILABLE','关闭终端沙盒需要 Linux 主机、Agent 0.30.213 和 Antigravity CLI 1.5.18 或更新版本');
    invariant(!settings.autoApproveUnsandboxed||state.unsandboxedAutoApprovalSupported,409,'ANTIGRAVITY_AUTO_APPROVAL_UPDATE_REQUIRED','关闭沙盒后的自动审批需要 Agent 0.30.215 或更新版本');
    invariant(settings.toolPermission!=='always-proceed'||state.turboSupported,409,'ANTIGRAVITY_TURBO_UNAVAILABLE','Turbo 需要 Agent 0.30.226 或更新版本');
    if(settings.toolPermission==='request-review'||settings.toolPermission==='proceed-in-sandbox'){
      invariant(state.nativePresetsSupported,409,'ANTIGRAVITY_AGENT_UPDATE_REQUIRED','Update the host Agent for native permission presets');
      invariant(settings.toolPermission!=='proceed-in-sandbox'||state.sandboxAvailable,409,'ANTIGRAVITY_SANDBOX_UNAVAILABLE','Antigravity terminal sandbox unavailable');
    }
    const options=antigravityDraftOptionsForModel(state.options,state.models,settings.options?.model);
    for(const [id,value] of Object.entries(settings.options??{})){
      if(id==='mode'&&value==='auto'&&(settings.terminalSandbox==='off'||settings.toolPermission))continue;
      const option=options.find(o=>o.id===id);
      invariant(option?.values.some(v=>v.value===value),409,'ANTIGRAVITY_OPTION_UNAVAILABLE','Antigravity 原生选项已变化，请重新读取会话配置');
    }
    return settings;
  }
  write(principal:Principal,id:string,input:Record<string,unknown>){
    return this.db.transaction(()=>{
      const settings=this.validate(principal,id,input.settings),current=this.read(principal,id);
      invariant(Number.isSafeInteger(input.revision)&&input.revision===current.revision,409,'SETTINGS_REVISION_CONFLICT','Settings changed in another browser; reload before saving');
      this.db.run(`INSERT INTO antigravity_preferences(workspace_id,logical_session_id,settings_json,revision,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,logical_session_id) DO UPDATE SET settings_json=excluded.settings_json,revision=excluded.revision,updated_at=excluded.updated_at`,principal.workspaceId,id,JSON.stringify(settings),current.revision+1,nowIso());
      this.db.audit({workspaceId:principal.workspaceId,actorUserId:principal.userId,action:'antigravity.preferences.save',metadata:{sessionId:id,revision:current.revision+1}});
      return this.read(principal,id);
    });
  }
}
