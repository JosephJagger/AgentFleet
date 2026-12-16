#!/usr/bin/env python3
"""Set a workspace's per-machine image allowance; dry run unless --apply.
Uses the private PostgreSQL publication config. No native host files are changed.
"""
import argparse
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg import sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--postgres-config', required=True)
    parser.add_argument('--email', required=True)
    parser.add_argument('--bytes', type=int, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not 0 < args.bytes <= 9007199254740991:
        parser.error('--bytes must be a positive JavaScript-safe integer (decimal GB = 1,000,000,000 bytes)')
    config = json.loads(Path(args.postgres_config).read_text())
    with psycopg.connect(config['url']) as conn:
        conn.execute('SET LOCAL statement_timeout=10000')
        conn.execute(sql.SQL('SET LOCAL search_path TO {}').format(sql.Identifier(config['schema'])))
        identity = conn.execute('SELECT identity FROM agentfleet_database_identity WHERE singleton=1').fetchone()
        if not identity or identity[0] != config['databaseIdentity']:
            raise RuntimeError('Database identity does not match publication config')
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':agentfleet-write', 0))")
        users = conn.execute('SELECT user_id,workspace_id FROM users WHERE lower(email)=lower(%s) AND disabled_at IS NULL', (args.email.strip(),)).fetchall()
        if len(users) != 1:
            raise RuntimeError('Expected exactly one active account')
        user_id, workspace = users[0]
        previous = conn.execute('SELECT quota_bytes FROM cloud_image_quotas WHERE workspace_id=%s', (workspace,)).fetchone()
        hosts = conn.execute('SELECT count(*) FROM machines WHERE workspace_id=%s', (workspace,)).fetchone()[0]
        result = dict(workspaceId=workspace, perMachine=True, machineCount=hosts, previousOverrideBytes=previous[0] if previous else None, quotaBytes=args.bytes, applied=args.apply)
        if args.apply:
            now = datetime.now(timezone.utc).isoformat()
            conn.execute('INSERT INTO cloud_image_quotas(workspace_id,quota_bytes,updated_at) VALUES(%s,%s,%s) ON CONFLICT(workspace_id) DO UPDATE SET quota_bytes=excluded.quota_bytes,updated_at=excluded.updated_at', (workspace,args.bytes,now))
            conn.execute('INSERT INTO audit_entries(audit_id,workspace_id,action,outcome,metadata_json,created_at) VALUES(%s,%s,%s,%s,%s,%s)', ('audit_'+uuid.uuid4().hex,workspace,'images.set_quota','success',json.dumps({**result,'targetUserId':user_id,'source':'operator-cli'}),now))
        else:
            conn.rollback()
    print(json.dumps(result))


if __name__ == '__main__':
    main()
