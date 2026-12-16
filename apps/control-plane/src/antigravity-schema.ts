export const ANTIGRAVITY_SCHEMA = `
CREATE INDEX IF NOT EXISTS approvals_pending_session_idx ON approvals(logical_session_id) WHERE state='pending';
CREATE TABLE IF NOT EXISTS antigravity_preferences (
 workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
 logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
 settings_json TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,logical_session_id)
);
CREATE TABLE IF NOT EXISTS antigravity_native_options (
 workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
 logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
 options_json TEXT NOT NULL,observed_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,logical_session_id)
);`;
