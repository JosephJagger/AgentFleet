import type { ControlPlaneDatabase } from "./db.js";

// Deal with indirect ownership before removing the rows that establish it.
// Identifiers below are a reviewed inventory, never request parameters.
const machines = "SELECT machine_id FROM machines WHERE workspace_id=?";
const sessions = "SELECT logical_session_id FROM logical_sessions WHERE workspace_id=?";
const commands = "SELECT command_id FROM commands WHERE workspace_id=?";
const attempts = "SELECT dispatch_attempt_id FROM dispatch_attempts WHERE command_id IN (" + commands + ")";
const groups: [string, string][] = [
  [`dispatch_attempt_id IN (${attempts})`, "dispatch_attempt_lifecycle dispatch_attempt_projection"],
  [`command_id IN (${commands})`, "dispatch_attempts command_contents command_lifecycle command_projection file_transfer_commands"],
  ["account_id IN (SELECT account_id FROM host_ssh_accounts WHERE workspace_id=?)", "host_ssh_access host_ssh_link_tests"],
  ["reconciliation_id IN (SELECT reconciliation_id FROM reconciliation_cycles WHERE machine_id IN (" + machines + "))", "reconciliation_session_targets reconciliation_stream_targets"],
  ["project_id IN (SELECT project_id FROM projects WHERE workspace_id=?)", "project_image_policies project_turn_migration_members project_turn_reservations"],
  ["todo_id IN (SELECT todo_id FROM panel_voice_todos WHERE workspace_id=?)", "panel_voice_task_records panel_voice_todo_resolutions"],
  ["voice_id IN (SELECT voice_id FROM panel_voice_calls WHERE workspace_id=?)", "voice_transcript_requests"],
  ["run_id IN (SELECT run_id FROM scheduled_runs WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE workspace_id=?))", "scheduled_notifications"],
  ["task_id IN (SELECT task_id FROM scheduled_tasks WHERE workspace_id=?)", "scheduled_runs"],
  [`logical_session_id IN (${sessions})`, "approvals control_leases conclusion_backfill execution_segments session_conclusions session_usage usage_days usage_intervals voice_sessions"],
  [`machine_id IN (${machines})`, "agent_challenges agent_connections agent_tickets attachment_uploads cloud_image_refs cloud_images credential_renewal_challenges host_ssh_sync image_cleaned_turns image_uploads machine_credentials machine_usage native_session_deletions native_thread_bindings producer_streams quarantined_events reconciliation_cycles"],
  ["user_id IN (SELECT user_id FROM users WHERE workspace_id=?)", "panel_archive_requests panel_recovery_codes panel_totp writing_defaults writing_history_feedback writing_overrides"],
  ["bound_workspace_id=?", "pairing_transactions"],
  ["workspace_id=?", `antigravity_native_options antigravity_preferences audit_entries claude_preferences cloud_image_quotas
    collaboration_plans content_blobs content_tombstones cursor_native_options cursor_preferences devin_native_options devin_preferences
    directory_reminder_preferences durable_events enrollment_transactions file_transfers grok_preferences host_ssh_settings
    live_chat_messages machine_operations panel_resource_states panel_voice_calls panel_voice_jobs panel_voice_todos
    pending_commit_dismissals permission_preferences scheduled_tasks security_alerts session_creation_requests ssh_relay_streams
    takeover_policies turn_queue voice_long_term_preferences voice_preference_save_keys voice_preference_versions voice_preferences
    voice_transcript_settings voice_transcripts writing_ai writing_learning writing_memory codex_preferences host_ssh_accounts
    commands client_sessions logical_sessions projects machines users workspaces`],
];
const infrastructure = ["account_deletion_requests", "account_deletion_files", "agentfleet_database_identity", "agentfleet_schema", "voice_deployment_guard"];
const ownedTables = new Set([...infrastructure, ...groups.flatMap(([, tables]) => tables.trim().split(/\s+/))]);

export const POSTGRES_PURGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_deletion_files (
  upload_id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES account_deletion_requests(request_id)
);
CREATE OR REPLACE FUNCTION af_confirmed_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owned_workspace text;
BEGIN
  IF current_setting('agentfleets.deletion_request',true) IS NOT NULL THEN
    IF TG_TABLE_NAME='dispatch_attempts' THEN
      SELECT workspace_id INTO owned_workspace FROM commands WHERE command_id=OLD.command_id;
    ELSE
      owned_workspace := OLD.workspace_id;
    END IF;
    IF EXISTS(SELECT 1 FROM account_deletion_requests r JOIN users u
      ON u.workspace_id=r.workspace_id AND u.user_id=r.user_id AND u.identity_id=r.identity_id
      WHERE r.request_id=current_setting('agentfleets.deletion_request',true) AND r.workspace_id=owned_workspace)
      THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION '% are immutable',replace(TG_TABLE_NAME,'_',' ');
END $$;
` + ["commands", "dispatch_attempts", "content_tombstones"].map(table =>
  `CREATE OR REPLACE TRIGGER ${table}_immutable_delete BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION af_confirmed_delete();`
).join("\n");

export interface PurgedSockets { sessions: string[]; machines: string[] }

export function purgeConfirmedWorkspace(db: ControlPlaneDatabase, requestId: string, adminEmail: string): PurgedSockets {
  if (db.backend !== "postgresql") throw new Error("PostgreSQL required");
  return db.transaction(() => {
    const request = db.get<{workspace_id: string; user_id: string; identity_id: string}>(
      "SELECT workspace_id,user_id,identity_id FROM account_deletion_requests WHERE request_id=?", requestId);
    if (!request) throw new Error("No pending request");
    const ws = request.workspace_id;
    const result: PurgedSockets = {sessions: [], machines: []};
    if (!db.get("SELECT 1 FROM workspaces WHERE workspace_id=?", ws)) return result;
    const owners = db.all<{user_id:string; identity_id:string; email:string}>("SELECT user_id,identity_id,email FROM users WHERE workspace_id=?", ws);
    const owner = owners[0];
    if (owners.length !== 1 || !owner || owner.user_id !== request.user_id || owner.identity_id !== request.identity_id || owner.email.toLowerCase() === adminEmail.toLowerCase())
      throw new Error("Workspace ownership needs review");
    if (db.get("SELECT 1 FROM panel_voice_calls WHERE workspace_id=? AND state<>'closed' LIMIT 1", ws) ||
        db.get(`SELECT 1 FROM voice_sessions WHERE machine_id IN (${machines}) AND state<>'closed' LIMIT 1`, ws) ||
        db.get("SELECT 1 FROM ssh_relay_streams WHERE workspace_id=? AND closed_at IS NULL LIMIT 1", ws))
      throw new Error("Workspace has an active voice call or SSH relay");
    const tables = db.all<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname=current_schema()");
    if (tables.some(row => !ownedTables.has(row.tablename))) throw new Error("Workspace ownership inventory needs review");
    result.sessions = db.all<{client_session_id:string}>("SELECT client_session_id FROM client_sessions WHERE workspace_id=?", ws).map(row => row.client_session_id);
    result.machines = db.all<{machine_id:string}>(machines, ws).map(row => row.machine_id);
    db.run("INSERT INTO account_deletion_files(upload_id,request_id) SELECT upload_id,? FROM file_transfers WHERE workspace_id=?", requestId, ws);
    db.sqlite.exec("SET CONSTRAINTS ALL DEFERRED");
    db.get("SELECT set_config('agentfleets.deletion_request',?,true)", requestId);
    for (const [predicate, tables] of groups) {
      for (const table of tables.trim().split(/\s+/)) db.run(`DELETE FROM ${table} WHERE ${predicate}`, ws);
    }
    return result;
  });
}
