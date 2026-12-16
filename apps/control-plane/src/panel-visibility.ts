import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import { invariant } from "./errors.js";
export type ResourceKind = "project" | "session";
export function visibleProject(alias = "p") {
  return `NOT EXISTS(SELECT 1 FROM panel_resource_states ars WHERE ars.workspace_id=${alias}.workspace_id AND ars.kind='project' AND ars.resource_id=${alias}.project_id AND (ars.archived_at IS NOT NULL OR ars.deleted_at IS NOT NULL))`;
}
export function visibleSession(alias = "s", deletedOnly = false) {
  const condition = deletedOnly
    ? "ars.deleted_at IS NOT NULL"
    : "(ars.archived_at IS NOT NULL OR ars.deleted_at IS NOT NULL)";
  return `NOT EXISTS(SELECT 1 FROM panel_resource_states ars WHERE ars.workspace_id=${alias}.workspace_id AND ((ars.kind='session' AND ars.resource_id=${alias}.logical_session_id) OR (ars.kind='project' AND ars.resource_id=${alias}.project_id)) AND ${condition})`;
}
export function assertPanelAccess(
  db: ControlPlaneDatabase,
  p: Pick<Principal, "workspaceId">,
  kind: ResourceKind,
  id: string,
  readOnly = false,
) {
  const table = kind === "project" ? "projects" : "logical_sessions",
    column = kind === "project" ? "project_id" : "logical_session_id";
  // Resolve both archive levels in the session-keyed read. This lets
  // summary pages prefetch across projects without mixing project IDs.
  const states = db.all<{
    archived_at: string | null;
    deleted_at: string | null;
  }>(
    `SELECT s.archived_at,s.deleted_at FROM ${table} r
     LEFT JOIN panel_resource_states s ON s.workspace_id=r.workspace_id
       AND ((s.kind=? AND s.resource_id=r.${column}) OR (s.kind='project' AND s.resource_id=r.project_id))
     WHERE r.${column}=? AND r.workspace_id=?`,
    kind, id, p.workspaceId,
  );
  invariant(states.length, 404, "RESOURCE_NOT_FOUND", "项目或会话不存在");
  invariant(
    !states.some((s) => s.deleted_at),
    410,
    "PANEL_RESOURCE_DELETED",
    "此项目或会话已从面板永久删除",
  );
  invariant(
    readOnly || !states.some((s) => s.archived_at),
    409,
    "PANEL_RESOURCE_ARCHIVED",
    "请先在设置的归档中心恢复此项目或会话",
  );
}
