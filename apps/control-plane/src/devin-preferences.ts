import type {ControlPlaneDatabase} from './db.js';
import type {Principal} from './auth.js';
import {invariant} from './errors.js';
import {nowIso} from './crypto.js';
import {parseDevinOptions,parseDevinSettings,supportsDevinSettings} from './devin-settings.js';

export class DevinPreferencesService {
  constructor(private readonly db:ControlPlaneDatabase){}
  private host(principal:Principal,id:string){
    const host=this.db.get<{provider:string;agent_version:string;discovery_json:string|null}>(`SELECT p.provider,m.agent_version,m.discovery_json FROM logical_sessions s JOIN projects p USING(project_id) JOIN machines m ON m.machine_id=s.machine_id WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL AND m.identity_state='active'`,id,principal.workspaceId);
    invariant(host,404,'SESSION_NOT_FOUND','Session was not found');
    invariant(host.provider==='devin',400,'DEVIN_SESSION_REQUIRED','Settings belong to a Devin session');return host;
  }
  /** Native configuration metadata is separate from expiring conversation bodies. */
  record(sessionId:string,payload:unknown,occurredAt:string){
    if(!payload||typeof payload!=='object')return;
    const p=payload as Record<string,unknown>,policy=p.effectivePolicy as Record<string,unknown>|undefined;
    const raw=p.devinOptions??policy?.devinOptions;
    if(!Array.isArray(raw))return;
    const options=parseDevinOptions(raw);
    const session=this.db.get<{workspace_id:string}>(`SELECT s.workspace_id FROM logical_sessions s JOIN projects p USING(project_id) WHERE logical_session_id=? AND p.provider='devin' AND s.deleted_at IS NULL`,sessionId);
    if(!session)return;
    this.db.run(`INSERT INTO devin_native_options(workspace_id,logical_session_id,options_json,observed_at) VALUES(?,?,?,?) ON CONFLICT(workspace_id,logical_session_id) DO UPDATE SET options_json=excluded.options_json,observed_at=excluded.observed_at WHERE excluded.observed_at>=devin_native_options.observed_at`,session.workspace_id,sessionId,JSON.stringify(options),occurredAt);
  }
  read(principal:Principal,id:string){
    const host=this.host(principal,id);
    const models:never[]=[];
    const saved=this.db.get<{settings_json:string;revision:number}>('SELECT settings_json,revision FROM devin_preferences WHERE workspace_id=? AND logical_session_id=?',principal.workspaceId,id);
    const native=this.db.get<{options_json:string;observed_at:string}>('SELECT options_json,observed_at FROM devin_native_options WHERE workspace_id=? AND logical_session_id=?',principal.workspaceId,id);
    const options=parseDevinOptions(native?JSON.parse(native.options_json):[]);

    return {settings:saved?parseDevinSettings(JSON.parse(saved.settings_json))??null:null,revision:saved?.revision??0,options,models,observedAt:native?.observed_at??null,supported:supportsDevinSettings(host.agent_version)};
  }
  validate(principal:Principal,id:string,input:unknown){
    const state=this.read(principal,id),settings=parseDevinSettings(input);
    invariant(state.supported,409,'DEVIN_AGENT_UPDATE_REQUIRED','Devin 会话配置需要 Agent 0.30.183 或更新版本');
    invariant(settings,400,'DEVIN_SETTINGS_INVALID','Unsupported Devin settings');
    const options=state.options;
    for(const [id,value] of Object.entries(settings.options??{})){
      const option=options.find(o=>o.id===id);
      invariant(option?.values.some(v=>v.value===value),409,'DEVIN_OPTION_UNAVAILABLE','Devin 原生选项已变化，请重新读取会话配置');
    }
    return settings;
  }
  write(principal:Principal,id:string,input:Record<string,unknown>){
    return this.db.transaction(()=>{
      const settings=this.validate(principal,id,input.settings),current=this.read(principal,id);
      invariant(Number.isSafeInteger(input.revision)&&input.revision===current.revision,409,'SETTINGS_REVISION_CONFLICT','Settings changed in another browser; reload before saving');
      this.db.run(`INSERT INTO devin_preferences(workspace_id,logical_session_id,settings_json,revision,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,logical_session_id) DO UPDATE SET settings_json=excluded.settings_json,revision=excluded.revision,updated_at=excluded.updated_at`,principal.workspaceId,id,JSON.stringify(settings),current.revision+1,nowIso());
      this.db.audit({workspaceId:principal.workspaceId,actorUserId:principal.userId,action:'devin.preferences.save',metadata:{sessionId:id,revision:current.revision+1}});
      return this.read(principal,id);
    });
  }
}
