import { randomUUID } from "node:crypto";
import type { AuthService, Principal } from "./auth.js";
import { nowIso } from "./crypto.js";
import type { ControlPlaneDatabase } from "./db.js";
import type { IdentityService } from "./identity.js";
import type { FileTransfers } from "./file-transfers.js";
import { purgeConfirmedWorkspace, type PurgedSockets } from "./workspace-purge.js";
import { invariant } from "./errors.js";

export const ACCOUNT_DELETION_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_deletion_requests (
  request_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  identity_id TEXT NOT NULL UNIQUE,
  requested_at TEXT NOT NULL
);
`;

interface DeletionRequest {
  request_id: string;
  user_id: string;
  workspace_id: string;
  identity_id: string;
  requested_at: string;
}

export class AccountDeletions {
  constructor(private db: ControlPlaneDatabase, private auth: AuthService, private identity: IdentityService) {}

  request(principal: Principal, confirm: unknown) {
    invariant(confirm === true, 400, "DELETION_NOT_CONFIRMED", "Confirm account deletion before continuing");
    invariant(!this.auth.isPlatformAdmin(principal), 409, "ADMIN_ACCOUNT_PROTECTED",
      "Transfer ownership of the panel before deleting its administrator account");
    return this.db.transaction(() => {
      const current = this.db.get<{ identity_id: string | null }>(
        "SELECT identity_id FROM users WHERE user_id=? AND workspace_id=? AND disabled_at IS NULL",
        principal.userId, principal.workspaceId,
      );
      invariant(current?.identity_id, 409, "ACCOUNT_DELETION_UNAVAILABLE", "In-app account deletion requires a verified panel account");
      this.db.run(
        "INSERT INTO account_deletion_requests(request_id,user_id,workspace_id,identity_id,requested_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING",
        randomUUID(), principal.userId, principal.workspaceId, current.identity_id, nowIso(),
      );
      const request = this.db.get<DeletionRequest>(
        "SELECT * FROM account_deletion_requests WHERE user_id=? AND workspace_id=?", principal.userId, principal.workspaceId,
      )!;
      return { requestId: request.request_id, status: "pending" as const };
    });
  }

  pending() {
    return this.db.all<DeletionRequest>("SELECT * FROM account_deletion_requests ORDER BY requested_at, request_id LIMIT 100")
      .map(row => ({ requestId: row.request_id, userId: row.user_id, workspaceId: row.workspace_id, requestedAt: row.requested_at }));
  }
  private cursor = "";
  async fulfillNext(adminEmail: string, files: FileTransfers, disconnect: (sockets: PurgedSockets) => void) {
    const next = this.db.get<{request_id: string}>(
      "SELECT request_id FROM account_deletion_requests WHERE request_id>? ORDER BY request_id LIMIT 1", this.cursor);
    if (!next) { this.cursor = ""; return; }
    this.cursor = next.request_id;
    disconnect(purgeConfirmedWorkspace(this.db, next.request_id, adminEmail));
    for (const row of this.db.all<{upload_id:string}>("SELECT upload_id FROM account_deletion_files WHERE request_id=?", next.request_id)) {
      await files.eraseDeletedUpload(row.upload_id);
      this.db.run("DELETE FROM account_deletion_files WHERE request_id=? AND upload_id=?", next.request_id, row.upload_id);
    }
    await this.finishAfterWorkspacePurge(next.request_id);
  }

  async finishAfterWorkspacePurge(requestId: string) {
    const request = this.db.get<DeletionRequest>("SELECT * FROM account_deletion_requests WHERE request_id=?", requestId);
    invariant(request, 404, "DELETION_REQUEST_NOT_FOUND", "No pending account deletion request with that reference");
    invariant(!this.db.get("SELECT 1 FROM workspaces WHERE workspace_id=?", request.workspace_id)
      && !this.db.get("SELECT 1 FROM users WHERE user_id=? OR identity_id=?", request.user_id, request.identity_id),
      409, "WORKSPACE_PURGE_PENDING", "The panel workspace purge must finish before deleting the identity");
    invariant(this.db.backend !== "postgresql" || !this.db.get("SELECT 1 FROM account_deletion_files WHERE request_id=?", requestId),
      409, "WORKSPACE_PURGE_PENDING", "Attachment cleanup must finish first");
    const result = await this.identity.deleteAccount(request.identity_id);
    this.db.run("DELETE FROM account_deletion_requests WHERE request_id=?", requestId);
    return { complete: true, manualAppleRevocation: result.manualAppleRevocation === true };
  }
}
