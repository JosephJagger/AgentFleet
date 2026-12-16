/** Shared additive schema: identical on SQLite and PostgreSQL. */
export const PANEL_ARCHIVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS panel_totp (
 user_id TEXT PRIMARY KEY REFERENCES users(user_id) DEFERRABLE INITIALLY DEFERRED, secret TEXT, last_step BIGINT NOT NULL DEFAULT -1,
 pending_secret TEXT, pending_id TEXT, pending_session TEXT, pending_until BIGINT,
 failures INTEGER NOT NULL DEFAULT 0, locked_until BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS panel_recovery_codes (
 user_id TEXT NOT NULL REFERENCES users(user_id) DEFERRABLE INITIALLY DEFERRED, code_hash TEXT NOT NULL, PRIMARY KEY(user_id,code_hash)
);
CREATE TABLE IF NOT EXISTS panel_resource_states (
 workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('project','session')), resource_id TEXT NOT NULL,
 archived_at TEXT, deleted_at TEXT, actor_user_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 cleanup_state TEXT NOT NULL DEFAULT 'none', updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,kind,resource_id)
);
CREATE INDEX IF NOT EXISTS panel_resource_archives ON panel_resource_states(workspace_id,kind,archived_at);
CREATE TABLE IF NOT EXISTS panel_archive_requests (
 user_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, result_json TEXT NOT NULL,
 PRIMARY KEY(user_id,request_id)
);
`;

export const PANEL_ARCHIVE_TABLES = [
  "panel_totp",
  "panel_recovery_codes",
  "panel_resource_states",
  "panel_archive_requests",
];
