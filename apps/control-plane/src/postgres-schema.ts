import { MAINTENANCE_INDEXES } from "./maintenance-indexes.js";
import { POSTGRES_PURGE_SCHEMA } from "./workspace-purge.js";
import { ACCOUNT_DELETION_SCHEMA } from "./account-deletions.js";
import { DEVIN_SCHEMA } from './devin-schema.js';
import { ANTIGRAVITY_SCHEMA } from './antigravity-schema.js';
import { FILE_TRANSFER_SCHEMA } from "./file-transfer-schema.js";
import { PROJECT_IMAGE_POLICY_SCHEMA } from "./project-image-policy.js";
import { CLOUD_IMAGE_QUOTA_SCHEMA } from "./cloud-image-quota-schema.js";
import { CONCLUSION_SCHEMA, SEED_CONCLUSION_BACKFILL } from "./session-conclusions.js";
import { DIRECTORY_REMINDER_SCHEMA } from "./directory-reminder-schema.js";
import { PANEL_ARCHIVE_SCHEMA } from "./panel-archive-schema.js";
import type { Client } from "pg";
import { createHash, randomUUID } from "node:crypto";
import baseline from "./postgres-baseline.json" with { type: "json" };

export { baseline };
export const WRITE_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':agentfleet-write', 0))";

const FUNCTIONS = `
CREATE FUNCTION instr(value text, needle text) RETURNS integer LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT strpos(value,needle) $$;
CREATE FUNCTION af_ascii_fold(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT translate(value,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz') $$;
CREATE FUNCTION af_now() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;
CREATE FUNCTION af_json_path(path text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  IF path = '$' THEN RETURN ARRAY[]::text[]; END IF;
  IF path !~ '^\\$(\\.[A-Za-z_0-9]+|\\[[0-9]+\\])*$' THEN RAISE EXCEPTION 'Unsupported JSON path'; END IF;
  RETURN string_to_array(ltrim(replace(replace(substring(path from 2),'[','.'),']',''),'.'),'.');
END $$;
CREATE FUNCTION af_json_text(value text, path text) RETURNS text LANGUAGE sql IMMUTABLE STRICT
  AS $$ SELECT value::jsonb #>> af_json_path(path) $$;
CREATE FUNCTION af_json_number(value text, path text) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE value::jsonb #>> af_json_path(path) WHEN 'true' THEN 1 WHEN 'false' THEN 0
    ELSE (value::jsonb #>> af_json_path(path))::bigint END $$;
CREATE FUNCTION af_json_type(value text, path text DEFAULT '$') RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE jsonb_typeof(value::jsonb #> af_json_path(path))
    WHEN 'string' THEN 'text' WHEN 'boolean' THEN value::jsonb #>> af_json_path(path)
    WHEN 'number' THEN CASE WHEN (value::jsonb #>> af_json_path(path)) ~ '^-?[0-9]+$' THEN 'integer' ELSE 'real' END
    ELSE jsonb_typeof(value::jsonb #> af_json_path(path)) END $$;
CREATE FUNCTION af_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% are immutable', replace(TG_TABLE_NAME,'_',' '); END $$;
CREATE FUNCTION af_voice_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(current_schema() || ':agentfleet-write', 0));
  IF EXISTS(SELECT 1 FROM voice_deployment_guard WHERE singleton=1) THEN RAISE EXCEPTION 'VOICE_DEPLOYMENT_WAIT'; END IF;
  RETURN NEW;
END $$;
`;

/** Additive, idempotent performance indexes. They are outside the baseline checksum so existing databases can gain them without a schema-version change. */
const ADDITIVE_INDEXES = [
  ...MAINTENANCE_INDEXES,
  "CREATE INDEX IF NOT EXISTS durable_events_message_time_idx ON durable_events(logical_session_id,occurred_at DESC) WHERE type IN ('item.started','item.completed')",
  "CREATE INDEX IF NOT EXISTS content_blobs_live_expiry_idx ON content_blobs(expires_at) WHERE deleted_at IS NULL",
];

export async function migratePostgres(client: Client, ownTransaction = true): Promise<void> {
  const checksum = createHash("sha256").update(FUNCTIONS + JSON.stringify(baseline)).digest("hex");
  if (ownTransaction) await client.query("BEGIN");
  try {
    await client.query(WRITE_LOCK);
    const exists = await client.query("SELECT to_regclass('agentfleet_schema') AS name");
    if (exists.rows[0].name) {
      const rows = await client.query("SELECT version,sqlite_version,checksum FROM agentfleet_schema WHERE singleton=1");
      if (rows.rows.length !== 1 || Number(rows.rows[0].version) !== baseline.version || Number(rows.rows[0].sqlite_version) !== baseline.sqliteVersion || rows.rows[0].checksum !== checksum) {
        throw new Error("Unsupported PostgreSQL schema version; use the matching application release");
      }
    } else {
      const tables = await client.query("SELECT 1 FROM pg_tables WHERE schemaname=current_schema() LIMIT 1");
      if (tables.rowCount) throw new Error("PostgreSQL schema must be empty before initialization");
      await client.query(FUNCTIONS);
      for (const sql of baseline.statements) await client.query(sql);
      for (const table of ["commands", "dispatch_attempts", "content_tombstones"]) {
        for (const action of ["UPDATE", "DELETE"]) await client.query(`CREATE TRIGGER ${table}_immutable_${action.toLowerCase()} BEFORE ${action} ON ${table} FOR EACH ROW EXECUTE FUNCTION af_immutable()`);
      }
      for (const table of ["panel_voice_calls", "voice_sessions"]) await client.query(`CREATE TRIGGER ${table}_deployment_guard BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION af_voice_admission()`);
      await client.query("CREATE TABLE agentfleet_schema(singleton integer PRIMARY KEY CHECK(singleton=1),version integer NOT NULL,sqlite_version integer NOT NULL,checksum text NOT NULL)");
      await client.query("INSERT INTO agentfleet_schema VALUES(1,$1,$2,$3)", [baseline.version, baseline.sqliteVersion, checksum]);
      await client.query("CREATE TABLE agentfleet_database_identity(singleton integer PRIMARY KEY CHECK(singleton=1),identity text NOT NULL UNIQUE)");
      await client.query("INSERT INTO agentfleet_database_identity VALUES(1,$1)", [randomUUID()]);
    }
    const providers=await client.query<{conname:string;definition:string}>(`
      SELECT c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='provider'
      WHERE c.conrelid='projects'::regclass AND c.contype='c' AND a.attnum=ANY(c.conkey)`);
    if(!providers.rows.length)throw new Error('Missing projects provider constraint');
    for(const check of providers.rows)if(!check.definition.includes("'antigravity'")) {
      const name='"'+check.conname.replaceAll('"','""')+'"';
      const original=check.definition.replace(/^CHECK\s*/,'');
      await client.query(`ALTER TABLE projects DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} CHECK (${original} OR provider='antigravity')`);
    }
    const devinChecks=await client.query<{conname:string;definition:string}>(`
      SELECT c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='provider'
      WHERE c.conrelid='projects'::regclass AND c.contype='c' AND a.attnum=ANY(c.conkey)`);
    for(const check of devinChecks.rows)if(!check.definition.includes("'devin'")) {
      const name='"'+check.conname.replaceAll('"','""')+'"';
      const original=check.definition.replace(/^CHECK\s*/,'');
      await client.query(`ALTER TABLE projects DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} CHECK (${original} OR provider='devin')`);
    }
    await client.query(DEVIN_SCHEMA);
    await client.query(ANTIGRAVITY_SCHEMA);
    for (const sql of ADDITIVE_INDEXES) await client.query(sql);
    await client.query(PANEL_ARCHIVE_SCHEMA);
    await client.query(ACCOUNT_DELETION_SCHEMA);
    await client.query(POSTGRES_PURGE_SCHEMA);
    const typeChecks=await client.query<{conname:string;definition:string}>(`
      SELECT c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='type'
      WHERE c.conrelid='machine_operations'::regclass AND c.contype='c' AND a.attnum=ANY(c.conkey)`);
    for(const check of typeChecks.rows)if(!check.definition.includes("'directory.changes'")) {
      const name='"'+check.conname.replaceAll('"','""')+'"';
      const original=check.definition.replace(/^CHECK\s*/,'');
      await client.query(`ALTER TABLE machine_operations DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} CHECK (${original} OR type='directory.changes')`);
    }
    await client.query(DIRECTORY_REMINDER_SCHEMA);
    const conclusionQueue = await client.query("SELECT to_regclass('conclusion_backfill') AS name");
    await client.query(CONCLUSION_SCHEMA);
    if (!conclusionQueue.rows[0].name) await client.query(SEED_CONCLUSION_BACKFILL);
    await client.query(CLOUD_IMAGE_QUOTA_SCHEMA);
      await client.query(FILE_TRANSFER_SCHEMA);
    await client.query(PROJECT_IMAGE_POLICY_SCHEMA);
    await client.query("ALTER TABLE logical_sessions ADD COLUMN IF NOT EXISTS favorite_kind TEXT CHECK(favorite_kind IN ('main','worktree'))");
    await client.query("DELETE FROM cursor_preferences; DELETE FROM cursor_native_options");
    if (ownTransaction) await client.query("COMMIT");
  } catch (error) {
    if (ownTransaction) await client.query("ROLLBACK");
    throw error;
  }
}
