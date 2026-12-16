import { assertPanelAccess, visibleProject, visibleSession } from "./panel-visibility.js";
import { invariant } from "./errors.js";
import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import type { ProviderId } from "./provider-catalog.js";

interface GitStatus { cwd: string; root: string; dirty: boolean; checkedAt: string; fingerprint?: string; fingerprintVersion?: number }
export function parseWorkspaceGitStatus(value: unknown): GitStatus[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 1000).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return typeof row.cwd === "string" && row.cwd.length <= 4096 && row.cwd.length > 0
      && typeof row.root === "string" && row.root.length <= 4096 && row.root.length > 0
      && typeof row.dirty === "boolean" && typeof row.checkedAt === "string" && row.checkedAt.length <= 40 && Number.isFinite(Date.parse(row.checkedAt))
      ? [{ cwd: row.cwd, root: row.root, dirty: row.dirty, checkedAt: row.checkedAt, ...(typeof row.fingerprint === "string" && /^[a-f0-9]{64}$/.test(row.fingerprint) ? { fingerprint: row.fingerprint, ...(row.fingerprintVersion === 2 ? {fingerprintVersion: 2} : {}) } : {}) }] : [];
  });
}

export interface DirectoryProject { id:string; alias:string; provider:ProviderId; cwd:string; worktree:boolean; canCreate:boolean }
export interface PendingCommit {
  id:string; machineId:string; machineName:string; projectId:string; projectAlias:string; path:string;
  projects:DirectoryProject[]; checkedAt:string; dismissalToken?:string; previewSupported:boolean;
}

/** A physical directory is the reminder target. Sessions never own its changes. */
export function pendingCommits(db: ControlPlaneDatabase, principal: Principal, now = Date.now(), includeDismissed = false): PendingCommit[] {
  const machines = db.all<{machine_id:string;name:string;discovery_json:string|null;maintenance_types_json:string}>(
    "SELECT machine_id,COALESCE(display_alias,name) AS name,discovery_json,maintenance_types_json FROM machines WHERE workspace_id=? AND identity_state='active' AND reachability='online'", principal.workspaceId);
  const dismissed = new Map(db.all<{machine_id:string;root:string;token:string}>("SELECT machine_id,root,token FROM pending_commit_dismissals WHERE workspace_id=? AND user_id=?",principal.workspaceId,principal.userId).map(r=>[JSON.stringify([r.machine_id,r.root]),r.token]));
  const muted = new Set(db.all<{machine_id:string;root:string}>("SELECT machine_id,root FROM directory_reminder_preferences WHERE workspace_id=? AND user_id=?",principal.workspaceId,principal.userId).map(r=>JSON.stringify([r.machine_id,r.root])));
  const result:PendingCommit[]=[];
  for(const machine of machines) {
    const statuses=parseWorkspaceGitStatus(JSON.parse(machine.discovery_json??"{}").workspaceGitStatus).filter(s=>now-Date.parse(s.checkedAt)>=-5000&&now-Date.parse(s.checkedAt)<120_000);
    if(!statuses.length)continue;
    const byCwd=new Map(statuses.map(s=>[s.cwd,s]));
    const byRoot=new Map<string,GitStatus>();
    for(const status of statuses)if(!byRoot.has(status.root)||status.checkedAt>byRoot.get(status.root)!.checkedAt)byRoot.set(status.root,status);
    const projects=db.all<{project_id:string;alias:string;provider:ProviderId;canonical_root:string;worktree_base:string|null}>(`SELECT p.project_id,p.alias,p.provider,p.canonical_root,p.worktree_base FROM projects p WHERE p.machine_id=? AND p.workspace_id=? AND p.worktree_removed=0 AND ${visibleProject()} ORDER BY p.project_id`,machine.machine_id,principal.workspaceId);
    const sessions=db.all<{project_id:string;cwd:string;execution_state:string;active_turn_id:string|null}>(`SELECT s.project_id,COALESCE(s.session_cwd,p.canonical_root) AS cwd,s.execution_state,s.active_turn_id FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id WHERE s.machine_id=? AND s.workspace_id=? AND s.deleted_at IS NULL AND ${visibleSession()} AND COALESCE(json_extract(s.runtime_settings_json,'$.archived'),0)=0`,machine.machine_id,principal.workspaceId);
    const busyRoots=new Set(sessions.filter(s=>s.active_turn_id||["running","awaiting_approval","unknown"].includes(s.execution_state)).map(s=>byCwd.get(s.cwd)?.root??s.cwd));
    // Index once per host; do not scan every session for every project/root.
    const sessionCwds=new Map<string,Set<string>>();
    for(const session of sessions) {
      const cwds=sessionCwds.get(session.project_id)??new Set<string>();
      cwds.add(session.cwd);sessionCwds.set(session.project_id,cwds);
    }
    const projectsByRoot=new Map<string,DirectoryProject[]>();
    for(const project of projects) {
      const seen=new Set<string>();
      for(const cwd of [project.canonical_root,...(sessionCwds.get(project.project_id)??[])]) {
        const root=byCwd.get(cwd)?.root;
        if(!root||seen.has(root))continue;
        seen.add(root);
        const linked=projectsByRoot.get(root)??[];
        linked.push({id:project.project_id,alias:project.alias,provider:project.provider,cwd,worktree:!!project.worktree_base||cwd!==project.canonical_root,canCreate:cwd===project.canonical_root});
        projectsByRoot.set(root,linked);
      }
    }
    const previewSupported=JSON.parse(machine.maintenance_types_json).includes("directory.changes");
    for(const [root,status] of byRoot) {
      const key=JSON.stringify([machine.machine_id,root]);
      if(!status.dirty||[...busyRoots].some(busy=>busy===root||busy.startsWith(root.replace(/[\\/]$/, "")+"/")||busy.startsWith(root.replace(/[\\/]$/, "")+"\\"))||muted.has(key))continue;
      const linked=projectsByRoot.get(root)??[];
      if(!linked.length)continue;
      const token=status.fingerprintVersion===2?status.fingerprint:undefined;
      if(!includeDismissed&&token&&dismissed.get(key)===token)continue;
      result.push({id:`${machine.machine_id}:${root}`,machineId:machine.machine_id,machineName:machine.name,projectId:linked[0]!.id,projectAlias:linked[0]!.alias,path:root,projects:linked,checkedAt:status.checkedAt,
        previewSupported,...(token?{dismissalToken:token}:{})});
    }
  }
  return result;
}

export function directoryReminderSettings(db:ControlPlaneDatabase,p:Principal,projectId:string) {
  assertPanelAccess(db,p,"project",projectId,true);
  return db.all<{machineId:string;path:string}>(`SELECT d.machine_id AS "machineId",d.root AS path FROM directory_reminder_preferences d JOIN projects p ON p.workspace_id=d.workspace_id AND p.machine_id=d.machine_id WHERE d.workspace_id=? AND d.user_id=? AND p.project_id=? AND (d.project_id=p.project_id OR d.root=p.canonical_root OR d.root=p.repo_root)`,p.workspaceId,p.userId,projectId);
}
export function setDirectoryReminderEnabled(db:ControlPlaneDatabase,p:Principal,body:Record<string,unknown>) {
  invariant(typeof body.id==="string"&&body.id.length<=8192&&typeof body.enabled==="boolean",400,"INVALID_INPUT","Invalid directory preference");
  return db.transaction(()=>{
    if(body.enabled) {
      const row=db.all<{machine_id:string;root:string;project_id:string}>("SELECT machine_id,root,project_id FROM directory_reminder_preferences WHERE workspace_id=? AND user_id=?",p.workspaceId,p.userId).find(r=>`${r.machine_id}:${r.root}`===body.id);
      invariant(row,404,"REMINDER_NOT_FOUND","Directory preference was not found");
      // Preferences belong to this user; allow restoring even after the original
      // representative project was deleted or a provider catalog was replaced.
      db.run("DELETE FROM pending_commit_dismissals WHERE workspace_id=? AND user_id=? AND machine_id=? AND root=?",p.workspaceId,p.userId,row.machine_id,row.root);
      db.run("DELETE FROM directory_reminder_preferences WHERE workspace_id=? AND user_id=? AND machine_id=? AND root=?",p.workspaceId,p.userId,row.machine_id,row.root);
    } else {
      const existing=db.all<{machine_id:string;root:string}>("SELECT machine_id,root FROM directory_reminder_preferences WHERE workspace_id=? AND user_id=?",p.workspaceId,p.userId).some(r=>`${r.machine_id}:${r.root}`===body.id);
      if(existing)return {ok:true};
      const item=pendingCommits(db,p,Date.now(),true).find(r=>r.id===body.id);
      invariant(item,409,"REMINDER_CHANGED","提醒已变化，请刷新后重试");
      db.run("INSERT INTO directory_reminder_preferences(workspace_id,user_id,machine_id,root,project_id,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,user_id,machine_id,root) DO NOTHING",p.workspaceId,p.userId,item.machineId,item.path,item.projectId,new Date().toISOString());
    }
    db.audit({workspaceId:p.workspaceId,actorUserId:p.userId,action:"directory.reminder.preference",metadata:{id:body.id,enabled:body.enabled}});
    return {ok:true};
  });
}

/** Store only the exact observed revision; a stale click must not dismiss newer work. */
export function dismissPendingCommit(db: ControlPlaneDatabase, principal: Principal, body: Record<string, unknown>) {
  invariant(typeof body.id === "string" && body.id.length <= 8192 && typeof body.token === "string" && /^[a-f0-9]{64}$/.test(body.token), 400, "INVALID_INPUT", "Invalid reminder");
  const id = body.id, token = body.token;
  return db.transaction(() => {
    const item = pendingCommits(db, principal, Date.now(), true).find(item => item.id === id);
    invariant(item && item.dismissalToken === token, 409, "REMINDER_CHANGED", "提醒已变化，请刷新后重试");
    db.run(`INSERT INTO pending_commit_dismissals(workspace_id,user_id,machine_id,root,token) VALUES(?,?,?,?,?)
      ON CONFLICT(workspace_id,user_id,machine_id,root) DO UPDATE SET token=excluded.token`,
      principal.workspaceId, principal.userId, item.machineId, item.path, token);
    return { ok: true };
  });
}
