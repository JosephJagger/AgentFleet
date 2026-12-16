// Both engines use these predicates on idle heartbeats and periodic retention checks.
export const MAINTENANCE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS operations_due_idx ON machine_operations(expires_at)
    WHERE state IN ('accepted','running') OR (type='directory.changes' AND result_json IS NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS operations_offers_idx ON machine_operations(machine_id,created_at)
    WHERE state IN ('accepted','running')`,
  "CREATE INDEX IF NOT EXISTS command_contents_due_idx ON command_contents(expires_at) WHERE deleted_at IS NULL",
  `CREATE INDEX IF NOT EXISTS approvals_due_idx ON approvals(created_at) WHERE context_json<>'{"payloadState":"deleted"}'`,
  "CREATE INDEX IF NOT EXISTS audit_expiry_idx ON audit_entries(created_at)",
  "CREATE INDEX IF NOT EXISTS commands_accepted_idx ON command_projection(command_id) WHERE state='accepted'",
];
