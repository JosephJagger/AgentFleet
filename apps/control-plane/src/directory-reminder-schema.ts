/** Additive on both engines; never rewrite the frozen PostgreSQL baseline. */
export const DIRECTORY_REMINDER_SCHEMA = `CREATE TABLE IF NOT EXISTS directory_reminder_preferences (
 workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, machine_id TEXT NOT NULL, root TEXT NOT NULL,
 project_id TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,user_id,machine_id,root)
);
CREATE INDEX IF NOT EXISTS directory_preview_expiry_idx ON machine_operations(expires_at) WHERE type='directory.changes' AND result_json IS NOT NULL;`;
