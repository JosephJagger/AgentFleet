import type { ControlPlaneDatabase } from "./db.js";
import { invariant } from "./errors.js";
import { assertPanelAccess, visibleSession } from "./panel-visibility.js";

export type FavoriteKind = "main" | "worktree";
// All history readers and the expiry index use sortable UTC timestamps.
export const FAVORITE_EXPIRY = "9999-12-31T23:59:59.999Z";

export function setSessionFavorite(db: ControlPlaneDatabase, workspaceId: string, id: string, enabled: boolean) {
  return db.transaction(() => {
    assertPanelAccess(db, { workspaceId }, "session", id);
    const row = db.get<{favorite_kind: FavoriteKind | null; kind: FavoriteKind; retention_days: number}>(
      `SELECT s.favorite_kind,p.retention_days,
        CASE WHEN p.repo_root IS NOT NULL AND p.repo_root<>p.canonical_root THEN 'worktree' ELSE 'main' END AS kind
       FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id
       WHERE s.workspace_id=? AND s.logical_session_id=? AND s.deleted_at IS NULL`, workspaceId, id);
    invariant(row, 404, "SESSION_NOT_FOUND", "会话不存在");
    if (Boolean(row.favorite_kind) === enabled) return;
    if (enabled) {
      const used = db.get<{n:number}>(`SELECT count(*) AS n FROM logical_sessions s
        JOIN machines m ON m.machine_id=s.machine_id WHERE s.workspace_id=? AND s.favorite_kind=?
        AND s.deleted_at IS NULL AND m.identity_state='active' AND ${visibleSession("s", true)}`, workspaceId, row.kind)!.n;
      invariant(used < 10, 409, "FAVORITE_LIMIT", row.kind === "main" ? "主会话已收藏满 10 个" : "分支会话已收藏满 10 个");
      invariant(!db.get(`SELECT 1 FROM commands c JOIN command_projection cp ON c.command_id=cp.command_id
        WHERE c.logical_session_id=? AND c.type='thread.release' AND cp.state IN ('accepted','dispatching','unknown')`, id),
        409, "RELEASE_PENDING", "正在释放接管，请在完成后重试");
    }
    db.run("UPDATE logical_sessions SET favorite_kind=? WHERE logical_session_id=?", enabled ? row.kind : null, id);
    const now = new Date();
    const expiry = enabled ? FAVORITE_EXPIRY : new Date(now.getTime() + row.retention_days * 86400000).toISOString();
    db.run(`UPDATE content_blobs SET expires_at=? WHERE deleted_at IS NULL AND expires_at>?
      AND payload_ref IN (SELECT payload_ref FROM durable_events WHERE logical_session_id=? AND payload_state='present')`,
      expiry, now.toISOString(), id);
  });
}
