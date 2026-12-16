# Hosted account deletion

On the PostgreSQL panel, enable `ACCOUNT_DELETION_REQUESTS_ENABLED=true` to accept confirmed requests from the signed-in account and run the fulfillment worker. The App returns a request reference and clears its saved session. A pending request prevents fresh sign-in. The worker checks one request every 15 seconds, verifies sole ownership, and clears the workspace in a transaction under the regular panel writer lock. It removes staged upload directories before asking the identity service to revoke Apple grants and erase the identity. A failed step retains the request for a retry. Files on users’ connected computers are outside the hosted workspace.

The platform administrator can inspect outstanding references at `GET /api/admin/account-deletions`. The worker defers a workspace with an active voice call or SSH relay. A new application table requires an ownership review before erasure resumes. The platform administrator account requires an ownership transfer first.

In a dedicated PostgreSQL test database, run the control-plane build and `node --test dist/test/workspace-purge.test.js` with `AGENTFLEET_TEST_PG_CONFIG` set as for the other PostgreSQL tests. The fixture covers another account, command history, file bytes, an unknown table, and a retry after an identity outage.
