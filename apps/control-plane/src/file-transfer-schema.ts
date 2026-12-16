/** Additive schema: also installed on the frozen PostgreSQL baseline. Bytes live
 * in the private data volume, never in command/event JSON or history queries. */
export const FILE_TRANSFER_SCHEMA = `
CREATE TABLE IF NOT EXISTS file_transfers (
 upload_id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
 user_id TEXT NOT NULL REFERENCES users(user_id),
 logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
 machine_id TEXT NOT NULL REFERENCES machines(machine_id),
 name TEXT NOT NULL, relative_path TEXT NOT NULL, mime_type TEXT NOT NULL,
 size_bytes INTEGER NOT NULL, content_hash TEXT NOT NULL,
 received_bytes INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'uploading',
 expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS file_transfers_workspace_idx ON file_transfers(workspace_id,expires_at);
CREATE INDEX IF NOT EXISTS file_transfers_expiry_idx ON file_transfers(expires_at);
CREATE TABLE IF NOT EXISTS file_transfer_commands (
 upload_id TEXT NOT NULL REFERENCES file_transfers(upload_id) ON DELETE CASCADE,
 command_id TEXT NOT NULL REFERENCES commands(command_id) ON DELETE CASCADE,
 PRIMARY KEY(upload_id,command_id)
);`;
