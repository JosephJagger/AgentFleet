/** Per-workspace, per-machine image allowance; absence keeps the standard quota.
 * BIGINT is required for allowances above 2 GB. Additive on both database engines. */
export const CLOUD_IMAGE_QUOTA_SCHEMA = `CREATE TABLE IF NOT EXISTS cloud_image_quotas (
 workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id),
 quota_bytes BIGINT NOT NULL CHECK(quota_bytes > 0 AND quota_bytes <= 9007199254740991),
 updated_at TEXT NOT NULL
);`;
