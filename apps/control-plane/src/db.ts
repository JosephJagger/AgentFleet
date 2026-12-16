import { MAINTENANCE_INDEXES } from "./maintenance-indexes.js";
import { ACCOUNT_DELETION_SCHEMA } from "./account-deletions.js";
import { DEVIN_SCHEMA } from './devin-schema.js';
import { ANTIGRAVITY_SCHEMA } from './antigravity-schema.js';
import { FILE_TRANSFER_SCHEMA } from "./file-transfer-schema.js";
import { PROJECT_IMAGE_POLICY_SCHEMA } from "./project-image-policy.js";
import { CLOUD_IMAGE_QUOTA_SCHEMA } from "./cloud-image-quota-schema.js";
import { CONCLUSION_SCHEMA, SEED_CONCLUSION_BACKFILL } from "./session-conclusions.js";
import { DIRECTORY_REMINDER_SCHEMA } from "./directory-reminder-schema.js";
import { PANEL_ARCHIVE_SCHEMA } from "./panel-archive-schema.js";
import voiceDeploymentSchema from "./voice-deployment-schema.json" with { type: "json" };
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ControlPlaneConfig } from "./config.js";
import { hashPassword, newId, nowIso } from "./crypto.js";
import { CloudImages } from "./cloud-images.js";
import { createHash } from "node:crypto";
import { PostgresDatabase, type DatabaseConnection, type PostgresOptions } from "./postgres.js";

const MIGRATION_1 = `
CREATE TABLE workspaces (
  workspace_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role = 'admin'),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE client_sessions (
  client_session_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  token_hash TEXT NOT NULL UNIQUE,
  csrf_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_hash TEXT,
  user_agent_hash TEXT
) STRICT;
CREATE INDEX client_sessions_user_idx ON client_sessions(user_id, created_at DESC);

CREATE TABLE pairing_transactions (
  pairing_id TEXT PRIMARY KEY,
  device_code_hash TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  public_key_spki TEXT NOT NULL,
  public_key_fingerprint TEXT NOT NULL,
  verification_phrase TEXT NOT NULL,
  proof_challenge TEXT NOT NULL,
  requested_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_release TEXT NOT NULL,
  architecture TEXT NOT NULL,
  agent_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','redeemed','expired')),
  bound_workspace_id TEXT REFERENCES workspaces(workspace_id),
  bound_user_id TEXT REFERENCES users(user_id),
  bound_client_session_id TEXT REFERENCES client_sessions(client_session_id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  confirmed_at TEXT,
  redeemed_at TEXT,
  init_ip_hash TEXT,
  confirm_ip_hash TEXT
) STRICT;
CREATE INDEX pairing_expiry_idx ON pairing_transactions(status, expires_at);

CREATE TABLE machines (
  machine_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  public_key_spki TEXT NOT NULL,
  public_key_fingerprint TEXT NOT NULL,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_release TEXT NOT NULL,
  architecture TEXT NOT NULL,
  agent_version TEXT,
  identity_state TEXT NOT NULL CHECK (identity_state IN ('active','revoked')) DEFAULT 'active',
  security_state TEXT NOT NULL CHECK (security_state IN ('normal','degraded_read_only')) DEFAULT 'normal',
  reachability TEXT NOT NULL CHECK (reachability IN ('offline','connecting','online','reconnecting')) DEFAULT 'offline',
  compatibility TEXT NOT NULL CHECK (compatibility IN ('unknown','compatible','incompatible')) DEFAULT 'unknown',
  compatibility_reason TEXT,
  capacity TEXT NOT NULL CHECK (capacity IN ('unknown','idle','busy','saturated')) DEFAULT 'unknown',
  unreachable_reason TEXT,
  active_turns INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TEXT,
  last_connected_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, public_key_spki)
) STRICT;
CREATE INDEX machines_workspace_idx ON machines(workspace_id, created_at DESC);

CREATE TABLE machine_credentials (
  credential_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;

CREATE TABLE agent_challenges (
  challenge_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  credential_id TEXT NOT NULL REFERENCES machine_credentials(credential_id),
  nonce TEXT NOT NULL,
  audience TEXT NOT NULL,
  transport_generation INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
) STRICT;
CREATE INDEX agent_challenges_expiry_idx ON agent_challenges(machine_id, expires_at);

CREATE TABLE agent_tickets (
  ticket_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  token_hash TEXT NOT NULL UNIQUE,
  audience TEXT NOT NULL,
  transport_generation INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
) STRICT;

CREATE TABLE agent_connections (
  connection_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  transport_generation INTEGER NOT NULL,
  producer_epoch TEXT,
  app_server_epoch TEXT,
  connected_at TEXT NOT NULL,
  hello_at TEXT,
  disconnected_at TEXT,
  close_reason TEXT,
  UNIQUE(machine_id, transport_generation)
) STRICT;

CREATE TABLE projects (
  project_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  external_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  canonical_root TEXT NOT NULL,
  identity_hash TEXT NOT NULL,
  repo_root TEXT,
  branch TEXT,
  dirty INTEGER CHECK (dirty IN (0,1)),
  lease_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_reported_at TEXT NOT NULL,
  UNIQUE(machine_id, external_id),
  UNIQUE(machine_id, identity_hash)
) STRICT;
CREATE INDEX projects_workspace_idx ON projects(workspace_id, machine_id);

CREATE TABLE logical_sessions (
  logical_session_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  external_id TEXT,
  title TEXT NOT NULL,
  managed INTEGER NOT NULL CHECK (managed IN (0,1)),
  execution_state TEXT NOT NULL CHECK (execution_state IN ('idle','running','awaiting_approval','completed','interrupted','failed','unknown')),
  reachability TEXT NOT NULL CHECK (reachability IN ('live','reconciling','unreachable')),
  thread_control_version INTEGER NOT NULL DEFAULT 1,
  turn_control_version INTEGER NOT NULL DEFAULT 1,
  active_turn_id TEXT,
  projection_epoch INTEGER NOT NULL DEFAULT 1,
  next_session_seq INTEGER NOT NULL DEFAULT 1,
  control_lease_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(machine_id, external_id)
) STRICT;
CREATE INDEX logical_sessions_workspace_idx ON logical_sessions(workspace_id, updated_at DESC);

CREATE TABLE execution_segments (
  execution_segment_id TEXT PRIMARY KEY,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  external_id TEXT,
  native_thread_id TEXT,
  history_completeness TEXT NOT NULL CHECK (history_completeness IN ('complete','partial','unknown')) DEFAULT 'unknown',
  created_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE(machine_id, external_id)
) STRICT;
CREATE INDEX execution_segments_session_idx ON execution_segments(logical_session_id, created_at);

CREATE TABLE control_leases (
  control_lease_id TEXT PRIMARY KEY,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  holder_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','released','expired','revoked')),
  acquired_at TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ended_at TEXT
) STRICT;
CREATE UNIQUE INDEX one_active_control_lease_idx
  ON control_leases(logical_session_id) WHERE state = 'active';
CREATE INDEX control_leases_holder_idx ON control_leases(holder_client_session_id, state);

CREATE TABLE approvals (
  approval_id TEXT PRIMARY KEY,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  action_hash TEXT NOT NULL,
  app_server_epoch TEXT NOT NULL,
  version INTEGER NOT NULL,
  context_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','approved','rejected')),
  decision_command_id TEXT,
  decided_by_client_session_id TEXT REFERENCES client_sessions(client_session_id),
  decided_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE commands (
  command_id TEXT PRIMARY KEY,
  client_mutation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_user_id TEXT NOT NULL REFERENCES users(user_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  control_lease_id TEXT REFERENCES control_leases(control_lease_id),
  type TEXT NOT NULL CHECK (type IN ('turn.start','turn.cancel','approval.decide_once')),
  precondition_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(workspace_id, actor_client_session_id, client_mutation_id)
) STRICT;
CREATE INDEX commands_session_idx ON commands(logical_session_id, created_at);

CREATE TABLE command_projection (
  command_id TEXT PRIMARY KEY REFERENCES commands(command_id),
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE command_lifecycle (
  lifecycle_id INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT NOT NULL REFERENCES commands(command_id),
  state TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX command_lifecycle_command_idx ON command_lifecycle(command_id, lifecycle_id);

CREATE TABLE dispatch_attempts (
  dispatch_attempt_id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL REFERENCES commands(command_id),
  attempt_no INTEGER NOT NULL,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  transport_generation INTEGER NOT NULL,
  producer_epoch TEXT NOT NULL,
  app_server_epoch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(command_id, attempt_no)
) STRICT;

CREATE TABLE dispatch_attempt_projection (
  dispatch_attempt_id TEXT PRIMARY KEY REFERENCES dispatch_attempts(dispatch_attempt_id),
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE dispatch_attempt_lifecycle (
  lifecycle_id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_attempt_id TEXT NOT NULL REFERENCES dispatch_attempts(dispatch_attempt_id),
  state TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX dispatch_lifecycle_attempt_idx ON dispatch_attempt_lifecycle(dispatch_attempt_id, lifecycle_id);

CREATE TABLE producer_streams (
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  producer_epoch TEXT NOT NULL,
  next_expected_host_seq INTEGER NOT NULL DEFAULT 1,
  quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined IN (0,1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(machine_id, producer_epoch)
) STRICT, WITHOUT ROWID;

CREATE TABLE content_blobs (
  payload_ref TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  body_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE durable_events (
  event_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('agent','control_plane')),
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  producer_epoch TEXT,
  app_server_epoch TEXT,
  host_seq INTEGER,
  session_seq INTEGER NOT NULL,
  projection_epoch INTEGER NOT NULL,
  native_thread_id TEXT,
  native_turn_id TEXT,
  native_item_id TEXT,
  type TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  payload_ref TEXT REFERENCES content_blobs(payload_ref),
  payload_state TEXT NOT NULL CHECK (payload_state IN ('present','suppressed','deleted')),
  content_epoch INTEGER NOT NULL DEFAULT 1,
  UNIQUE(machine_id, producer_epoch, host_seq),
  UNIQUE(logical_session_id, projection_epoch, session_seq)
) STRICT;
CREATE INDEX durable_events_replay_idx
  ON durable_events(logical_session_id, projection_epoch, session_seq);

CREATE TABLE quarantined_events (
  quarantine_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  producer_epoch TEXT NOT NULL,
  event_id TEXT NOT NULL,
  host_seq INTEGER NOT NULL,
  payload_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE security_alerts (
  alert_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  machine_id TEXT REFERENCES machines(machine_id),
  code TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
) STRICT;

CREATE TABLE audit_entries (
  audit_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_user_id TEXT REFERENCES users(user_id),
  actor_client_session_id TEXT REFERENCES client_sessions(client_session_id),
  machine_id TEXT REFERENCES machines(machine_id),
  project_id TEXT REFERENCES projects(project_id),
  logical_session_id TEXT REFERENCES logical_sessions(logical_session_id),
  control_lease_id TEXT REFERENCES control_leases(control_lease_id),
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ip_hash TEXT,
  user_agent_hash TEXT,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX audit_workspace_idx ON audit_entries(workspace_id, created_at DESC);

CREATE TRIGGER commands_immutable_update BEFORE UPDATE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
CREATE TRIGGER commands_immutable_delete BEFORE DELETE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
CREATE TRIGGER dispatch_attempts_immutable_update BEFORE UPDATE ON dispatch_attempts
BEGIN SELECT RAISE(ABORT, 'dispatch attempts are immutable'); END;
CREATE TRIGGER dispatch_attempts_immutable_delete BEFORE DELETE ON dispatch_attempts
BEGIN SELECT RAISE(ABORT, 'dispatch attempts are immutable'); END;
`;

const MIGRATION_2 = `
ALTER TABLE machines ADD COLUMN codex_version TEXT;
ALTER TABLE machines ADD COLUMN schema_hash TEXT;
ALTER TABLE machines ADD COLUMN credential_protection_level TEXT NOT NULL DEFAULT 'unknown'
  CHECK (credential_protection_level IN ('unknown','os_keychain','software_protected','file_restricted'));
ALTER TABLE machines ADD COLUMN security_reason TEXT;
`;

const MIGRATION_3 = `
ALTER TABLE machines ADD COLUMN current_producer_epoch TEXT;
ALTER TABLE producer_streams ADD COLUMN sealed INTEGER NOT NULL DEFAULT 0 CHECK (sealed IN (0,1));
ALTER TABLE producer_streams ADD COLUMN resume_through_host_seq INTEGER;
`;

const MIGRATION_4 = `
ALTER TABLE logical_sessions ADD COLUMN content_epoch INTEGER NOT NULL DEFAULT 1;
DROP TRIGGER commands_immutable_update;
ALTER TABLE commands ADD COLUMN content_epoch INTEGER NOT NULL DEFAULT 1;
CREATE TABLE command_contents (
  command_id TEXT PRIMARY KEY REFERENCES commands(command_id),
  body_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;
INSERT INTO command_contents(command_id,body_json,created_at,expires_at)
  SELECT command_id,payload_json,created_at,datetime(created_at, '+7 days') FROM commands;
UPDATE commands SET payload_json='{}';
CREATE TRIGGER commands_immutable_update BEFORE UPDATE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
CREATE TABLE content_tombstones (
  event_id TEXT PRIMARY KEY REFERENCES durable_events(event_id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  payload_hash TEXT NOT NULL,
  deleted_content_epoch INTEGER NOT NULL,
  tombstone_content_epoch INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('expired','user_deleted')),
  deleted_at TEXT NOT NULL
) STRICT;
CREATE INDEX content_tombstones_session_idx ON content_tombstones(logical_session_id, deleted_at);
CREATE TRIGGER content_tombstones_immutable_update BEFORE UPDATE ON content_tombstones
BEGIN SELECT RAISE(ABORT, 'content tombstones are immutable'); END;
CREATE TRIGGER content_tombstones_immutable_delete BEFORE DELETE ON content_tombstones
BEGIN SELECT RAISE(ABORT, 'content tombstones are immutable'); END;
`;

const MIGRATION_5 = `
CREATE TABLE project_turn_reservations (
  project_id TEXT PRIMARY KEY REFERENCES projects(project_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  command_id TEXT UNIQUE REFERENCES commands(command_id),
  native_turn_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('accepted','dispatching','active','unknown','migration_conflict')),
  conflict_count INTEGER NOT NULL DEFAULT 1 CHECK (conflict_count >= 1),
  version INTEGER NOT NULL DEFAULT 1,
  reserved_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX project_turn_reservations_session_idx
  ON project_turn_reservations(logical_session_id);

CREATE TABLE project_turn_migration_members (
  project_id TEXT NOT NULL REFERENCES project_turn_reservations(project_id) ON DELETE CASCADE,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  command_id TEXT REFERENCES commands(command_id),
  native_turn_id TEXT,
  resolved_at TEXT,
  PRIMARY KEY(project_id, logical_session_id)
) STRICT, WITHOUT ROWID;

-- Older builds could have more than one apparently active Session for a
-- Project. Collapse those rows into an explicit migration_conflict freeze.
-- It intentionally has no command/native turn owner, so one Session's terminal
-- event cannot release the Project while another legacy turn may still run.
INSERT INTO project_turn_reservations(
  project_id,logical_session_id,command_id,native_turn_id,state,conflict_count,
  version,reserved_at,updated_at
)
SELECT
  project_id,
  logical_session_id,
  CASE WHEN conflict_count > 1 THEN NULL ELSE command_id END,
  CASE WHEN conflict_count > 1 THEN NULL ELSE active_turn_id END,
  CASE WHEN conflict_count > 1 THEN 'migration_conflict' ELSE state END,
  conflict_count,
  1,
  updated_at,
  updated_at
FROM (
  SELECT
    s.project_id,
    s.logical_session_id,
    s.active_turn_id,
    s.updated_at,
    CASE
      WHEN s.execution_state='unknown' OR s.active_turn_id IS NULL THEN 'unknown'
      ELSE 'active'
    END AS state,
    (
      SELECT c.command_id FROM commands c
      WHERE c.logical_session_id=s.logical_session_id AND c.type='turn.start'
      ORDER BY c.created_at DESC LIMIT 1
    ) AS command_id,
    COUNT(*) OVER (PARTITION BY s.project_id) AS conflict_count,
    ROW_NUMBER() OVER (
      PARTITION BY s.project_id
      ORDER BY CASE WHEN s.execution_state='unknown' THEN 0 ELSE 1 END, s.updated_at DESC
    ) AS reservation_rank
  FROM logical_sessions s
  WHERE s.managed=1
    AND s.execution_state IN ('running','awaiting_approval','unknown')
)
WHERE reservation_rank=1;

INSERT INTO project_turn_migration_members(
  project_id,logical_session_id,command_id,native_turn_id
)
SELECT
  s.project_id,
  s.logical_session_id,
  (
    SELECT c.command_id FROM commands c
    WHERE c.logical_session_id=s.logical_session_id AND c.type='turn.start'
    ORDER BY c.created_at DESC LIMIT 1
  ),
  s.active_turn_id
FROM logical_sessions s
WHERE s.managed=1
  AND s.execution_state IN ('running','awaiting_approval','unknown')
  AND (
    SELECT COUNT(*) FROM logical_sessions peers
    WHERE peers.project_id=s.project_id AND peers.managed=1
      AND peers.execution_state IN ('running','awaiting_approval','unknown')
  ) > 1;
`;

const MIGRATION_6 = `
ALTER TABLE project_turn_reservations ADD COLUMN bound_producer_epoch TEXT;
ALTER TABLE project_turn_reservations ADD COLUMN bound_app_server_epoch TEXT;
ALTER TABLE project_turn_reservations ADD COLUMN binding_state TEXT NOT NULL DEFAULT 'unbound'
  CHECK (binding_state IN ('unbound','bound','legacy_unbound'));
UPDATE project_turn_reservations SET binding_state='legacy_unbound'
  WHERE state<>'migration_conflict' AND native_turn_id IS NOT NULL;

ALTER TABLE producer_streams ADD COLUMN max_declared_host_seq INTEGER NOT NULL DEFAULT 0;
UPDATE producer_streams SET max_declared_host_seq=MAX(
  next_expected_host_seq - 1,
  COALESCE(resume_through_host_seq, 0)
);
ALTER TABLE producer_streams ADD COLUMN resume_connection_id TEXT REFERENCES agent_connections(connection_id);

CREATE TABLE reconciliation_cycles (
  reconciliation_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL UNIQUE REFERENCES agent_connections(connection_id),
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  producer_epoch TEXT NOT NULL,
  app_server_epoch TEXT NOT NULL,
  capacity TEXT NOT NULL CHECK (capacity IN ('unknown','idle','busy','saturated')),
  state TEXT NOT NULL CHECK (state IN ('pending','complete')) DEFAULT 'pending',
  created_at TEXT NOT NULL,
  completed_at TEXT
) STRICT;

CREATE TABLE reconciliation_stream_targets (
  reconciliation_id TEXT NOT NULL REFERENCES reconciliation_cycles(reconciliation_id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL,
  producer_epoch TEXT NOT NULL,
  through_host_seq INTEGER NOT NULL CHECK (through_host_seq >= 0),
  is_current INTEGER NOT NULL CHECK (is_current IN (0,1)),
  PRIMARY KEY(reconciliation_id, producer_epoch),
  FOREIGN KEY(machine_id, producer_epoch) REFERENCES producer_streams(machine_id, producer_epoch)
) STRICT, WITHOUT ROWID;
CREATE INDEX reconciliation_stream_connection_idx
  ON reconciliation_stream_targets(reconciliation_id, machine_id);

CREATE TABLE reconciliation_session_targets (
  reconciliation_id TEXT NOT NULL REFERENCES reconciliation_cycles(reconciliation_id) ON DELETE CASCADE,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  PRIMARY KEY(reconciliation_id, logical_session_id)
) STRICT, WITHOUT ROWID;
`;

const MIGRATION_7 = `
CREATE TABLE enrollment_transactions (
  enrollment_id TEXT PRIMARY KEY,
  bootstrap_secret_hash TEXT NOT NULL UNIQUE,
  claim_token_hash TEXT UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  public_key_spki TEXT,
  public_key_fingerprint TEXT,
  verification_phrase TEXT,
  proof_challenge TEXT,
  requested_name TEXT,
  platform TEXT,
  platform_release TEXT,
  architecture TEXT,
  agent_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('created','claimed','confirmed','redeemed','expired','cancelled')),
  machine_id TEXT REFERENCES machines(machine_id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  claimed_at TEXT,
  confirmed_at TEXT,
  redeemed_at TEXT,
  cancelled_at TEXT,
  create_ip_hash TEXT,
  claim_ip_hash TEXT,
  confirm_ip_hash TEXT
) STRICT;
CREATE INDEX enrollment_owner_idx
  ON enrollment_transactions(workspace_id, user_id, client_session_id, created_at DESC);
CREATE INDEX enrollment_expiry_idx ON enrollment_transactions(status, expires_at);
`;

const MIGRATION_8 = `
ALTER TABLE enrollment_transactions ADD COLUMN credential_id TEXT REFERENCES machine_credentials(credential_id);
ALTER TABLE enrollment_transactions ADD COLUMN recovery_expires_at TEXT;
CREATE UNIQUE INDEX enrollment_credential_idx
  ON enrollment_transactions(credential_id) WHERE credential_id IS NOT NULL;
`;

const MIGRATION_9 = `
ALTER TABLE machines ADD COLUMN display_alias TEXT;
`;

const MIGRATION_10 = `
ALTER TABLE execution_segments ADD COLUMN history_mode TEXT
  CHECK (history_mode IN ('legacy','paginated'));
`;

const MIGRATION_11 = `
DROP TRIGGER commands_immutable_update;
DROP TRIGGER commands_immutable_delete;
DROP INDEX commands_session_idx;
PRAGMA legacy_alter_table=ON;
ALTER TABLE commands RENAME TO commands_before_p0b;
CREATE TABLE commands (
  command_id TEXT PRIMARY KEY,
  client_mutation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_user_id TEXT NOT NULL REFERENCES users(user_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  control_lease_id TEXT REFERENCES control_leases(control_lease_id),
  type TEXT NOT NULL CHECK (type IN ('thread.claim','turn.start','turn.queue','turn.steer','turn.cancel','approval.decide_once')),
  precondition_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  content_epoch INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(workspace_id, actor_client_session_id, client_mutation_id)
) STRICT;
INSERT INTO commands(
  command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,
  logical_session_id,execution_segment_id,control_lease_id,type,precondition_json,payload_json,
  content_epoch,created_at,expires_at
)
SELECT command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,
  logical_session_id,execution_segment_id,control_lease_id,type,precondition_json,payload_json,
  content_epoch,created_at,expires_at
FROM commands_before_p0b;
DROP TABLE commands_before_p0b;
PRAGMA legacy_alter_table=OFF;
CREATE INDEX commands_session_idx ON commands(logical_session_id, created_at);
CREATE TRIGGER commands_immutable_update BEFORE UPDATE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
CREATE TRIGGER commands_immutable_delete BEFORE DELETE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;

ALTER TABLE logical_sessions ADD COLUMN queue_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE turn_queue (
  queue_item_id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL UNIQUE REFERENCES commands(command_id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  accepted_queue_version INTEGER NOT NULL,
  position INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','dispatching','cancelled','expired','invalidated')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(logical_session_id, position)
) STRICT;
CREATE INDEX turn_queue_head_idx ON turn_queue(logical_session_id, state, position);
`;

const MIGRATION_12 = `
ALTER TABLE projects ADD COLUMN sync_content INTEGER NOT NULL DEFAULT 1 CHECK (sync_content IN (0,1));
ALTER TABLE projects ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 7 CHECK (retention_days IN (1,3,7,14,30));
`;

const MIGRATION_13 = `
DROP TRIGGER commands_immutable_update;
DROP TRIGGER commands_immutable_delete;
DROP INDEX commands_session_idx;
PRAGMA legacy_alter_table=ON;
ALTER TABLE commands RENAME TO commands_before_thread_release;
CREATE TABLE commands (
  command_id TEXT PRIMARY KEY,
  client_mutation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_user_id TEXT NOT NULL REFERENCES users(user_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  control_lease_id TEXT REFERENCES control_leases(control_lease_id),
  type TEXT NOT NULL CHECK (type IN ('thread.claim','thread.release','turn.start','turn.queue','turn.steer','turn.cancel','approval.decide_once')),
  precondition_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  content_epoch INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(workspace_id, actor_client_session_id, client_mutation_id)
) STRICT;
INSERT INTO commands(
  command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,
  logical_session_id,execution_segment_id,control_lease_id,type,precondition_json,payload_json,
  content_epoch,created_at,expires_at
)
SELECT command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,
  logical_session_id,execution_segment_id,control_lease_id,type,precondition_json,payload_json,
  content_epoch,created_at,expires_at
FROM commands_before_thread_release;
DROP TABLE commands_before_thread_release;
PRAGMA legacy_alter_table=OFF;
CREATE INDEX commands_session_idx ON commands(logical_session_id, created_at);
CREATE TRIGGER commands_immutable_update BEFORE UPDATE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
CREATE TRIGGER commands_immutable_delete BEFORE DELETE ON commands
BEGIN SELECT RAISE(ABORT, 'commands are immutable'); END;
`;

const MIGRATION_14 = `
ALTER TABLE machines ADD COLUMN command_types_json TEXT;
ALTER TABLE machines ADD COLUMN runtime_read_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE machines ADD COLUMN runtime_read_only_reasons_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE machines ADD COLUMN maintenance_types_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE machines ADD COLUMN discovery_json TEXT;
ALTER TABLE machines ADD COLUMN codex_profile_json TEXT;
ALTER TABLE enrollment_transactions ADD COLUMN preauthorized INTEGER NOT NULL DEFAULT 0;
ALTER TABLE enrollment_transactions ADD COLUMN consent_at TEXT;
ALTER TABLE logical_sessions ADD COLUMN management_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE logical_sessions ADD COLUMN codex_profile_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE logical_sessions ADD COLUMN session_cwd TEXT;
CREATE TABLE native_thread_bindings (
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  codex_profile_id TEXT NOT NULL,
  native_thread_id TEXT NOT NULL,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  execution_segment_id TEXT NOT NULL REFERENCES execution_segments(execution_segment_id),
  PRIMARY KEY(machine_id,codex_profile_id,native_thread_id)
) STRICT;
INSERT INTO native_thread_bindings(machine_id,codex_profile_id,native_thread_id,logical_session_id,execution_segment_id)
SELECT machine_id,'default',native_thread_id,logical_session_id,execution_segment_id FROM (
  SELECT e.machine_id,e.native_thread_id,e.logical_session_id,e.execution_segment_id,
    row_number() OVER (PARTITION BY e.machine_id,e.native_thread_id ORDER BY
      EXISTS(SELECT 1 FROM commands c WHERE c.logical_session_id=e.logical_session_id) DESC,
      e.created_at,e.execution_segment_id) AS position
  FROM execution_segments e WHERE e.native_thread_id IS NOT NULL
) WHERE position=1;
CREATE INDEX sessions_filter_page_idx ON logical_sessions(workspace_id,project_id,updated_at,logical_session_id);
CREATE TABLE machine_operations (
  operation_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  client_mutation_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('catalog.refresh','agent.update','runtime.reconnect','diagnostics.collect')),
  state TEXT NOT NULL CHECK(state IN ('accepted','running','succeeded','failed','unknown','expired')),
  result_json TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(machine_id,actor_client_session_id,client_mutation_id)
) STRICT;
CREATE TABLE credential_renewal_challenges (
  challenge_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL REFERENCES machines(machine_id),
  credential_id TEXT NOT NULL REFERENCES machine_credentials(credential_id),
  message TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  renewed_credential_id TEXT REFERENCES machine_credentials(credential_id),
  completed_at TEXT
) STRICT;
CREATE TABLE session_creation_requests (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  actor_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
  client_mutation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
  PRIMARY KEY(workspace_id,actor_client_session_id,client_mutation_id)
) STRICT;
`;

export type DbRow = Record<string, SQLInputValue>;

export class ControlPlaneDatabase {
  readonly sqlite: DatabaseConnection;
  readonly backend: "sqlite" | "postgresql";
  private readScope: { ids: string[]; groups: string[][]; keyColumn: "logical_session_id" | "command_id" | "event_id"; cache: Map<string, unknown[]> } | undefined;

  constructor(path: string, postgres?: PostgresOptions) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.backend = postgres ? "postgresql" : "sqlite";
    if (postgres) {
      this.sqlite = new PostgresDatabase(postgres);
      return;
    }
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec("PRAGMA foreign_keys = ON");
    this.sqlite.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") this.sqlite.exec("PRAGMA journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    const version = Number((this.sqlite.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version > 76) throw new Error(`Database schema ${version} is newer than this binary`);
    let currentVersion = version;
    if (version < 1) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_1);
        this.sqlite.exec("PRAGMA user_version = 1");
      });
      currentVersion = 1;
    }
    if (currentVersion < 2) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_2);
        this.sqlite.exec("PRAGMA user_version = 2");
      });
      currentVersion = 2;
    }
    if (currentVersion < 3) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_3);
        this.sqlite.exec("PRAGMA user_version = 3");
      });
      currentVersion = 3;
    }
    if (currentVersion < 4) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_4);
        this.sqlite.exec("PRAGMA user_version = 4");
      });
      currentVersion = 4;
    }
    if (currentVersion < 5) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_5);
        this.sqlite.exec("PRAGMA user_version = 5");
      });
      currentVersion = 5;
    }
    if (currentVersion < 6) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_6);
        this.sqlite.exec("PRAGMA user_version = 6");
      });
      currentVersion = 6;
    }
    if (currentVersion < 7) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_7);
        this.sqlite.exec("PRAGMA user_version = 7");
      });
      currentVersion = 7;
    }
    if (currentVersion < 8) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_8);
        this.sqlite.exec("PRAGMA user_version = 8");
      });
      currentVersion = 8;
    }
    if (currentVersion < 9) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_9);
        this.sqlite.exec("PRAGMA user_version = 9");
      });
      currentVersion = 9;
    }
    if (currentVersion < 10) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_10);
        this.sqlite.exec("PRAGMA user_version = 10");
      });
      currentVersion = 10;
    }
    if (currentVersion < 11) {
      // Rebuilding the immutable commands table expands its CHECK constraint.
      // Keep child foreign keys pointed at the replacement table and verify
      // the entire graph before re-enabling enforcement.
      this.sqlite.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.sqlite.exec(MIGRATION_11);
          this.sqlite.exec("PRAGMA user_version = 11");
        });
        const violation = this.sqlite.prepare("PRAGMA foreign_key_check").get();
        if (violation) throw new Error(`Database schema 11 foreign-key check failed: ${JSON.stringify(violation)}`);
      } finally {
        this.sqlite.exec("PRAGMA foreign_keys = ON");
      }
      currentVersion = 11;
    }
    if (currentVersion < 12) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_12);
        this.sqlite.exec("PRAGMA user_version = 12");
      });
      currentVersion = 12;
    }
    if (currentVersion < 13) {
      this.sqlite.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.sqlite.exec(MIGRATION_13);
          this.sqlite.exec("PRAGMA user_version = 13");
        });
        const violation = this.sqlite.prepare("PRAGMA foreign_key_check").get();
        if (violation) throw new Error(`Database schema 13 foreign-key check failed: ${JSON.stringify(violation)}`);
      } finally {
        this.sqlite.exec("PRAGMA foreign_keys = ON");
      }
      currentVersion = 13;
    }
    if (currentVersion < 14) {
      this.transaction(() => {
        this.sqlite.exec(MIGRATION_14);
        this.sqlite.exec("PRAGMA user_version = 14");
      });
    }
    if (currentVersion < 15) {
      this.transaction(() => {
        this.sqlite.exec("ALTER TABLE machines ADD COLUMN codex_catalog_json TEXT; ALTER TABLE logical_sessions ADD COLUMN runtime_settings_json TEXT;");
        this.sqlite.exec(`CREATE TABLE codex_preferences (
          workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
          scope TEXT NOT NULL CHECK(scope IN ('machine','project','session')),
          target_id TEXT NOT NULL, settings_json TEXT, revision INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL, PRIMARY KEY(workspace_id,scope,target_id)
        );`);
        this.sqlite.exec("PRAGMA user_version = 15");
      });
    }
    if (currentVersion < 16) {
      // Same immutable-table rebuild as v13, with a fixed v16 command vocabulary.
      const migration = MIGRATION_13.replaceAll("commands_before_thread_release", "commands_before_native_workbench")
        .replace("'thread.claim','thread.release','turn.start','turn.queue','turn.steer','turn.cancel','approval.decide_once'",
          "'thread.claim','thread.release','thread.rename','thread.archive','thread.unarchive','thread.fork','turn.start','turn.compact','turn.review','turn.queue','turn.steer','turn.cancel','approval.decide_once','input.respond','codex.inspect'");
      this.sqlite.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.sqlite.exec(migration);
          const violation = this.sqlite.prepare("PRAGMA foreign_key_check").get();
          if (violation) throw new Error(`Database schema 16 foreign-key check failed: ${JSON.stringify(violation)}`);
          this.sqlite.exec("PRAGMA user_version = 16");
        });
      } finally { this.sqlite.exec("PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON"); }
    }
    if (currentVersion < 17) {
      const migration = MIGRATION_13.replaceAll("commands_before_thread_release", "commands_before_terminal_controls")
        .replace("'thread.claim','thread.release','turn.start','turn.queue','turn.steer','turn.cancel','approval.decide_once'",
          "'thread.claim','thread.release','thread.rename','thread.archive','thread.unarchive','thread.fork','turn.start','turn.compact','turn.review','turn.queue','turn.steer','turn.cancel','approval.decide_once','input.respond','codex.inspect','thread.terminals.stop'");
      this.sqlite.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.sqlite.exec(migration);
          if (this.sqlite.prepare("PRAGMA foreign_key_check").get()) throw new Error("Database schema 17 foreign-key check failed");
          this.sqlite.exec("PRAGMA user_version = 17");
        });
      } finally { this.sqlite.exec("PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON"); }
    }
    if (currentVersion < 18) {
      this.transaction(() => {
        // Older-version migration fixtures may retain newer additive columns.
        const columns = this.sqlite.prepare("PRAGMA table_info(machines)").all() as { name: string }[];
        if (!columns.some(column => column.name === "paginated_history")) {
          this.sqlite.exec("ALTER TABLE machines ADD COLUMN paginated_history INTEGER NOT NULL DEFAULT 0 CHECK (paginated_history IN (0,1))");
        }
        this.sqlite.exec("PRAGMA user_version = 18");
      });
    }
    if (currentVersion < 19) {
      this.transaction(() => {
        const add = (table: string, column: string, definition: string) => {
          const columns = this.sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
          if (!columns.some(entry => entry.name === column)) this.sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        };
        add("machines", "permission_profiles", "INTEGER NOT NULL DEFAULT 0 CHECK(permission_profiles IN (0,1))");
        add("commands", "request_hash", "TEXT");
        this.sqlite.exec(`CREATE TABLE IF NOT EXISTS permission_preferences (
          workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
          scope TEXT NOT NULL CHECK(scope IN ('machine','project','session')),
          target_id TEXT NOT NULL, profile TEXT CHECK(profile IN ('project','network','full')),
          revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY(workspace_id,scope,target_id)
        ); PRAGMA user_version = 19`);
      });
    }
    if (currentVersion < 20) {
      this.transaction(() => {
        const columns = this.sqlite.prepare("PRAGMA table_info(machines)").all() as { name: string }[];
        if (!columns.some(column => column.name === "cloud_image_revision")) this.sqlite.exec("ALTER TABLE machines ADD COLUMN cloud_image_revision INTEGER NOT NULL DEFAULT 0");
        this.sqlite.exec(`CREATE TABLE IF NOT EXISTS cloud_images (
            machine_id TEXT NOT NULL REFERENCES machines(machine_id), image_hash TEXT NOT NULL,
            data_url TEXT, size_bytes INTEGER NOT NULL CHECK(size_bytes>=0), created_at TEXT NOT NULL, deleted_at TEXT,
            PRIMARY KEY(machine_id,image_hash)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS cloud_images_usage ON cloud_images(machine_id,size_bytes) WHERE data_url IS NOT NULL;
          CREATE TABLE IF NOT EXISTS cloud_image_refs (
            owner_type TEXT NOT NULL CHECK(owner_type IN ('command','event')), owner_id TEXT NOT NULL,
            machine_id TEXT NOT NULL, image_hash TEXT NOT NULL,
            PRIMARY KEY(owner_type,owner_id,machine_id,image_hash),
            FOREIGN KEY(machine_id,image_hash) REFERENCES cloud_images(machine_id,image_hash)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS cloud_image_refs_asset ON cloud_image_refs(machine_id,image_hash);
          PRAGMA user_version = 20`);
        new CloudImages(this).migrateInlineImages();
      });
    }
    if (version < 21) {
      this.transaction(() => {
        const schema = this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_recovery");
        this.sqlite.exec(schema.replace("'diagnostics.collect'", "'diagnostics.collect','session.reconcile'"));
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_before_recovery; DROP TABLE machine_operations_before_recovery");
        if (!this.all<{name:string}>("PRAGMA table_info(machine_operations)").some(c=>c.name === "request_json")) this.sqlite.exec("ALTER TABLE machine_operations ADD COLUMN request_json TEXT");
        this.sqlite.exec("PRAGMA user_version = 21");
        if (this.all("PRAGMA foreign_key_check").length) throw new Error("Recovery migration violated foreign keys");
      });
    }

    if (version < 22) {
      const schema = this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='commands'")!.sql;
      const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE type IN ('index','trigger') AND tbl_name='commands' AND sql IS NOT NULL");
      if (!schema.includes("'thread.fork'")) throw new Error("Unexpected command schema before deletion migration");
      this.sqlite.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON");
      try { this.transaction(() => {
        this.sqlite.exec("ALTER TABLE commands RENAME TO commands_before_native_deletion");
        this.sqlite.exec(schema.replace("'thread.fork'", "'thread.fork','thread.delete.preview','thread.delete'"));
        this.sqlite.exec("INSERT INTO commands SELECT * FROM commands_before_native_deletion; DROP TABLE commands_before_native_deletion");
        for (const index of indexes) this.sqlite.exec(index.sql);
        if (!this.all<{name:string}>("PRAGMA table_info(logical_sessions)").some(c=>c.name==="deleted_at")) this.sqlite.exec("ALTER TABLE logical_sessions ADD COLUMN deleted_at TEXT");
        this.sqlite.exec(`CREATE TABLE IF NOT EXISTS native_session_deletions (
          machine_id TEXT NOT NULL, codex_profile_id TEXT NOT NULL, native_thread_id TEXT NOT NULL,
          command_id TEXT NOT NULL, deleted_at TEXT NOT NULL, PRIMARY KEY(machine_id,codex_profile_id,native_thread_id)
        ) STRICT; PRAGMA user_version = 22`);
        if(this.all("PRAGMA foreign_key_check").length)throw new Error("Native deletion migration violated foreign keys");
      }); } finally {this.sqlite.exec("PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON");}
    }
    if (version < 23) {
      this.transaction(() => {
        const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_journal");
        this.sqlite.exec(schema.replace("'session.reconcile'", "'session.reconcile','commands.reconcile'"));
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_before_journal; DROP TABLE machine_operations_before_journal; PRAGMA user_version = 23");
        if(this.all("PRAGMA foreign_key_check").length)throw new Error("Journal recovery migration violated foreign keys");
      });
    }
    if (version < 24) {
      this.transaction(() => {
        const schema = this.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='turn_queue'")!.sql;
        this.sqlite.exec("ALTER TABLE turn_queue RENAME TO turn_queue_before_completion");
        this.sqlite.exec(schema.replace("'cancelled','expired','invalidated'", "'cancelled','expired','invalidated','applied','unknown'"));
        this.sqlite.exec(`INSERT INTO turn_queue SELECT * FROM turn_queue_before_completion;
          DROP TABLE turn_queue_before_completion;
          CREATE INDEX turn_queue_head_idx ON turn_queue(logical_session_id,state,position);
          PRAGMA user_version = 24`);
        if (this.all("PRAGMA foreign_key_check").length) throw new Error("Queue completion migration violated foreign keys");
      });
    }
    if (version < 25) {
      this.transaction(() => {
        const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_images");
        this.sqlite.exec(schema.includes("'images.preview'") ? schema : schema.replace("'commands.reconcile'", "'commands.reconcile','images.preview','images.clean'"));
        this.sqlite.exec(`INSERT INTO machine_operations SELECT * FROM machine_operations_before_images;
          DROP TABLE machine_operations_before_images;
          CREATE TABLE IF NOT EXISTS image_uploads (
            machine_id TEXT NOT NULL, logical_session_id TEXT NOT NULL, execution_segment_id TEXT NOT NULL,
            command_id TEXT NOT NULL, image_hash TEXT NOT NULL, cleaned_at TEXT,
            PRIMARY KEY(machine_id,command_id,image_hash)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS image_uploads_session ON image_uploads(machine_id,logical_session_id);
          CREATE TABLE IF NOT EXISTS image_cleaned_turns (
            machine_id TEXT NOT NULL, logical_session_id TEXT NOT NULL, native_thread_id TEXT NOT NULL,
            native_turn_id TEXT NOT NULL, image_hash TEXT NOT NULL,
            PRIMARY KEY(machine_id,logical_session_id,native_thread_id,native_turn_id,image_hash)
          ) STRICT;
          INSERT OR IGNORE INTO image_uploads(machine_id,logical_session_id,execution_segment_id,command_id,image_hash)
            SELECT r.machine_id,c.logical_session_id,c.execution_segment_id,c.command_id,r.image_hash
            FROM cloud_image_refs r JOIN commands c ON c.command_id=r.owner_id WHERE r.owner_type='command';
          PRAGMA user_version=25`);
        if(this.all("PRAGMA foreign_key_check").length)throw new Error("Image cleanup migration violated foreign keys");
      });
    }
    if (version < 26) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE session_usage (
        logical_session_id TEXT PRIMARY KEY REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        native_thread_id TEXT NOT NULL, epoch TEXT NOT NULL, counters_json TEXT NOT NULL, last_json TEXT NOT NULL,
        recorded_json TEXT NOT NULL, first_at TEXT NOT NULL, observed_at TEXT NOT NULL, context_window INTEGER, discontinuities INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE usage_days (
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE, day TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL, reasoning_output_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
        PRIMARY KEY(logical_session_id,day)
      ) STRICT;
      CREATE TABLE machine_usage (
        machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id) ON DELETE CASCADE, account_key TEXT, observed_at TEXT NOT NULL, windows_json TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=26`);
    });
    if (version < 27) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS usage_intervals (
        id INTEGER PRIMARY KEY,
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, total_tokens INTEGER NOT NULL,
        precision TEXT NOT NULL CHECK(precision IN ('day','observation'))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS usage_intervals_session_time ON usage_intervals(logical_session_id,ends_at);
      INSERT INTO usage_intervals(logical_session_id,starts_at,ends_at,total_tokens,precision)
        SELECT logical_session_id,day || 'T00:00:00.000Z',day || 'T23:59:59.999Z',total_tokens,'day'
        FROM usage_days WHERE NOT EXISTS(SELECT 1 FROM usage_intervals);
      PRAGMA user_version=27`);
    });
    if (version < 28) this.transaction(() => {
      const columns=new Set(this.all<{name:string}>("PRAGMA table_info(usage_intervals)").map(column=>column.name));
      if(!columns.has("input_tokens"))this.sqlite.exec("ALTER TABLE usage_intervals ADD COLUMN input_tokens INTEGER");
      if(!columns.has("cached_input_tokens"))this.sqlite.exec("ALTER TABLE usage_intervals ADD COLUMN cached_input_tokens INTEGER");
      this.sqlite.exec("PRAGMA user_version=28");
    });
    if (version < 29) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS writing_learning (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        user_id TEXT NOT NULL REFERENCES users(user_id),
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 0, scope TEXT NOT NULL DEFAULT 'project',
        after_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id,session_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS writing_memory (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        user_id TEXT NOT NULL REFERENCES users(user_id), scope TEXT NOT NULL,
        target_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        phrase TEXT NOT NULL, replacement TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('candidate','active','deleted')),
        source_session TEXT, source_event TEXT, uses INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(user_id,scope,target_id,fingerprint)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS writing_memory_scope ON writing_memory(user_id,scope,target_id,status);
      CREATE TABLE IF NOT EXISTS writing_ai (
        user_id TEXT PRIMARY KEY REFERENCES users(user_id), workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        endpoint TEXT NOT NULL, model TEXT NOT NULL, encrypted_key TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      PRAGMA user_version=29`);
    });
    if (version < 30) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS writing_history_feedback (
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        source_event TEXT NOT NULL REFERENCES durable_events(event_id) ON DELETE CASCADE,
        rating TEXT NOT NULL CHECK(rating IN ('useful','unhelpful')), updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id,source_event)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS writing_history_feedback_session ON writing_history_feedback(user_id,session_id);
      PRAGMA user_version=30`);
    });
    if (version < 31) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS writing_defaults (
        user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE, settings_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS writing_overrides (
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        settings_json TEXT NOT NULL, PRIMARY KEY(user_id,session_id)
      ) STRICT;
      INSERT OR IGNORE INTO writing_overrides(user_id,session_id,settings_json)
        SELECT user_id,session_id,'{"learning":false}' FROM writing_learning WHERE enabled=0;`);
      const columns=new Set(this.all<{name:string}>("PRAGMA table_info(writing_memory)").map(row=>row.name));
      if (!columns.has("automatic")) this.sqlite.exec("ALTER TABLE writing_memory ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0");
      if (!columns.has("source_question")) this.sqlite.exec("ALTER TABLE writing_memory ADD COLUMN source_question TEXT");
      this.sqlite.exec("UPDATE writing_memory SET automatic=1 WHERE status='candidate'; PRAGMA user_version=31");
    });
    if (version < 32) this.transaction(() => {
      const schema = this.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if (!schema.includes("'project.add'")) {
        if (!schema.includes("'images.clean'")) throw new Error("Unexpected machine operation schema before project creation migration");
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_project_add");
        this.sqlite.exec(schema.replace("'images.clean'", "'images.clean','project.add'"));
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_before_project_add; DROP TABLE machine_operations_before_project_add");
      }
      this.sqlite.exec("PRAGMA user_version=32");
      if (this.all("PRAGMA foreign_key_check").length) throw new Error("Project creation migration violated foreign keys");
    });
    if (version < 33) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS attachment_uploads (
        machine_id TEXT NOT NULL, logical_session_id TEXT NOT NULL, execution_segment_id TEXT NOT NULL,
        command_id TEXT NOT NULL, relative_path TEXT NOT NULL, size_bytes INTEGER NOT NULL, content_hash TEXT NOT NULL,
        cleaned_at TEXT, PRIMARY KEY(machine_id,command_id,relative_path)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS attachment_uploads_session ON attachment_uploads(machine_id,logical_session_id,cleaned_at);
      PRAGMA user_version=33`);
      const rows=this.all<{machine_id:string;logical_session_id:string;execution_segment_id:string;command_id:string;body_json:string}>(`SELECT s.machine_id,c.logical_session_id,c.execution_segment_id,c.command_id,cc.body_json FROM command_contents cc JOIN commands c USING(command_id) JOIN logical_sessions s USING(logical_session_id) WHERE cc.deleted_at IS NULL AND cc.body_json LIKE '%"attachments"%'`);
      for(const row of rows){try{const body=JSON.parse(row.body_json);if(!Array.isArray(body?.attachments))continue;for(const value of body.attachments){if(!value||typeof value.relativePath!=="string"||typeof value.data!=="string")continue;const bytes=Buffer.from(value.data,"base64");this.run("INSERT OR IGNORE INTO attachment_uploads(machine_id,logical_session_id,execution_segment_id,command_id,relative_path,size_bytes,content_hash) VALUES(?,?,?,?,?,?,?)",row.machine_id,row.logical_session_id,row.execution_segment_id,row.command_id,value.relativePath,bytes.length,createHash("sha256").update(bytes).digest("hex"));}}catch{continue;}}
    });
    if (version < 34) this.transaction(() => {
      const columns=new Set(this.all<{name:string}>("PRAGMA table_info(machine_usage)").map(column=>column.name));
      if(!columns.has("credits_json"))this.sqlite.exec("ALTER TABLE machine_usage ADD COLUMN credits_json TEXT");
      this.sqlite.exec("PRAGMA user_version=34");
    });
    if (version < 35) this.transaction(() => {
      const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if(!schema.includes("'connection.repair'")) {
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_connection_repair");
        this.sqlite.exec(schema.replace("'catalog.refresh'", "'connection.repair','catalog.refresh'"));
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_before_connection_repair; DROP TABLE machine_operations_before_connection_repair");
      }
      this.sqlite.exec("PRAGMA user_version=35");
      if(this.all("PRAGMA foreign_key_check").length)throw new Error("Connection repair migration violated foreign keys");
    });
    if (version < 36) this.transaction(() => {
      if (!this.all<{ name: string }>("PRAGMA table_info(users)").some(column => column.name === "identity_id")) {
        this.sqlite.exec("ALTER TABLE users ADD COLUMN identity_id TEXT");
      }
      this.sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_identity_idx ON users(identity_id); PRAGMA user_version=36");
    });
    if (version < 37) this.transaction(() => {
      if (!this.all<{ name: string }>("PRAGMA table_info(users)").some(column => column.name === "disabled_at")) {
        this.sqlite.exec("ALTER TABLE users ADD COLUMN disabled_at TEXT");
      }
      this.sqlite.exec("PRAGMA user_version=37");
    });
    if (version < 38) this.transaction(() => {
      if (!this.all<{ name: string }>("PRAGMA table_info(machine_usage)").some(column => column.name === "reset_cards_available")) {
        this.sqlite.exec("ALTER TABLE machine_usage ADD COLUMN reset_cards_available INTEGER CHECK(reset_cards_available IS NULL OR reset_cards_available >= 0)");
      }
      this.sqlite.exec("PRAGMA user_version=38");
    });
    if (version < 39) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS scheduled_tasks (
        task_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        machine_id TEXT NOT NULL REFERENCES machines(machine_id),
        owner_user_id TEXT NOT NULL REFERENCES users(user_id),
        service_client_session_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        destination_session_id TEXT REFERENCES logical_sessions(logical_session_id) ON DELETE SET NULL,
        destination_kind TEXT NOT NULL CHECK(destination_kind IN ('existing','new')),
        schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('once','minutes','daily','weekdays','weekly')),
        schedule_json TEXT NOT NULL,
        timezone TEXT NOT NULL,
        next_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(enabled,next_at);
      CREATE TABLE IF NOT EXISTS scheduled_runs (
        run_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
        scheduled_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','dispatching','running','succeeded','failed','missed','needs_attention')),
        session_id TEXT REFERENCES logical_sessions(logical_session_id) ON DELETE SET NULL,
        command_id TEXT REFERENCES commands(command_id),
        detail TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(task_id,scheduled_at)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS scheduled_runs_pending ON scheduled_runs(status,scheduled_at);
      CREATE TABLE IF NOT EXISTS scheduled_notifications (
        notification_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL UNIQUE REFERENCES scheduled_runs(run_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(user_id),
        read_at TEXT,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS scheduled_notifications_unread ON scheduled_notifications(user_id,read_at,created_at);
      PRAGMA user_version=39`);
    });
    if (version < 40) this.transaction(() => {
      if (!this.all<{name:string}>("PRAGMA table_info(projects)").some(column => column.name === "provider")) this.sqlite.exec("ALTER TABLE projects ADD COLUMN provider TEXT NOT NULL DEFAULT 'codex' CHECK(provider IN ('codex','claude'))");
      this.sqlite.exec("PRAGMA user_version=40");
    });
    if (version < 41) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS claude_preferences (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        settings_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,logical_session_id)
      ) STRICT; PRAGMA user_version=41`);
    });

    if (version < 42) {
      const schema = this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='commands'")!.sql;
      const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE type IN ('index','trigger') AND tbl_name='commands' AND sql IS NOT NULL");
      if (!schema.includes("'codex.inspect'")) throw new Error("Unexpected command schema before Codex operations migration");
      this.sqlite.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON");
      try { this.transaction(() => {
        this.sqlite.exec("ALTER TABLE commands RENAME TO commands_before_codex_operations");
        this.sqlite.exec(schema.replace("'codex.inspect'", "'codex.inspect','codex.manage'"));
        this.sqlite.exec("INSERT INTO commands SELECT * FROM commands_before_codex_operations; DROP TABLE commands_before_codex_operations");
        for (const index of indexes) this.sqlite.exec(index.sql);
        if (this.all("PRAGMA foreign_key_check").length) throw new Error("Codex operations migration violated foreign keys");
        this.sqlite.exec("PRAGMA user_version=42");
      }); } finally { this.sqlite.exec("PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON"); }
    }

    if (version < 43) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS voice_sessions (
        voice_id TEXT PRIMARY KEY,
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
        project_id TEXT NOT NULL REFERENCES projects(project_id),
        machine_id TEXT NOT NULL REFERENCES machines(machine_id),
        closed_through INTEGER,
        owner_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
        lease_id TEXT NOT NULL REFERENCES control_leases(control_lease_id),
        binding_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('starting','active','closing','unknown','closed')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS voice_project_active ON voice_sessions(project_id) WHERE state<>'closed';
      PRAGMA user_version=43`);
    });

    if (version < 44) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS panel_voice_calls (
        voice_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        user_id TEXT NOT NULL REFERENCES users(user_id), owner_id TEXT NOT NULL REFERENCES client_sessions(client_session_id),
        machine_id TEXT NOT NULL REFERENCES machines(machine_id), binding_json TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('starting','active','closing','closed')), created_at TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS panel_voice_user_active ON panel_voice_calls(user_id) WHERE state<>'closed';
      CREATE TABLE IF NOT EXISTS panel_voice_jobs (
        job_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id), workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        voice_id TEXT NOT NULL REFERENCES panel_voice_calls(voice_id), request_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id), command_id TEXT NOT NULL REFERENCES commands(command_id),
        native_turn_id TEXT, state TEXT NOT NULL CHECK(state IN ('submitted','running','unknown','completed','failed','interrupted')), reported_call_id TEXT, created_at TEXT NOT NULL, UNIQUE(voice_id,request_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS panel_voice_jobs_owner ON panel_voice_jobs(user_id,created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS panel_voice_one_job ON panel_voice_jobs(user_id) WHERE state IN ('submitted','running','unknown');
      PRAGMA user_version=44`);
    });

    if (version < 45) this.transaction(() => {
      this.sqlite.exec(`ALTER TABLE codex_preferences RENAME TO codex_preferences_v44;
        CREATE TABLE codex_preferences (
          workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
          scope TEXT NOT NULL CHECK(scope IN ('workspace','machine','project','session')),
          target_id TEXT NOT NULL, settings_json TEXT, field_overrides_json TEXT,
          revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
          PRIMARY KEY(workspace_id,scope,target_id)
        );
        INSERT INTO codex_preferences(workspace_id,scope,target_id,settings_json,revision,updated_at)
          SELECT workspace_id,scope,target_id,settings_json,revision,updated_at FROM codex_preferences_v44;
        DROP TABLE codex_preferences_v44;
        ALTER TABLE permission_preferences RENAME TO permission_preferences_v44;
        CREATE TABLE permission_preferences (
          workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
          scope TEXT NOT NULL CHECK(scope IN ('workspace','machine','project','session')),
          target_id TEXT NOT NULL, profile TEXT CHECK(profile IN ('project','network','full')),
          revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY(workspace_id,scope,target_id)
        );
        INSERT INTO permission_preferences SELECT * FROM permission_preferences_v44;
        DROP TABLE permission_preferences_v44;
        PRAGMA user_version=45`);
    });

    if (version < 46) this.transaction(() => {
      const schema = this.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if (!schema.includes("'codex.host'")) {
        if (!schema.includes("'project.add'")) throw new Error("Unexpected host operation schema");
        const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='machine_operations' AND sql IS NOT NULL");
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_v45");
        this.sqlite.exec(schema.replace("'project.add'", "'project.add','codex.host'"));
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_v45; DROP TABLE machine_operations_v45");
        for (const index of indexes) this.sqlite.exec(index.sql);
      }
      if (this.all("PRAGMA foreign_key_check").length) throw new Error("Host management migration violated foreign keys");
      this.sqlite.exec("PRAGMA user_version=46");
    });

    if (version < 47) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS voice_preferences (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id),
        voice TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL
      ) STRICT; PRAGMA user_version=47`);
    });
    if (version < 48) this.transaction(() => {
      const schema = this.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='machine_operations' AND sql IS NOT NULL");
      this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_v47");
      this.sqlite.exec(schema.replace("'codex.host'", "'codex.host','versions.preview','versions.clean'"));
      this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_v47; DROP TABLE machine_operations_v47");
      for (const index of indexes) this.sqlite.exec(index.sql);
      if (this.all("PRAGMA foreign_key_check").length) throw new Error("Version cleanup migration violated foreign keys");
      this.sqlite.exec("PRAGMA user_version=48");
    });
    if (version < 49) this.transaction(() => {
      if (!this.all<{name:string}>("PRAGMA table_info(machines)").some(column=>column.name==="maintenance_json")) this.sqlite.exec("ALTER TABLE machines ADD COLUMN maintenance_json TEXT");
      this.sqlite.exec("PRAGMA user_version=49");
    });
    if (version < 50) this.transaction(() => {
      this.sqlite.exec("DROP INDEX IF EXISTS panel_voice_one_job");
      this.sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS panel_voice_one_session_job ON panel_voice_jobs(session_id) WHERE state IN ('submitted','running','unknown')");
      this.sqlite.exec("CREATE INDEX IF NOT EXISTS panel_voice_call_jobs ON panel_voice_jobs(voice_id,created_at)");
      this.sqlite.exec("PRAGMA user_version=50");
    });
    if (version < 51) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS panel_voice_todos (
        todo_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        user_id TEXT NOT NULL REFERENCES users(user_id), source_voice_id TEXT REFERENCES panel_voice_calls(voice_id),
        mutation_key TEXT NOT NULL, create_hash TEXT NOT NULL, intent TEXT NOT NULL,
        session_id TEXT REFERENCES logical_sessions(logical_session_id),
        state TEXT NOT NULL CHECK(state IN ('pending','dispatched','cancelled')), revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(workspace_id,user_id,mutation_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS panel_voice_task_records (
        job_id TEXT PRIMARY KEY REFERENCES panel_voice_jobs(job_id), todo_id TEXT NOT NULL UNIQUE REFERENCES panel_voice_todos(todo_id),
        machine_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL,
        original_intent TEXT NOT NULL, dispatch_prompt TEXT NOT NULL, native_turn_id TEXT, state TEXT NOT NULL,
        result_json TEXT NOT NULL DEFAULT '{}', result_payload_ref TEXT, result_expires_at TEXT,
        content_epoch INTEGER NOT NULL, acknowledged_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS panel_voice_todos_owner ON panel_voice_todos(workspace_id,user_id,created_at,todo_id);
      CREATE INDEX IF NOT EXISTS panel_voice_records_session ON panel_voice_task_records(session_id);
      INSERT OR IGNORE INTO panel_voice_todos(todo_id,workspace_id,user_id,source_voice_id,mutation_key,create_hash,intent,session_id,state,created_at,updated_at)
        SELECT 'vtodo_'||j.job_id,j.workspace_id,j.user_id,j.voice_id,'legacy:'||j.job_id,'legacy',
        COALESCE(CASE WHEN c.deleted_at IS NULL AND c.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN json_extract(c.body_json,'$.prompt') END,''),j.session_id,'dispatched',j.created_at,j.created_at
        FROM panel_voice_jobs j LEFT JOIN command_contents c ON c.command_id=j.command_id;
      INSERT OR IGNORE INTO panel_voice_task_records(job_id,todo_id,machine_id,project_id,session_id,original_intent,dispatch_prompt,native_turn_id,state,content_epoch,created_at,updated_at)
        SELECT j.job_id,t.todo_id,s.machine_id,s.project_id,j.session_id,t.intent,t.intent,j.native_turn_id,j.state,cmd.content_epoch,j.created_at,j.created_at
        FROM panel_voice_jobs j JOIN commands cmd ON cmd.command_id=j.command_id JOIN panel_voice_todos t ON t.todo_id='vtodo_'||j.job_id JOIN logical_sessions s ON s.logical_session_id=j.session_id;
      PRAGMA user_version=51`);
    });
    if (version < 52) this.transaction(() => { this.sqlite.exec(voiceDeploymentSchema); this.sqlite.exec("PRAGMA user_version=52"); });
    if (version < 53) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS panel_voice_todo_resolutions (
        todo_id TEXT PRIMARY KEY REFERENCES panel_voice_todos(todo_id),
        job_id TEXT NOT NULL REFERENCES panel_voice_jobs(job_id),
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
        native_turn_id TEXT NOT NULL, completion_event_id TEXT NOT NULL, final_event_id TEXT NOT NULL,
        final_payload_ref TEXT NOT NULL, content_epoch INTEGER NOT NULL, result_hash TEXT NOT NULL,
        actor_user_id TEXT NOT NULL REFERENCES users(user_id), created_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=53`); });

    if (version < 54) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS voice_preference_versions (
       workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id), user_id TEXT NOT NULL REFERENCES users(user_id),
       revision INTEGER NOT NULL, reset_revision INTEGER NOT NULL, PRIMARY KEY(workspace_id,user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS voice_long_term_preferences (
       id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id), user_id TEXT NOT NULL REFERENCES users(user_id),
       body TEXT NOT NULL, conditions TEXT NOT NULL, enabled INTEGER NOT NULL, expires_at TEXT, mutation_key TEXT NOT NULL,
       revision INTEGER NOT NULL, fingerprint TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT, updated_at TEXT NOT NULL,
       UNIQUE(workspace_id,user_id,mutation_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS voice_preference_save_keys (
       workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, mutation_key TEXT NOT NULL,
       preference_id TEXT NOT NULL REFERENCES voice_long_term_preferences(id), fingerprint TEXT NOT NULL,
       PRIMARY KEY(workspace_id,user_id,mutation_key)
      ) STRICT;
      PRAGMA user_version=54`); });

    if (version < 55) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS collaboration_plans (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        user_id TEXT NOT NULL REFERENCES users(user_id), client_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id),
        mutation_key TEXT NOT NULL, fingerprint TEXT NOT NULL, title TEXT NOT NULL,
        state TEXT NOT NULL, tasks_json TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(workspace_id,user_id,mutation_key)
      ) STRICT;
      PRAGMA user_version=55`); });

    if (version < 56) this.transaction(() => { this.sqlite.exec(`
      DROP INDEX IF EXISTS panel_voice_one_session_job;
      CREATE INDEX IF NOT EXISTS panel_voice_session_jobs ON panel_voice_jobs(session_id,state);
      PRAGMA user_version=56`); });

    if (version < 57) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS panel_voice_tails (
        voice_id TEXT PRIMARY KEY REFERENCES panel_voice_calls(voice_id),
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),user_id TEXT NOT NULL REFERENCES users(user_id),
        text TEXT NOT NULL,final INTEGER NOT NULL,sequence INTEGER NOT NULL,segment INTEGER NOT NULL,revision INTEGER NOT NULL,
        state TEXT NOT NULL,review INTEGER NOT NULL,receipt_json TEXT,updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS panel_voice_tail_drafts (
        id TEXT PRIMARY KEY,voice_id TEXT NOT NULL REFERENCES panel_voice_calls(voice_id),
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),user_id TEXT NOT NULL REFERENCES users(user_id),
        text TEXT NOT NULL,final INTEGER NOT NULL,sequence INTEGER NOT NULL,revision INTEGER NOT NULL,
        state TEXT NOT NULL,receipt_json TEXT,updated_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=57`); });

    if (version < 58) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS live_chat_messages (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id), user_id TEXT NOT NULL REFERENCES users(user_id),
        room_id TEXT NOT NULL,message_id TEXT NOT NULL,viewer_id TEXT NOT NULL,nickname TEXT NOT NULL,content TEXT NOT NULL,
        observed_at INTEGER NOT NULL,source TEXT NOT NULL,stored_at INTEGER NOT NULL,content_truncated INTEGER NOT NULL,
        UNIQUE(workspace_id,user_id,room_id,message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS live_chat_owner_time ON live_chat_messages(workspace_id,user_id,observed_at);
      PRAGMA user_version=58`); });
    if (version < 59) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS takeover_policies (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id),
        idle_days INTEGER NOT NULL CHECK(idle_days BETWEEN 1 AND 30),
        revision INTEGER NOT NULL CHECK(revision >= 1), updated_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=59`); });
    if (version < 60) this.transaction(() => { this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS voice_transcript_settings (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id), user_id TEXT NOT NULL REFERENCES users(user_id),
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS voice_transcripts (
        voice_id TEXT NOT NULL REFERENCES panel_voice_calls(voice_id), utterance_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        text TEXT NOT NULL, final INTEGER NOT NULL, sequence INTEGER NOT NULL, last_sequence INTEGER NOT NULL,
        observed_at TEXT NOT NULL, updated_at TEXT NOT NULL, source TEXT NOT NULL,
        PRIMARY KEY(voice_id,utterance_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS voice_transcripts_owner_time ON voice_transcripts(workspace_id,user_id,observed_at);
      CREATE TABLE IF NOT EXISTS voice_transcript_requests (
        voice_id TEXT PRIMARY KEY REFERENCES panel_voice_calls(voice_id), sequence INTEGER NOT NULL,
        allowed INTEGER NOT NULL, expires_at TEXT NOT NULL, read_only INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      INSERT OR IGNORE INTO voice_transcripts
        SELECT voice_id,'legacy:' || segment,workspace_id,user_id,'user',text,final,segment,sequence,updated_at,updated_at,'legacy_partial'
        FROM panel_voice_tails WHERE text<>'';
      INSERT OR IGNORE INTO voice_transcripts
        SELECT voice_id,'legacy:' || substr(id,length(voice_id)+2),workspace_id,user_id,'user',text,final,sequence,sequence,updated_at,updated_at,'legacy_partial'
        FROM panel_voice_tail_drafts WHERE text<>'';
      DROP TABLE panel_voice_tail_drafts;
      DROP TABLE panel_voice_tails;
      PRAGMA user_version=60`); });
    if (version < 61) {
      // Rebuild only this table, preserving referencing IDs and all indexes.
      // foreign_keys must be toggled outside the transaction (SQLite requirement).
      this.sqlite.exec("PRAGMA foreign_keys=OFF");
      try { this.transaction(() => {
        const original = this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'")!.sql;
        if (original.includes("'grok'")) { this.sqlite.exec("PRAGMA user_version=61"); return; }
        const revised = original.replace(/CREATE TABLE ["`]?projects["`]?/i, 'CREATE TABLE projects_provider_v61').replace("CHECK(provider IN ('codex','claude'))", "CHECK(provider IN ('codex','claude','qwen','kimi','cursor','codebuddy','grok'))");
        if (revised === original || !revised.includes("'grok'")) throw new Error('Unexpected projects schema');
        const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='projects' AND type IN ('index','trigger') AND sql IS NOT NULL");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO projects_provider_v61 SELECT * FROM projects; DROP TABLE projects; ALTER TABLE projects_provider_v61 RENAME TO projects");
        for (const index of indexes) this.sqlite.exec(index.sql);
        if (this.all("PRAGMA foreign_key_check").length) throw new Error('Provider migration foreign-key violation');
        this.sqlite.exec("PRAGMA user_version=61");
      }); } finally { this.sqlite.exec("PRAGMA foreign_keys=ON"); }
    }

    if (version < 62) this.transaction(() => {
      const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if (!schema.includes("'provider.runtime'")) {
        const indexes=this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='machine_operations' AND type IN ('index','trigger') AND sql IS NOT NULL");
        const revised=schema.replace("'versions.clean'", "'versions.clean','provider.runtime'");
        if(revised===schema)throw new Error('Unexpected machine operation schema');
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_v61");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_v61; DROP TABLE machine_operations_v61");
        for(const index of indexes)this.sqlite.exec(index.sql);
      }
      if(this.all("PRAGMA foreign_key_check").length)throw new Error('Provider runtime migration foreign-key violation');
      this.sqlite.exec("PRAGMA user_version=62");
    });
    if (version < 63) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS grok_preferences (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        settings_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,logical_session_id)
      ) STRICT; PRAGMA user_version=63`);
    });
    if (version < 64) this.transaction(() => {
      this.sqlite.exec(`CREATE INDEX IF NOT EXISTS durable_events_turn_idx
        ON durable_events(logical_session_id,native_turn_id,session_seq);
        PRAGMA user_version=64`);
    });
    if(version<65)this.transaction(()=>{
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS cursor_preferences (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        settings_json TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,logical_session_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cursor_native_options (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
        options_json TEXT NOT NULL,observed_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,logical_session_id)
      ) STRICT;
      PRAGMA user_version=65`);
    });
    if (version < 66) {
      // Expand the command vocabulary without rewriting referencing foreign keys.
      this.sqlite.exec("PRAGMA foreign_keys=OFF");
      try { this.transaction(() => {
        const original = this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='commands'")!.sql;
        if (!original.includes("'grok.manage'")) {
          const revised = original.replace(/CREATE TABLE ["`]?commands["`]?/i, 'CREATE TABLE commands_v66').replace("'codex.manage'", "'codex.manage','grok.manage'");
          if (!revised.includes("'grok.manage'")) throw new Error('Unexpected commands schema');
          const indexes = this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='commands' AND type IN ('index','trigger') AND sql IS NOT NULL");
          this.sqlite.exec(revised);
          this.sqlite.exec("INSERT INTO commands_v66 SELECT * FROM commands; DROP TABLE commands; ALTER TABLE commands_v66 RENAME TO commands");
          for (const index of indexes) this.sqlite.exec(index.sql);
        }
        if (this.all("PRAGMA foreign_key_check").length) throw new Error('Grok command migration foreign-key violation');
        this.sqlite.exec("PRAGMA user_version=66");
      }); } finally { this.sqlite.exec("PRAGMA foreign_keys=ON"); }
    }
    if (version < 67) this.transaction(() => {
      // Existing SSH accounts on managed Linux hosts, distributed to the workspace's other Linux hosts.
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS host_ssh_accounts (
        account_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
        machine_id TEXT NOT NULL REFERENCES machines(machine_id),
        name TEXT NOT NULL, algorithm TEXT NOT NULL CHECK(algorithm IN ('ed25519','rsa','ecdsa')),
        username TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 22,
        public_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        encrypted_private_key TEXT NOT NULL, encrypted_passphrase TEXT NOT NULL DEFAULT '',
        host_keys_json TEXT NOT NULL DEFAULT '[]', verification_json TEXT NOT NULL DEFAULT '{}',
        description TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(workspace_id,name)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS host_ssh_accounts_machine ON host_ssh_accounts(machine_id);
      CREATE TABLE IF NOT EXISTS host_ssh_access (
        account_id TEXT NOT NULL REFERENCES host_ssh_accounts(account_id) ON DELETE CASCADE,
        source_machine_id TEXT NOT NULL REFERENCES machines(machine_id),
        PRIMARY KEY(account_id,source_machine_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS host_ssh_sync (
        machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id),
        revision TEXT NOT NULL, results_json TEXT NOT NULL DEFAULT '{}', synced_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version=67`);
    });
    if (version < 68) this.transaction(() => {
      // Git worktree lanes: hosts report repo_root/branch for lane projects, plus the base and retirement below.
      const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if (!schema.includes("'worktree.create'")) {
        const indexes=this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='machine_operations' AND type IN ('index','trigger') AND sql IS NOT NULL");
        const revised=schema.replace("'provider.runtime'", "'provider.runtime','worktree.create','worktree.merge','worktree.remove'");
        if(revised===schema)throw new Error('Unexpected machine operation schema');
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_v67");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_v67; DROP TABLE machine_operations_v67");
        for(const index of indexes)this.sqlite.exec(index.sql);
      }
      const columns=new Set(this.all<{name:string}>("PRAGMA table_info(projects)").map(row=>row.name));
      if (!columns.has("worktree_base")) this.sqlite.exec("ALTER TABLE projects ADD COLUMN worktree_base TEXT");
      if (!columns.has("worktree_removed")) this.sqlite.exec("ALTER TABLE projects ADD COLUMN worktree_removed INTEGER NOT NULL DEFAULT 0 CHECK (worktree_removed IN (0,1))");
      if(this.all("PRAGMA foreign_key_check").length)throw new Error('Worktree migration foreign-key violation');
      this.sqlite.exec("PRAGMA user_version=68");
    });
    if (version < 69) this.transaction(() => {
      // Host interconnect routes: how a source host reaches an SSH target (direct, or hopping through another host), plus the
      // latest per-source test outcome so the matrix survives restarts. 'auto' and 'relay' are reserved for the panel relay.
      const columns = new Set(this.all<{ name: string }>("PRAGMA table_info(host_ssh_accounts)").map(row => row.name));
      if (!columns.has("route")) this.sqlite.exec("ALTER TABLE host_ssh_accounts ADD COLUMN route TEXT NOT NULL DEFAULT 'direct' CHECK (route IN ('direct','auto','relay','proxyjump'))");
      if (!columns.has("proxy_jump_machine_id")) this.sqlite.exec("ALTER TABLE host_ssh_accounts ADD COLUMN proxy_jump_machine_id TEXT REFERENCES machines(machine_id)");
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS host_ssh_link_tests (
        account_id TEXT NOT NULL REFERENCES host_ssh_accounts(account_id) ON DELETE CASCADE,
        source_machine_id TEXT NOT NULL REFERENCES machines(machine_id) ON DELETE CASCADE,
        ok INTEGER NOT NULL CHECK (ok IN (0,1)),
        path TEXT NOT NULL DEFAULT 'direct' CHECK (path IN ('direct','proxyjump','relay')),
        duration_ms INTEGER, error TEXT NOT NULL DEFAULT '', tested_at TEXT NOT NULL,
        PRIMARY KEY(account_id,source_machine_id)
      ) STRICT`);
      if (this.all("PRAGMA foreign_key_check").length) throw new Error('Host interconnect migration foreign-key violation');
      this.sqlite.exec("PRAGMA user_version=69");
    });
    if (version < 70) this.transaction(() => {
      // Panel relay for SSH between hosts that cannot reach each other. The switch is per workspace and off by default.
      // Streams are recorded so the publisher can see them and wait, exactly as it does for voice calls; there is no foreign
      // key on purpose, because a stream's history must outlive the account or host it served.
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS host_ssh_settings (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
        relay_enabled INTEGER NOT NULL DEFAULT 0 CHECK (relay_enabled IN (0,1)),
        revision INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ssh_relay_streams (
        stream_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        source_machine_id TEXT NOT NULL,
        target_machine_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('opening','open','suspended','closed')),
        started_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        closed_at TEXT,
        close_reason TEXT,
        bytes_up INTEGER NOT NULL DEFAULT 0,
        bytes_down INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ssh_relay_streams_live ON ssh_relay_streams(closed_at) WHERE closed_at IS NULL;
      CREATE INDEX IF NOT EXISTS ssh_relay_streams_workspace ON ssh_relay_streams(workspace_id,started_at);
      PRAGMA user_version=70`);
    });
    if (version < 71) this.transaction(() => {
      // Session summaries need only the most recent terminal turn. Do not scan
      // every streamed event when opening or refreshing a long conversation.
      this.sqlite.exec(`CREATE INDEX IF NOT EXISTS durable_events_terminal_time_idx
        ON durable_events(logical_session_id,occurred_at DESC)
        WHERE type IN ('turn.completed','turn.failed','turn.interrupted');
        PRAGMA user_version=71`);
    });
    if (version < 72) this.transaction(() => {
      this.sqlite.exec(`CREATE TABLE IF NOT EXISTS pending_commit_dismissals (
        workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        machine_id TEXT NOT NULL REFERENCES machines(machine_id) ON DELETE CASCADE,
        root TEXT NOT NULL,
        token TEXT NOT NULL,
        PRIMARY KEY(workspace_id,user_id,machine_id,root)
      ) STRICT; PRAGMA user_version=72`);
    });
    if (version < 73) this.transaction(() => {
      // The 10s retention sweep filters live blobs by expires_at; without this it
      // scans every blob (and blocks the event loop) on each tick.
      this.sqlite.exec(`CREATE INDEX IF NOT EXISTS content_blobs_live_expiry_idx
        ON content_blobs(expires_at) WHERE deleted_at IS NULL;
        PRAGMA user_version=73`);
    });
    // Public schema versions advance directly from 73 to 75.
    if (version < 75) this.transaction(() => { this.sqlite.exec(PANEL_ARCHIVE_SCHEMA); this.sqlite.exec("PRAGMA user_version=75"); });
    if (version < 76) this.transaction(() => {
      this.sqlite.exec("DELETE FROM cursor_preferences; DELETE FROM cursor_native_options; PRAGMA user_version=76");
    });
    // Add the read-only preview operation without changing the frozen PG baseline.
    this.transaction(() => {
      const schema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='machine_operations'")!.sql;
      if(!schema.includes("'directory.changes'")) {
        const indexes=this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='machine_operations' AND type IN ('index','trigger') AND sql IS NOT NULL");
        const revised=schema.replace("'worktree.remove'", "'worktree.remove','directory.changes'");
        if(revised===schema)throw new Error('Unexpected machine operation schema');
        this.sqlite.exec("ALTER TABLE machine_operations RENAME TO machine_operations_before_directory_changes");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO machine_operations SELECT * FROM machine_operations_before_directory_changes; DROP TABLE machine_operations_before_directory_changes");
        for(const index of indexes)this.sqlite.exec(index.sql);
      }
      this.sqlite.exec(DIRECTORY_REMINDER_SCHEMA);
      const seedConclusions = !this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conclusion_backfill'");
      this.sqlite.exec(CONCLUSION_SCHEMA);
      if (seedConclusions) this.sqlite.exec(SEED_CONCLUSION_BACKFILL);
      this.sqlite.exec(CLOUD_IMAGE_QUOTA_SCHEMA);
      this.sqlite.exec(FILE_TRANSFER_SCHEMA);
      this.sqlite.exec(PROJECT_IMAGE_POLICY_SCHEMA);
      if (!this.all<{name:string}>("PRAGMA table_info(logical_sessions)").some(column => column.name === "favorite_kind")) {
        this.sqlite.exec("ALTER TABLE logical_sessions ADD COLUMN favorite_kind TEXT CHECK(favorite_kind IN ('main','worktree'))");
      }
    });
    // Preserve project IDs and foreign keys while expanding the provider constraint.
    const projectsSchema=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'")!.sql;
    if(!projectsSchema.includes("'antigravity'")) {
      this.sqlite.exec("PRAGMA foreign_keys=OFF");
      try {this.transaction(()=>{
        const revised=projectsSchema.replace(/CREATE TABLE ["`]?projects["`]?/i,'CREATE TABLE projects_antigravity').replace("'grok'","'grok','antigravity'");
        if(!revised.includes("'antigravity'"))throw new Error('Unexpected projects provider constraint');
        const indexes=this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='projects' AND type IN ('index','trigger') AND sql IS NOT NULL");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO projects_antigravity SELECT * FROM projects; DROP TABLE projects; ALTER TABLE projects_antigravity RENAME TO projects");
        for(const index of indexes)this.sqlite.exec(index.sql);
        if(this.all("PRAGMA foreign_key_check").length)throw new Error('Antigravity migration foreign-key violation');
      });}finally{this.sqlite.exec("PRAGMA foreign_keys=ON");}
    }
    const devinProjects=this.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'")!.sql;
    if(!devinProjects.includes("'devin'")) {
      this.sqlite.exec("PRAGMA foreign_keys=OFF");
      try {this.transaction(()=>{
        const revised=devinProjects.replace(/CREATE TABLE ["`]?projects["`]?/i,'CREATE TABLE projects_devin').replace("'antigravity'","'antigravity','devin'");
        if(!revised.includes("'devin'"))throw new Error('Unexpected projects provider constraint');
        const indexes=this.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='projects' AND type IN ('index','trigger') AND sql IS NOT NULL");
        this.sqlite.exec(revised);
        this.sqlite.exec("INSERT INTO projects_devin SELECT * FROM projects; DROP TABLE projects; ALTER TABLE projects_devin RENAME TO projects");
        for(const index of indexes)this.sqlite.exec(index.sql);
        if(this.all("PRAGMA foreign_key_check").length)throw new Error('Devin migration foreign-key violation');
      });}finally{this.sqlite.exec("PRAGMA foreign_keys=ON");}
    }
    this.sqlite.exec(ACCOUNT_DELETION_SCHEMA);
    this.sqlite.exec(DEVIN_SCHEMA);
    this.sqlite.exec(ANTIGRAVITY_SCHEMA);
    for (const sql of MAINTENANCE_INDEXES) this.sqlite.exec(sql);
    // Additive metadata index: no message bodies are read to sort quick access.
    this.sqlite.exec(`CREATE INDEX IF NOT EXISTS durable_events_message_time_idx
      ON durable_events(logical_session_id,occurred_at DESC)
      WHERE type IN ('item.started','item.completed')`);
  }

  transaction<T>(operation: () => T): T {
    this.readScope?.cache.clear();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Database transaction callbacks must be synchronous");
      this.sqlite.exec("COMMIT");
      this.readScope?.cache.clear();
      return result;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      this.readScope?.cache.clear();
      throw error;
    }
  }

  get<T extends object>(sql: string, ...values: SQLInputValue[]): T | undefined {
    if (!this.readScope) return this.sqlite.prepare(sql).get(...values) as T | undefined;
    return this.read(sql, values)[0] as T | undefined;
  }

  all<T extends object>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.read(sql, values) as T[];
  }

  /** A synchronous summary page has no interleaving application writers. Prefetch
   * the same SELECT for its known session IDs in one round trip, using the full
   * SQL/parameter tuple as the key. Writes invalidate every prefetched result.
   * This keeps capability/lease decisions in their existing service methods.
   */
  withReadBatch<T>(ids: string[], operation: () => T, groups: string[][] = [], keyColumn: "logical_session_id" | "command_id" | "event_id" = "logical_session_id"): T {
    if (!this.sqlite.readBatch || !ids.length) return operation();
    const previous = this.readScope;
    this.readScope = { ids: [...new Set(ids)], groups, keyColumn, cache: new Map() };
    try {
      const result = operation();
      if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Read batch callbacks must be synchronous");
      return result;
    } finally { previous?.cache.clear(); this.readScope = previous; }
  }

  private read(sql: string, values: SQLInputValue[]): unknown[] {
    const scope = this.readScope;
    if (!scope || !/^SELECT\b/i.test(sql.trim())) {
      if (scope) scope.cache.clear();
      return this.sqlite.prepare(sql).all(...values);
    }
    const keyFor = (parameters: SQLInputValue[]) => JSON.stringify([sql, parameters], (_, value) => typeof value === "bigint" ? { bigint: String(value) } : value);
    const key = keyFor(values);
    let rows = scope.cache.get(key);
    if (!rows) {
      const id = values.find(value => typeof value === "string" && scope.ids.includes(value));
      // Directory-specific predicates vary independently of the selected session.
      // Do not prefetch their cross product with every ID on the page.
      const directory = /\bproject_id\s+IN\s*\(\s*\?/i.test(sql);
      const directKey = new RegExp(`\\b${scope.keyColumn}\\s*=\\s*\\?`, "i").test(sql);
      const candidates = directory ? scope.groups.find(group => group.includes(id as string)) ?? [] : scope.ids;
      if (id && (directKey || directory) && candidates.length > 1 && scope.cache.size < 4096) {
        const start = candidates.indexOf(id as string);
        const sets = candidates.slice(start, start + 32).map(next => values.map(value => value === id ? next : value));
        const groups = this.sqlite.readBatch!(sql, sets);
        sets.forEach((set, index) => scope.cache.set(keyFor(set), groups[index]!));
        rows = scope.cache.get(key)!;
      } else {
        rows = this.sqlite.prepare(sql).all(...values);
        if (scope.cache.size < 4096) scope.cache.set(key, rows);
      }
    }
    // Several existing callers sort or edit rows. Never let that mutate the cache.
    return structuredClone(rows);
  }

  run(sql: string, ...values: SQLInputValue[]): ReturnType<ReturnType<DatabaseSync["prepare"]>["run"]> {
    this.readScope?.cache.clear();
    return this.sqlite.prepare(sql).run(...values);
  }

  bootstrap(config: ControlPlaneConfig): { workspaceId: string; userId: string } {
    return this.transaction(() => {
      const existing = this.get<{ user_id: string; workspace_id: string; email: string }>(
        "SELECT user_id, workspace_id, email FROM users WHERE email=? COLLATE NOCASE",
        config.adminEmail,
      );
      if (existing) {
        return { workspaceId: existing.workspace_id, userId: existing.user_id };
      }

      if (this.get("SELECT user_id FROM users LIMIT 1")) {
        throw new Error("ADMIN_EMAIL does not match the existing administrator; retain the original email when upgrading");
      }

      const workspaceId = newId("ws");
      const userId = newId("usr");
      const createdAt = nowIso();
      this.run(
        "INSERT INTO workspaces(workspace_id,name,created_at) VALUES(?,?,?)",
        workspaceId,
        "AgentFleet",
        createdAt,
      );
      this.run(
        "INSERT INTO users(user_id,workspace_id,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)",
        userId,
        workspaceId,
        config.adminEmail,
        config.authMode === "email" ? "!" : hashPassword(config.adminPassword),
        "admin",
        createdAt,
      );
      return { workspaceId, userId };
    });
  }

  audit(input: {
    workspaceId: string;
    action: string;
    outcome?: string;
    actorUserId?: string | null;
    actorClientSessionId?: string | null;
    machineId?: string | null;
    projectId?: string | null;
    logicalSessionId?: string | null;
    controlLeaseId?: string | null;
    ipHash?: string | null;
    userAgentHash?: string | null;
    metadata?: Record<string, unknown>;
  }): string {
    const auditId = newId("audit");
    this.run(
      `INSERT INTO audit_entries(
        audit_id,workspace_id,actor_user_id,actor_client_session_id,machine_id,project_id,
        logical_session_id,control_lease_id,action,outcome,ip_hash,user_agent_hash,metadata_json,created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      auditId,
      input.workspaceId,
      input.actorUserId ?? null,
      input.actorClientSessionId ?? null,
      input.machineId ?? null,
      input.projectId ?? null,
      input.logicalSessionId ?? null,
      input.controlLeaseId ?? null,
      input.action,
      input.outcome ?? "success",
      input.ipHash ?? null,
      input.userAgentHash ?? null,
      JSON.stringify(input.metadata ?? {}),
      nowIso(),
    );
    return auditId;
  }

  expireTransientState(now = nowIso()): void {
    const chatCutoff = Date.parse(now) - 86_400_000;
    // A negative probe skips the writer lock. Recheck all predicates on writes.
    if (!this.get(`SELECT 1 AS due WHERE
      EXISTS (SELECT 1 FROM live_chat_messages WHERE observed_at<=?) OR
      EXISTS (SELECT 1 FROM approvals WHERE state='pending' AND json_type(context_json,'$.expiresAt')='text' AND json_extract(context_json,'$.expiresAt')<=?) OR
      EXISTS (SELECT 1 FROM pairing_transactions WHERE status IN ('pending','confirmed') AND expires_at<=?) OR
      EXISTS (SELECT 1 FROM enrollment_transactions WHERE status IN ('created','claimed','confirmed') AND expires_at<=?) OR
      EXISTS (SELECT 1 FROM control_leases WHERE state='active' AND expires_at<=?) OR
      EXISTS (SELECT 1 FROM agent_challenges WHERE expires_at<=? OR consumed_at IS NOT NULL) OR
      EXISTS (SELECT 1 FROM agent_tickets WHERE expires_at<=? OR consumed_at IS NOT NULL)`,
      chatCutoff, now, now, now, now, now, now)) return;
    this.run("DELETE FROM live_chat_messages WHERE observed_at<=?", chatCutoff);
    this.transaction(() => {
      this.run(`UPDATE approvals SET state='rejected',version=version+1,decided_at=?
        WHERE state='pending' AND json_type(context_json,'$.expiresAt')='text' AND json_extract(context_json,'$.expiresAt')<=?`, now, now);
      this.run(
        "UPDATE pairing_transactions SET status='expired' WHERE status IN ('pending','confirmed') AND expires_at <= ?",
        now,
      );
      this.run(
        "UPDATE enrollment_transactions SET status='expired' WHERE status IN ('created','claimed','confirmed') AND expires_at <= ?",
        now,
      );
      const expiredLeases = this.all<{
        control_lease_id: string;
        logical_session_id: string;
        workspace_id: string;
        holder_client_session_id: string;
      }>(
        `SELECT l.control_lease_id,l.logical_session_id,s.workspace_id,l.holder_client_session_id
         FROM control_leases l JOIN logical_sessions s ON s.logical_session_id=l.logical_session_id
         WHERE l.state='active' AND l.expires_at<=?`,
        now,
      );
      for (const lease of expiredLeases) {
        this.run(
          `UPDATE control_leases SET state='expired',version=version+1,ended_at=?
           WHERE control_lease_id=? AND state='active'`,
          now,
          lease.control_lease_id,
        );
        this.run(
          `UPDATE logical_sessions SET control_lease_version=control_lease_version+1,updated_at=?
           WHERE logical_session_id=?`,
          now,
          lease.logical_session_id,
        );
        this.audit({
          workspaceId: lease.workspace_id,
          logicalSessionId: lease.logical_session_id,
          controlLeaseId: lease.control_lease_id,
          action: "control_lease.expire",
          metadata: { previousHolderClientSessionId: lease.holder_client_session_id },
        });
      }
      this.run("DELETE FROM agent_challenges WHERE expires_at <= ? OR consumed_at IS NOT NULL", now);
      this.run("DELETE FROM agent_tickets WHERE expires_at <= ? OR consumed_at IS NOT NULL", now);
    });
  }

  close(): void {
    this.readScope?.cache.clear();
    this.sqlite.close();
  }
}
