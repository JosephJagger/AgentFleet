import type {ControlPlaneDatabase} from './db.js';
import type {CoordinationService} from './coordination.js';
import type {Principal} from './auth.js';

interface Candidate {
  approval_id:string; logical_session_id:string; version:number; action_hash:string;
  app_server_epoch:string; context_json:string; created_at:string; settings_json:string; native_turn_id:string;
  machine_id:string; user_id:string; workspace_id:string; client_session_id:string;
  email:string; expires_at:string;
}

function candidates(db:ControlPlaneDatabase, session?:string, decisionId?:string) {
    return db.all<Candidate>(`SELECT a.approval_id,a.logical_session_id,a.version,a.action_hash,a.app_server_epoch,a.context_json,a.created_at,
      g.settings_json,r.native_turn_id,s.machine_id,c.user_id,c.workspace_id,c.client_session_id,c.expires_at,u.email
      FROM antigravity_preferences g JOIN approvals a ON a.logical_session_id=g.logical_session_id
      JOIN logical_sessions s ON s.logical_session_id=g.logical_session_id
      JOIN project_turn_reservations r ON r.logical_session_id=s.logical_session_id AND r.project_id=s.project_id
        AND r.native_turn_id=s.active_turn_id AND r.bound_app_server_epoch=a.app_server_epoch AND r.state='active'
      JOIN commands cmd ON cmd.command_id=r.command_id AND cmd.logical_session_id=s.logical_session_id AND cmd.execution_segment_id=a.execution_segment_id
      JOIN projects p ON p.project_id=s.project_id JOIN client_sessions c ON c.client_session_id=cmd.actor_client_session_id AND c.workspace_id=s.workspace_id
      JOIN users u ON u.user_id=c.user_id WHERE ${decisionId?"a.state='approved' AND a.decision_command_id=?":"a.state='pending'"} AND p.provider='antigravity' AND s.managed=1 AND s.deleted_at IS NULL
      AND c.revoked_at IS NULL AND u.disabled_at IS NULL AND c.expires_at>? ${session?'AND s.logical_session_id=?':''}`,
      ...(decisionId?[decisionId]:[]),new Date().toISOString(),...(session?[session]:[]));
  }
function eligible(r:Candidate) {
    const context=JSON.parse(r.context_json);
    const settings=JSON.parse(r.settings_json);
    const action=context.action;
    if (action?.assistedAutoTurnId!==r.native_turn_id || context.scope!=='once' || context.policyVersion!=='native-acp-v1'
      || typeof action.reason!=='string' || action.kind==='user_input' || !(Date.parse(context.expiresAt)>Date.now())) return false;
    if (action.assistedAutoSandboxOff===true) {
      const terminal = typeof action.command==='string' && action.command.length>0;
      const projectEdit = action.assistedAutoProjectEdit===true && Array.isArray(action.paths)
        && action.paths.length>0 && action.paths.length<=16 && action.paths.every((path:unknown)=>typeof path==='string' && path.length>0);
      const projectRead = action.assistedAutoProjectRead===true && Array.isArray(action.paths)
        && action.paths.length===1 && typeof action.paths[0]==='string' && action.paths[0].length>0;
      const shopifyQuery = action.assistedAutoShopifyQuery===true && action.command===undefined && action.paths===undefined;
      return !settings?.toolPermission && settings?.terminalSandbox==='off' && settings.autoApproveUnsandboxed===true && settings?.options?.mode!=='plan' && (terminal || projectEdit || projectRead || shopifyQuery);
    }
    return !settings?.toolPermission && settings?.terminalSandbox!=='off' && settings?.options?.mode==='auto';
  }
// A redelivery retains the original request, actor, turn, and app-server epoch.
export function currentAutoApproval(db:ControlPlaneDatabase,session:string,decisionId:string,epoch:string) {
  return candidates(db,session,decisionId).some(row=>row.app_server_epoch===epoch && eligible(row));
}

export class AntigravityDelayedApproval {
  private timers=new Map<string,NodeJS.Timeout>();
  constructor(private db:ControlPlaneDatabase, private coordinator:Pick<CoordinationService,'createCommand'>,
    private online:(machine:string,epoch:string)=>boolean, private deliver:(session:string,command:Record<string,unknown>)=>void,
    private report:(error:unknown)=>void) {}

  schedule(session?:string) {
    for(const r of candidates(this.db,session)) {
      if(this.timers.has(r.approval_id)||!eligible(r))continue;
      const due=Date.parse(r.created_at)+5000;
      const timer=setTimeout(()=>{
        this.timers.delete(r.approval_id);
        try { this.decide(r); } catch(error) { this.report(error); }
      },Math.max(0,due-Date.now()));
      timer.unref();this.timers.set(r.approval_id,timer);
    }
  }
  private decide(original:Candidate) {
    const result=this.db.transaction(()=>{
      const r=candidates(this.db,original.logical_session_id).find(a=>a.approval_id===original.approval_id);
      if(!r||!eligible(r)||!this.online(r.machine_id,r.app_server_epoch))return;

      const principal:Principal={userId:r.user_id,workspaceId:r.workspace_id,clientSessionId:r.client_session_id,email:r.email,expiresAt:r.expires_at,csrfHash:''};
      return this.coordinator.createCommand(principal,r.logical_session_id,{
        type:'approval.decide_once',clientMutationId:'delayed-approval-'+r.approval_id,
        precondition:{approvalId:r.approval_id,approvalVersion:r.version,actionHash:r.action_hash,appServerEpoch:r.app_server_epoch},
        payload:{decision:'approve',scope:'once',assistedAuto:true}
      },true);
    });
    if(result&&!result.duplicate)this.deliver(original.logical_session_id,result.command);
  }
  close(){for(const timer of this.timers.values())clearTimeout(timer);this.timers.clear();}
}
