import { assertPanelAccess } from "./panel-visibility.js";
import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import { invariant } from "./errors.js";

export const PROJECT_IMAGE_POLICY_SCHEMA = `CREATE TABLE IF NOT EXISTS project_image_policies (
 project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
 loading TEXT NOT NULL CHECK(loading IN ('on-demand','automatic')),
 updated_at TEXT NOT NULL
);`;

/** Display-only preference; never participates in native command hydration. */
export function projectImagePolicy(db: ControlPlaneDatabase, principal: Principal, projectId: string, loading?: unknown) {
  assertPanelAccess(db, principal, "project", projectId, true);
  const project = db.get<{machine_id:string}>("SELECT machine_id FROM projects WHERE project_id=? AND workspace_id=?", projectId, principal.workspaceId);
  invariant(project, 404, "PROJECT_NOT_FOUND", "Project was not found");
  if (loading !== undefined) {
    invariant(loading === "on-demand" || loading === "automatic", 400, "INVALID_INPUT", "Invalid image loading policy");
    db.run("INSERT INTO project_image_policies(project_id,loading,updated_at) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET loading=excluded.loading,updated_at=excluded.updated_at", projectId, loading, new Date().toISOString());
    db.audit({workspaceId:principal.workspaceId,actorUserId:principal.userId,projectId,machineId:project.machine_id,action:"project.image_policy.update",metadata:{loading}});
  }
  return { loading: db.get<{loading:"on-demand"|"automatic"}>("SELECT loading FROM project_image_policies WHERE project_id=?", projectId)?.loading ?? "on-demand" };
}
