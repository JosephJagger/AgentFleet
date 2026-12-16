import { visibleProject } from "./panel-visibility.js";
import { pendingCommits } from "./pending-commits.js";
import {retryRecoveryTarget,completeRetryRecovery} from "./session-recovery-state.js";
import { parseManagedEligibility } from "./managed-provider.js";
import { parseProviderRuntimeRequest,parseProviderRuntimeState } from "./provider-runtime-policy.js";
import { assertProviderCanCreateSession, isProviderId, type ProviderId } from "./provider-catalog.js";
import { parseHostCodexOperation, sanitizeCodexResult } from "./codex-operations.js";
import { CloudImages } from "./cloud-images.js";
import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import { invariant } from "./errors.js";
import { parseWorktreeTarget } from "./worktrees.js";
import { futureIso, newId, nowIso } from "./crypto.js";

export const MAINTENANCE_TYPES = ["directory.changes","provider.runtime","connection.repair", "catalog.refresh", "agent.update", "runtime.reconnect", "diagnostics.collect", "session.reconcile", "commands.reconcile", "images.preview", "images.clean", "project.add", "codex.host", "versions.preview", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"] as const;
export type MaintenanceType = (typeof MAINTENANCE_TYPES)[number];

interface OperationRow {
  operation_id: string;
  machine_id: string;
  type: string;
  state: string;
  request_json: string | null;
  result_json: string | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

/** Reject first-time takeovers before dispatch, including the legacy Claude configuration route. */
export function requireFirstManagedAdmission(discovery:Record<string,unknown>,request:ReturnType<typeof parseProviderRuntimeRequest>) {
  const provider=request.action==='install-managed'?request.provider:request.action==='configure'&&request.mode!=='host'?'claude':undefined;
  if(!provider)return;
  const policy=parseProviderRuntimeState(discovery.providerRuntimePolicy);
  const managed=provider==='grok'?typeof discovery.managedGrokVersion==='string'&&/^\d+\.\d+\.\d+$/.test(discovery.managedGrokVersion):Boolean(policy?.current&&policy.mode!=='host');
  if(managed)return;
  invariant(discovery.managedEligibilitySupport===true,409,'AGENT_CAPABILITY_UNAVAILABLE','请先更新连接服务以检查安装与授权');
  const checks=discovery.managedEligibility as Record<string,unknown>|undefined;
  const check=parseManagedEligibility(checks?.[provider]);
  invariant(check?.state!=='not_installed',409,'PROVIDER_NOT_INSTALLED','请先在主机安装并完成登录授权');
  invariant(check?.state!=='login_required',409,'PROVIDER_LOGIN_REQUIRED','请先在主机完成登录授权');
  invariant(check?.state==='ready'&&Date.now()-Date.parse(check.checkedAt)<=6*60_000,409,'PROVIDER_AUTH_UNVERIFIED','暂时无法核验授权，请先重新检查安装与登录状态');
}

// Fold this indexed probe into existing reads, including an empty heartbeat.
const EXPIRY_DUE = `CASE WHEN EXISTS (SELECT 1 FROM machine_operations WHERE expires_at<=? AND
  (state IN ('accepted','running') OR (type='directory.changes' AND result_json IS NOT NULL))) THEN 1 ELSE 0 END`;

export class MaintenanceService {
  constructor(private readonly db: ControlPlaneDatabase) {}

  create(principal: Principal, machineId: string, type: string, mutationId: string, logicalSessionId?: string, previewOperationId?: string, projectTarget?: { provider?: ProviderId; providers?: ProviderId[]; path: string; alias: string; createDirectory: boolean }, nativeRequest?: unknown, admit?: () => void): Record<string, unknown> {
    invariant(MAINTENANCE_TYPES.includes(type as MaintenanceType),400,"INVALID_OPERATION","Unsupported machine operation");
    invariant(mutationId.length>=8 && mutationId.length<=200,400,"INVALID_MUTATION_ID","clientMutationId must be between 8 and 200 characters");
    let hostRequest: ReturnType<typeof parseHostCodexOperation> | undefined;
    if (type === "codex.host") { try { hostRequest = parseHostCodexOperation(nativeRequest); } catch { invariant(false,400,"INVALID_CODEX_OPERATION","此操作或参数不适用于主机级管理"); } }
    const modelsOnly = type === "catalog.refresh" && nativeRequest !== undefined;
    const catalogRequest = nativeRequest as {provider?:unknown;modelsOnly?:unknown}|null;
    const modelProvider = modelsOnly ? catalogRequest?.provider : undefined;
    if (modelsOnly) invariant(nativeRequest !== null && typeof nativeRequest === "object" && !Array.isArray(nativeRequest) && Object.keys(nativeRequest).every(key=>key==="modelsOnly" || key==="provider") && (modelProvider===undefined || modelProvider==="antigravity") && catalogRequest?.modelsOnly === true && logicalSessionId === undefined && previewOperationId === undefined && projectTarget === undefined,400,"INVALID_OPERATION_TARGET","Invalid model refresh request");
    const worktreeRequest = type.startsWith("worktree.") ? parseWorktreeTarget(type, nativeRequest) : undefined;
    const providerRequest = type === "provider.runtime" ? (() => {try{return parseProviderRuntimeRequest(nativeRequest);}catch{invariant(false,400,"INVALID_PROVIDER_RUNTIME_REQUEST","Invalid provider runtime request");}})() : undefined;
    return this.db.transaction(()=>{
      const previous=this.db.get<{operation_id:string;type:string;request_json:string|null}>("SELECT operation_id,type,request_json FROM machine_operations WHERE machine_id=? AND actor_client_session_id=? AND client_mutation_id=?",machineId,principal.clientSessionId,mutationId);
      if(previous) {
        const previousRequest = previous.request_json ? JSON.parse(previous.request_json) : {};
        invariant(previous.type===type && (type!=="catalog.refresh" || ((previousRequest.modelsOnly === true) === modelsOnly && previousRequest.provider === modelProvider)) && (type!=="directory.changes" || previousRequest.reminderId === (nativeRequest as {reminderId?:string}|undefined)?.reminderId) && (type!=="session.reconcile" || previousRequest.mode === (nativeRequest as {mode?:string}|undefined)?.mode) && (type!=="provider.runtime" || JSON.stringify(previousRequest)===JSON.stringify(providerRequest)) && (type!=="codex.host" || JSON.stringify(previousRequest)===JSON.stringify(hostRequest)) && (type!=="images.clean" || previousRequest.previewOperationId===previewOperationId) && previousRequest.logicalSessionId === logicalSessionId && (type!=="project.add" || JSON.stringify(previousRequest)===JSON.stringify(projectTarget)) && (!worktreeRequest || JSON.stringify(previousRequest)===JSON.stringify(worktreeRequest)),409,"IDEMPOTENCY_KEY_REUSE","clientMutationId belongs to another operation");
        return this.get(principal,previous.operation_id);
      }
      admit?.();
      const machine=this.db.get<{identity_state:string;security_state:string;reachability:string;maintenance_types_json:string;agent_version:string;discovery_json:string|null}>("SELECT identity_state,security_state,reachability,maintenance_types_json,agent_version,discovery_json FROM machines WHERE machine_id=? AND workspace_id=?",machineId,principal.workspaceId);
      invariant(machine,404,"MACHINE_NOT_FOUND","Machine was not found");
      invariant(machine.identity_state==="active",409,"MACHINE_REVOKED","Machine was removed");
      invariant(machine.reachability==="online",409,"MACHINE_OFFLINE","Machine must be online");
      invariant((JSON.parse(machine.maintenance_types_json) as string[]).includes(type),409,"AGENT_CAPABILITY_UNAVAILABLE","Update the connection service to use this operation");
      if (worktreeRequest?.branch !== undefined) {
        const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(machine.agent_version)?.slice(1).map(Number);
        invariant(version && (version[0]! > 0 || version[1]! > 30 || version[1] === 30 && version[2]! >= 141), 409, "AGENT_CAPABILITY_UNAVAILABLE", "请更新主机连接服务至 0.30.141 或更新版本，以使用自定义分支名称");
      }
      let target: Record<string,unknown> | null = null;
      if (modelsOnly) {
        const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(machine.agent_version)?.slice(1).map(Number);
        invariant(version && (version[0]! > 0 || version[1]! > 30 || version[1] === 30 && version[2]! >= 174),409,"AGENT_CAPABILITY_UNAVAILABLE","请先更新主机连接服务至 0.30.174 或更新版本，再重试加载模型。");
        invariant(!this.db.get("SELECT 1 FROM machine_operations WHERE machine_id=? AND type='catalog.refresh' AND state IN ('accepted','running') AND expires_at>? LIMIT 1",machineId,nowIso()),409,"CATALOG_REFRESH_PENDING","模型正在加载，请稍后重试。");
        if (modelProvider) {
          invariant(version && (version[0]!>0 || version[1]!>30 || version[1]===30 && version[2]!>=194),409,"AGENT_CAPABILITY_UNAVAILABLE","请更新主机连接服务至 0.30.194 或更高版本，再读取最新模型。");
        }
        target = {modelsOnly:true,...(modelProvider?{provider:modelProvider}:{})};
      } else if(type === "directory.changes") {
        const request=nativeRequest as Record<string,unknown>|undefined;
        invariant(request&&Object.keys(request).length===1&&typeof request.reminderId==="string"&&logicalSessionId===undefined&&previewOperationId===undefined&&projectTarget===undefined,400,"INVALID_OPERATION_TARGET","Invalid directory request");
        const item=pendingCommits(this.db,principal,Date.now(),true).find(item=>item.id===request.reminderId&&item.machineId===machineId);
        invariant(item,409,"REMINDER_CHANGED","提醒已变化，请刷新后重试");
        const project=this.db.get<{external_id:string;sync_content:number}>("SELECT external_id,sync_content FROM projects WHERE project_id=? AND workspace_id=?",item.projectId,principal.workspaceId)!;
        invariant(project.sync_content===1,409,"CONTENT_SYNC_DISABLED","请先开启此项目的内容同步");
        target={reminderId:item.id,projectId:item.projectId,projectExternalId:project.external_id,cwd:item.projects[0]!.cwd};
      } else if(type === "provider.runtime") {
        invariant(logicalSessionId === undefined && previewOperationId === undefined && projectTarget === undefined,400,"INVALID_OPERATION_TARGET","Runtime management does not accept session or project targets");
        invariant(!this.db.get("SELECT 1 FROM machine_operations WHERE machine_id=? AND type IN ('provider.runtime','agent.update','versions.clean') AND state IN ('accepted','running','unknown') LIMIT 1",machineId),409,"PROVIDER_OPERATION_PENDING","Wait for the previous runtime operation to finish");
        if(providerRequest?.action==='install-managed'||providerRequest?.action==='cancel-managed'||providerRequest?.action==='rollback-managed')invariant(JSON.parse(machine.discovery_json??'{}').managedProviderSupport===true,409,'AGENT_CAPABILITY_UNAVAILABLE','请先更新主机连接服务以管理托管版本');

        if(providerRequest?.action==='update-native'){
          const v=/^(\d+)\.(\d+)\.(\d+)$/.exec(machine.agent_version)?.slice(1).map(Number);
          invariant(v&&(v[0]!>0||v[1]!>30||v[1]===30&&v[2]!>=186),409,'AGENT_CAPABILITY_UNAVAILABLE','请先更新连接服务至 0.30.186 或更高版本');
          const native=JSON.parse(machine.discovery_json??'{}').agentRuntimes?.antigravity;
          invariant(native?.installed===true,409,'PROVIDER_NOT_INSTALLED','请先在主机安装 Antigravity');
          invariant(native.version===providerRequest.expectedVersion,409,'PROVIDER_VERSION_CHANGED','实际版本已变化，请刷新后重试');
        }
        requireFirstManagedAdmission(JSON.parse(machine.discovery_json??'{}'),providerRequest!);
        target={...providerRequest!};
      } else if(type === "versions.preview" || type === "versions.clean") {
        invariant(logicalSessionId === undefined && previewOperationId === undefined && nativeRequest === undefined && projectTarget === undefined,400,"INVALID_OPERATION_TARGET","版本清理不接受目录或会话参数");
        invariant(!this.db.get("SELECT 1 FROM machine_operations WHERE machine_id=? AND type IN ('versions.preview','versions.clean','agent.update') AND state IN ('accepted','running','unknown') LIMIT 1", machineId),409,"VERSION_CLEANUP_BUSY","版本检查或升级正在进行，请稍后重试");
      } else if(type === "codex.host") {
        invariant(logicalSessionId === undefined && previewOperationId === undefined,400,"INVALID_OPERATION_TARGET","Host operations do not accept a session target");
        invariant(!this.db.get("SELECT 1 FROM machine_operations WHERE machine_id=? AND type='codex.host' AND state IN ('accepted','running','unknown') LIMIT 1", machineId),409,"CODEX_OPERATION_PENDING","Wait for the previous host operation to be confirmed");
        target={...hostRequest!};
      } else if(type === "connection.repair") {
        invariant(logicalSessionId === undefined && previewOperationId === undefined,400,"INVALID_OPERATION_TARGET","Connection repair does not accept a session target");
        const connection = this.db.get<{app_server_epoch:string}>("SELECT app_server_epoch FROM agent_connections WHERE machine_id=? AND disconnected_at IS NULL AND app_server_epoch IS NOT NULL ORDER BY transport_generation DESC LIMIT 1",machineId);
        invariant(connection,409,"MACHINE_RECONNECTING","Wait for the host to finish reconnecting");
        const sessions=this.db.all<{logical_session_id:string;content_epoch:number;execution_segment_id:string;native_thread_id:string;native_turn_id:string;bound_app_server_epoch:string}>(`SELECT s.logical_session_id,s.content_epoch,e.execution_segment_id,e.native_thread_id,r.native_turn_id,r.bound_app_server_epoch
          FROM project_turn_reservations r JOIN logical_sessions s ON s.logical_session_id=r.logical_session_id
          JOIN execution_segments e ON e.logical_session_id=s.logical_session_id AND e.ended_at IS NULL
          WHERE s.machine_id=? AND r.binding_state='bound' AND r.native_turn_id IS NOT NULL AND r.bound_app_server_epoch IS NOT NULL
            AND r.bound_app_server_epoch<>? ORDER BY r.updated_at LIMIT 50`,machineId,connection.app_server_epoch);
        const commands=this.db.all<{command_id:string}>(`SELECT c.command_id FROM commands c JOIN command_projection p USING(command_id)
          JOIN logical_sessions s USING(logical_session_id) WHERE s.machine_id=? AND p.state='unknown' ORDER BY c.created_at LIMIT 20`,machineId).map(row=>row.command_id);
        const supersededMaintenanceOperationIds=this.db.all<{operation_id:string}>(`SELECT operation_id FROM machine_operations
          WHERE machine_id=? AND state IN ('succeeded','failed','unknown','expired') ORDER BY updated_at DESC LIMIT 50`,machineId).map(row=>row.operation_id);
        target={appServerEpoch:connection.app_server_epoch,commands,supersededMaintenanceOperationIds,sessions:sessions.map(row=>({logicalSessionId:row.logical_session_id,contentEpoch:row.content_epoch,executionSegmentId:row.execution_segment_id,nativeThreadId:row.native_thread_id,nativeTurnId:row.native_turn_id,previousAppServerEpoch:row.bound_app_server_epoch}))};
      } else if(worktreeRequest) {
        invariant(logicalSessionId === undefined && previewOperationId === undefined && projectTarget === undefined,400,"INVALID_OPERATION_TARGET","Worktree operations do not accept session targets");
        if (type === "worktree.create" && isProviderId(worktreeRequest.provider)) {
          assertProviderCanCreateSession(worktreeRequest.provider, machine.discovery_json);
        }
        target={...worktreeRequest};
      } else if(type === "project.add") {
        invariant(projectTarget,400,"PROJECT_TARGET_REQUIRED","Project path and alias are required");
        invariant(projectTarget.path.length > 0 && projectTarget.path.length <= 4096,400,"PROJECT_PATH_INVALID","Project path is required");
        invariant(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(projectTarget.alias),400,"PROJECT_ALIAS_INVALID","Project alias must use letters, numbers, dot, underscore, or dash");
        invariant(logicalSessionId === undefined && previewOperationId === undefined,400,"INVALID_OPERATION_TARGET","Project creation does not accept a session target");
        if (projectTarget.providers) {
          invariant(machine.security_state === "normal", 409, "MACHINE_READ_ONLY", "主机当前为只读状态");
          const available: unknown = JSON.parse(machine.discovery_json ?? "{}").projectRegistrationProviders;
          invariant(Array.isArray(available), 409, "AGENT_CAPABILITY_UNAVAILABLE", "请先更新主机连接服务以支持多智能体项目");
          invariant(projectTarget.providers.length > 0 && new Set(projectTarget.providers).size === projectTarget.providers.length &&
            projectTarget.providers.every(provider => provider !== "cursor" && available.includes(provider)), 409, "AGENT_CAPABILITY_UNAVAILABLE", "所选智能体的主机识别状态已变化，请刷新后重试");
        }
        target=projectTarget;
      } else if(type === "images.preview" || type === "images.clean") {
        invariant(typeof logicalSessionId === "string",400,"IMAGE_TARGET_REQUIRED","请选择有图会话");
        target=new CloudImages(this.db).target(principal,machineId,logicalSessionId);
        if(type === "images.clean") {
          const preview=this.db.get<{request_json:string;result_json:string;expires_at:string}>("SELECT request_json,result_json,expires_at FROM machine_operations WHERE operation_id=? AND machine_id=? AND workspace_id=? AND type='images.preview' AND state='succeeded'",previewOperationId??"",machineId,principal.workspaceId);
          invariant(preview && Date.parse(preview.expires_at)>Date.now(),409,"IMAGE_PREVIEW_REQUIRED","请先预览，再确认清理");
          const request=JSON.parse(preview.request_json);const result=JSON.parse(preview.result_json);
          invariant(JSON.stringify(request)===JSON.stringify(target) && result.threadId===target.nativeThreadId && Array.isArray(result.targets) && (Array.isArray(result.attachmentTargets) || !(target.attachments as unknown[])?.length) && (!result.targets.length || typeof result.beforeSha256==="string"),409,"IMAGE_SCOPE_CHANGED","会话附件已变化，请重新预览");
          target={...target,...(typeof result.beforeSha256==="string"?{expectedDigest:result.beforeSha256}:{}),turns:result.targets,previewOperationId};
        }
      } else if(type === "session.reconcile") {
        const retry = nativeRequest && typeof nativeRequest === 'object' && (nativeRequest as any).mode === 'retry';
        invariant(nativeRequest === undefined || JSON.stringify(nativeRequest) === '{"mode":"dismiss"}' || Boolean(retry),400,"INVALID_RECOVERY_MODE","Invalid recovery mode");
        const dismiss = nativeRequest !== undefined;
        if (dismiss) invariant(admit,400,"RECOVERY_PREFLIGHT_REQUIRED","Use the session recovery endpoint");
        if (dismiss) invariant(JSON.parse(machine.discovery_json??'{}')[retry ? "sessionRecoveryRetry" : "sessionRecoveryDismiss"]===true,409,"RECOVERY_UPDATE_REQUIRED","请更新主机连接服务后使用重试恢复");
        invariant(typeof logicalSessionId === "string",400,"RECOVERY_TARGET_REQUIRED","Choose a session to recover");
        const session=this.db.get<{logical_session_id:string;project_id:string;content_epoch:number;execution_segment_id:string;native_thread_id:string|null}>(`SELECT s.logical_session_id,s.project_id,s.content_epoch,e.execution_segment_id,e.native_thread_id FROM logical_sessions s JOIN execution_segments e ON e.logical_session_id=s.logical_session_id AND e.ended_at IS NULL WHERE s.logical_session_id=? AND s.machine_id=? AND s.workspace_id=?`,logicalSessionId,machineId,principal.workspaceId);
        invariant(session && (retry || session.native_thread_id),404,"SESSION_NOT_FOUND","Session was not found on this host");
        invariant(retry || !this.db.get("SELECT 1 FROM commands c JOIN command_projection p USING(command_id) WHERE c.logical_session_id=? AND p.state IN ('unknown','accepted','dispatching') LIMIT 1",logicalSessionId),409,"RECOVERY_RECEIPT_UNKNOWN","仍有结果待确认的操作，请先核验原操作回执");
        const connection = this.db.get<{app_server_epoch:string}>("SELECT app_server_epoch FROM agent_connections WHERE machine_id=? AND disconnected_at IS NULL AND app_server_epoch IS NOT NULL ORDER BY transport_generation DESC LIMIT 1",machineId);
        invariant(connection,409,"MACHINE_RECONNECTING","Wait for the host to finish reconnecting");
        const reservation=this.db.get<{logical_session_id:string;native_turn_id:string|null;bound_app_server_epoch:string|null;binding_state:string}>("SELECT logical_session_id,native_turn_id,bound_app_server_epoch,binding_state FROM project_turn_reservations WHERE project_id=?",session.project_id);
        const recoverableReservation=reservation?.logical_session_id===session.logical_session_id && reservation.binding_state==="bound" && typeof reservation.native_turn_id==="string" && typeof reservation.bound_app_server_epoch==="string" && reservation.bound_app_server_epoch!==connection.app_server_epoch;
        if (dismiss && !retry) invariant(recoverableReservation,409,"RECOVERY_TARGET_CHANGED","会话状态已变化，请重新点击重试恢复");
        target=retry ? retryRecoveryTarget(this.db,session.logical_session_id,String((nativeRequest as any).token)) : {...(dismiss?{mode:"dismiss"}:{}),appServerEpoch:connection.app_server_epoch,logicalSessionId:session.logical_session_id,contentEpoch:session.content_epoch,executionSegmentId:session.execution_segment_id,nativeThreadId:session.native_thread_id,...(recoverableReservation?{nativeTurnId:reservation.native_turn_id,previousAppServerEpoch:reservation.bound_app_server_epoch}:{})};
      } else invariant(logicalSessionId === undefined,400,"INVALID_OPERATION_TARGET","This operation does not accept a session target");
      const timestamp=nowIso();const operationId=newId("op");
      const expiresAt = futureIso(modelsOnly ? 60 : ["directory.changes","codex.host","connection.repair","session.reconcile","images.preview","images.clean","versions.preview","versions.clean"].includes(type) ? 300 : 3600);
      this.db.run("INSERT INTO machine_operations(operation_id,machine_id,workspace_id,actor_client_session_id,client_mutation_id,type,state,created_at,updated_at,expires_at,request_json) VALUES(?,?,?,?,?,?,'accepted',?,?,?,?)",
        operationId,machineId,principal.workspaceId,principal.clientSessionId,mutationId,type,timestamp,timestamp,expiresAt,target ? JSON.stringify(target) : null);
      this.db.audit({workspaceId:principal.workspaceId,actorUserId:principal.userId,actorClientSessionId:principal.clientSessionId,machineId,action:"machine.operation.request",metadata:{operationId,type}});
      return { operationId, machineId, type, state: "accepted", result: null, error: null, createdAt: timestamp, updatedAt: timestamp, expiresAt };
    });
  }

  get(principal: Principal, operationId: string): Record<string, unknown> {
    const read = () => this.db.get<OperationRow>("SELECT * FROM machine_operations WHERE operation_id=? AND workspace_id=?",operationId,principal.workspaceId);
    let row = read();
    // Polling a live operation only needs its own row. Heartbeat offers still
    // sweep all operations, including previews no longer being viewed.
    if (row && row.expires_at <= nowIso() && (row.state === "accepted" || row.state === "running"
      || (row.type === "directory.changes" && row.result_json !== null))) {
      this.expire();
      row = read();
    }
    invariant(row,404,"OPERATION_NOT_FOUND","Operation was not found");
    return this.present(principal, row);
  }

  private present(principal: Principal, row: OperationRow): Record<string, unknown> {
    let result = row.result_json ? JSON.parse(row.result_json) : null;
    if (row.type === "catalog.refresh" && row.state === "succeeded" && result?.modelCatalogReadAt && row.expires_at > nowIso()) {
      const provider=JSON.parse(row.request_json ?? "{}").provider;
      if (provider==="antigravity") {
        const machine=this.db.get<{discovery_json:string|null}>("SELECT discovery_json FROM machines WHERE machine_id=? AND workspace_id=?",row.machine_id,principal.workspaceId);
        const reported=JSON.parse(machine?.discovery_json ?? "{}").agentRuntimes?.[provider]?.modelCatalogReadAt;
        result.catalogReported=typeof reported==="string" && reported>=result.modelCatalogReadAt;
      }
    }
    if (row.type === "directory.changes" && result !== null) {
      const target=JSON.parse(row.request_json ?? "{}");
      if (!this.db.get(`SELECT 1 FROM projects p WHERE p.project_id=? AND p.workspace_id=? AND p.sync_content=1 AND p.worktree_removed=0 AND ${visibleProject()}`, target.projectId, principal.workspaceId)) result=null;
    }
    if (row.state === "succeeded" && ["worktree.create", "project.add"].includes(row.type) && result && typeof result === "object" && !Array.isArray(result)) {
      // The host knows its external ID; only the registry can resolve the panel
      // project. Resolve on read so a result arriving before hello also catches up.
      delete result.projectId;
      if (row.type === "project.add" && Array.isArray(result.projects)) {
        const target = JSON.parse(row.request_json ?? "{}");
        const requested: { provider: ProviderId; externalId: string }[] = result.projects.flatMap((item: unknown) => {
          if (!item || typeof item !== "object" || !("provider" in item) || !isProviderId(item.provider)
            || !Array.isArray(target.providers) || !target.providers.includes(item.provider)
            || !("projectExternalId" in item) || typeof item.projectExternalId !== "string") return [];
          return [{ provider: item.provider, externalId: item.projectExternalId }];
        });
        const externalIds = [...new Set(requested.map(item => item.externalId))];
        const matches = externalIds.length ? this.db.all<{project_id: string; external_id: string; provider: string; visible: number}>(
          `SELECT p.project_id,p.external_id,p.provider,CASE WHEN ${visibleProject()} THEN 1 ELSE 0 END AS visible FROM projects p
           WHERE p.workspace_id=? AND p.machine_id=? AND p.worktree_removed=0 AND p.external_id IN (${externalIds.map(() => "?").join(",")})`,
          principal.workspaceId, row.machine_id, ...externalIds,
        ) : [];
        const projects = new Map(matches.map(project => [project.external_id, project]));
        result.projects = requested.map(({ provider, externalId }) => {
          const project = projects.get(externalId);
          return { provider, ...(project?.provider === provider ? { projectId: project.project_id, visible: project.visible === 1 } : {}) };
        });
      }
      if (typeof result.projectExternalId === "string") {
        const target = row.request_json ? JSON.parse(row.request_json) : {};
        const project = this.db.get<{ project_id: string }>(
          "SELECT project_id FROM projects WHERE workspace_id=? AND machine_id=? AND external_id=? AND provider=? AND worktree_removed=0",
          principal.workspaceId, row.machine_id, result.projectExternalId, target.provider ?? "codex",
        );
        if (project) result.projectId = project.project_id;
      }
    }
    return {operationId:row.operation_id,machineId:row.machine_id,type:row.type,state:row.state,result,error:row.error_json?JSON.parse(row.error_json):null,createdAt:row.created_at,updatedAt:row.updated_at,expiresAt:row.expires_at};
  }

  list(principal: Principal, machineId: string): Record<string, unknown>[] {
    const timestamp = nowIso();
    const host = this.db.get<{due:number}>(`SELECT ${EXPIRY_DUE} AS due FROM machines WHERE machine_id=? AND workspace_id=?`,
      timestamp, machineId, principal.workspaceId);
    invariant(host,404,"MACHINE_NOT_FOUND","Machine was not found");
    if (host.due) this.expire(timestamp);
    const rows = this.db.all<OperationRow>(
      "SELECT * FROM machine_operations WHERE machine_id=? AND workspace_id=? AND type!='directory.changes' ORDER BY created_at DESC LIMIT 100",
      machineId, principal.workspaceId);
    return rows.map(row => this.present(principal, row));
  }

  offers(machineId: string): Record<string, unknown>[] {
    const timestamp = nowIso();
    type Offer = {operation_id:string;type:string;expires_at:string;request_json:string|null};
    const rows = this.db.all<({due:number} & (Offer | {operation_id:null}))>(
      `SELECT probe.due,op.operation_id,op.type,op.expires_at,op.request_json
       FROM (SELECT ${EXPIRY_DUE} AS due) probe
       LEFT JOIN machine_operations op ON op.machine_id=? AND op.state IN ('accepted','running') AND op.expires_at>?
       ORDER BY op.created_at LIMIT 25`, timestamp, machineId, timestamp);
    if (rows[0]?.due) this.expire(timestamp);
    const pending = rows.filter(row => row.operation_id !== null);
    if (!pending.length) return [];
    const discovery = pending.some(row => row.type === "project.add") ? ",discovery_json" : "";
    const machine=this.db.get<{maintenance_types_json:string;discovery_json?:string|null}>(`SELECT maintenance_types_json${discovery} FROM machines WHERE machine_id=? AND identity_state='active'`,machineId);
    const supported:string[]=machine?JSON.parse(machine.maintenance_types_json):[];
    const batchProjectSupport = machine?.discovery_json && Array.isArray(JSON.parse(machine.discovery_json).projectRegistrationProviders);
    return pending
      .filter(row=>supported.includes(row.type) &&
        (row.type !== "project.add" || batchProjectSupport || !Array.isArray(JSON.parse(row.request_json ?? "{}").providers)))
      .map(row=>({type:"maintenance.offer",operationId:row.operation_id,operationType:row.type,expiresAt:row.expires_at,...(row.request_json ? {recoveryTarget:JSON.parse(row.request_json)} : {}),
        ...(row.type === "commands.reconcile" ? {commands:this.db.all<{command_id:string}>(
          `SELECT c.command_id FROM commands c JOIN command_projection p ON p.command_id=c.command_id JOIN logical_sessions s ON s.logical_session_id=c.logical_session_id
           WHERE s.machine_id=? AND p.state='unknown' ORDER BY c.created_at LIMIT 20`,machineId).map(c=>c.command_id)} : {})}));
  }

  private expire(timestamp = nowIso()): void {
    // Preview content is short-lived and excluded from routine operation lists.
    this.db.run("UPDATE machine_operations SET result_json=NULL WHERE type='directory.changes' AND result_json IS NOT NULL AND expires_at<=?",timestamp);
    this.db.run(`UPDATE machine_operations SET state=CASE WHEN state='accepted' THEN 'expired' ELSE 'unknown' END,
      error_json=?,updated_at=? WHERE state IN ('accepted','running') AND expires_at<=?`,
      JSON.stringify({code:"OPERATION_EXPIRED",message:"操作有效期已过；未执行的操作不会在重连后自动运行"}),timestamp,timestamp);
  }

  result(machineId: string, operationId: string, state: string, result: unknown, error: unknown): boolean {
    this.expire();
    invariant(["running","succeeded","failed"].includes(state),400,"INVALID_OPERATION_STATE","Invalid machine operation state");
    const row=this.db.get<{state:string;workspace_id:string;type:string;request_json:string|null}>("SELECT state,workspace_id,type,request_json FROM machine_operations WHERE operation_id=? AND machine_id=?",operationId,machineId);
    invariant(row,404,"OPERATION_NOT_FOUND","Operation does not belong to this machine");
    invariant(row.state!=="expired",409,"OPERATION_EXPIRED","Operation expired before execution");
    if(row.state==="unknown" && state==="running") return false;
    if(["succeeded","failed"].includes(row.state)) {
      invariant(row.state===state,409,"OPERATION_ALREADY_TERMINAL","Operation already completed with a different outcome");return false;
    }
    const resultJson=result===undefined?null:JSON.stringify(result);
    invariant(resultJson===null||Buffer.byteLength(resultJson)<=(row.type==="directory.changes"?512_000:32_000),400,"OPERATION_RESULT_TOO_LARGE","Operation result exceeds limit");
    let safeError: {code:string;message:string}|null=null;
    if(error!==undefined&&error!==null) {
      invariant(typeof error==="object"&&!Array.isArray(error),400,"INVALID_OPERATION_ERROR","error must be an object");
      const value=error as Record<string,unknown>;
      safeError={code:typeof value.code==="string"?value.code.slice(0,100):"OPERATION_FAILED",message:typeof value.message==="string"?value.message.slice(0,2000):"主机操作失败"};
    }
    this.db.transaction(() => {
      let persistedResult=row.type === "codex.host" && state === "succeeded" ? JSON.stringify({ codexResult: sanitizeCodexResult((result as Record<string,unknown>)?.codexResult) }) : resultJson;
      if(row.type === "images.clean" && state === "succeeded" && row.request_json && result && typeof result === "object") {
        persistedResult=JSON.stringify(new CloudImages(this.db).complete(machineId,JSON.parse(row.request_json),result as Record<string,unknown>));
      }
      if (row.type === "session.reconcile" && state === "succeeded" && row.request_json && result && typeof result === "object") {
        const proof=result as Record<string,unknown>; const target=JSON.parse(row.request_json);
        if(target.mode === "retry") {
          if(proof.recovered===true && !completeRetryRecovery(this.db,machineId,row.workspace_id,operationId,target,proof)) persistedResult=JSON.stringify({...proof,recovered:false,reason:"会话状态已变化，请重新点击重试恢复"});
        } else if (proof.recovered === true) {
          const session=this.db.get<{project_id:string;active_turn_id:string|null}>(`SELECT s.project_id,s.active_turn_id FROM logical_sessions s JOIN execution_segments e ON e.logical_session_id=s.logical_session_id AND e.ended_at IS NULL JOIN agent_connections a ON a.machine_id=s.machine_id AND a.disconnected_at IS NULL WHERE s.logical_session_id=? AND s.machine_id=? AND s.workspace_id=? AND s.content_epoch=? AND e.execution_segment_id=? AND e.native_thread_id=? AND a.app_server_epoch=?`,target.logicalSessionId,machineId,row.workspace_id,target.contentEpoch,target.executionSegmentId,target.nativeThreadId,target.appServerEpoch);
          const pending=this.db.get("SELECT 1 FROM commands c JOIN command_projection p USING(command_id) WHERE c.logical_session_id=? AND p.state IN ('unknown','accepted','dispatching') LIMIT 1",target.logicalSessionId);
          const reservation=session?this.db.get<{logical_session_id:string;native_turn_id:string|null;bound_app_server_epoch:string|null;binding_state:string}>("SELECT logical_session_id,native_turn_id,bound_app_server_epoch,binding_state FROM project_turn_reservations WHERE project_id=?",session.project_id):undefined;
          const valid = session && !pending && proof.nativeThreadId === target.nativeThreadId && typeof proof.nativeTurnId === "string" && ["completed","failed","interrupted"].includes(String(proof.status)) && (!session.active_turn_id || session.active_turn_id === proof.nativeTurnId) && (!reservation || (reservation.logical_session_id === target.logicalSessionId && reservation.native_turn_id === proof.nativeTurnId && reservation.binding_state === "bound" && reservation.bound_app_server_epoch === proof.previousAppServerEpoch));
          if (valid) {
            this.db.run("DELETE FROM project_turn_reservations WHERE project_id=? AND logical_session_id=? AND native_turn_id=?",session.project_id,target.logicalSessionId,proof.nativeTurnId as string);
            this.db.run("UPDATE logical_sessions SET execution_state=?,active_turn_id=NULL,turn_control_version=turn_control_version+1,updated_at=? WHERE logical_session_id=?",String(proof.status),nowIso(),target.logicalSessionId);
            this.db.audit({workspaceId:row.workspace_id,machineId,logicalSessionId:target.logicalSessionId,action:"session.manually_recovered",outcome:String(proof.status),metadata:{operationId,nativeTurnId:proof.nativeTurnId,source:target.mode==="dismiss"?"user_retry":"native_turn_history",resultKnown:target.mode!=="dismiss"}});
          } else persistedResult=JSON.stringify({...proof,recovered:false,reason:"会话状态已变化或仍有未确认操作，继续保持冻结，请刷新后核验"});
        }
      }
      if(row.type==="connection.repair"&&state==="succeeded"&&row.request_json&&result&&typeof result==="object"){
        const request=JSON.parse(row.request_json) as {sessions?:Record<string,unknown>[]};const proof=result as {recoveries?:Record<string,unknown>[]};
        for(const recovery of Array.isArray(proof.recoveries)?proof.recoveries:[]){
          if(recovery.recovered!==true)continue;
          const target=request.sessions?.find(value=>value.nativeThreadId===recovery.nativeThreadId&&value.nativeTurnId===recovery.nativeTurnId);
          if(!target||typeof target.logicalSessionId!=="string"||typeof target.contentEpoch!=="number"||typeof target.executionSegmentId!=="string"||typeof target.nativeThreadId!=="string"||typeof target.nativeTurnId!=="string"||typeof recovery.nativeTurnId!=="string")continue;
          const session=this.db.get<{project_id:string;active_turn_id:string|null}>(`SELECT s.project_id,s.active_turn_id FROM logical_sessions s JOIN execution_segments e ON e.logical_session_id=s.logical_session_id AND e.ended_at IS NULL WHERE s.logical_session_id=? AND s.machine_id=? AND s.workspace_id=? AND s.content_epoch=? AND e.execution_segment_id=? AND e.native_thread_id=?`,target.logicalSessionId,machineId,row.workspace_id,target.contentEpoch,target.executionSegmentId,target.nativeThreadId);
          const pending=this.db.get("SELECT 1 FROM commands c JOIN command_projection p USING(command_id) WHERE c.logical_session_id=? AND p.state IN ('unknown','accepted','dispatching') LIMIT 1",target.logicalSessionId);
          const reservation=session?this.db.get<{logical_session_id:string;native_turn_id:string|null;bound_app_server_epoch:string|null;binding_state:string}>("SELECT logical_session_id,native_turn_id,bound_app_server_epoch,binding_state FROM project_turn_reservations WHERE project_id=?",session.project_id):undefined;
          const valid=session&&!pending&&reservation&&["completed","failed","interrupted"].includes(String(recovery.status))&&(!session.active_turn_id||session.active_turn_id===recovery.nativeTurnId)&&reservation.logical_session_id===target.logicalSessionId&&reservation.native_turn_id===recovery.nativeTurnId&&reservation.binding_state==="bound"&&reservation.bound_app_server_epoch===recovery.previousAppServerEpoch;
          if(!valid)continue;
          this.db.run("DELETE FROM project_turn_reservations WHERE project_id=? AND logical_session_id=? AND native_turn_id=?",session.project_id,target.logicalSessionId,recovery.nativeTurnId);
          this.db.run("UPDATE logical_sessions SET execution_state=?,active_turn_id=NULL,turn_control_version=turn_control_version+1,updated_at=? WHERE logical_session_id=?",String(recovery.status),nowIso(),target.logicalSessionId);
          this.db.audit({workspaceId:row.workspace_id,machineId,logicalSessionId:String(target.logicalSessionId),action:"session.manually_recovered",outcome:String(recovery.status),metadata:{operationId,nativeTurnId:recovery.nativeTurnId,source:"connection_repair"}});
        }
      }
      if(row.type === "directory.changes") {
        const target=JSON.parse(row.request_json??"{}");
        if(!this.db.get(`SELECT 1 FROM projects p WHERE p.project_id=? AND p.workspace_id=? AND p.sync_content=1 AND p.worktree_removed=0 AND ${visibleProject()}`,target.projectId,row.workspace_id)
          || !this.db.get("SELECT 1 FROM machine_operations WHERE operation_id=? AND expires_at>?",operationId,nowIso())) persistedResult=null;
      }
      this.db.run("UPDATE machine_operations SET state=?,result_json=?,error_json=?,updated_at=? WHERE operation_id=?",state,persistedResult,safeError?JSON.stringify(safeError):null,nowIso(),operationId);
      this.db.audit({workspaceId:row.workspace_id,machineId,action:"machine.operation.result",outcome:state,metadata:{operationId}});
    });
    return true;
  }
}
