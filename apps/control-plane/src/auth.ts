import type { FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { ControlPlaneConfig } from "./config.js";
import { newId, futureIso, nowIso, randomToken, sha256, verifyPassword } from "./crypto.js";
import type { ControlPlaneDatabase } from "./db.js";
import { AppError, invariant } from "./errors.js";

export interface Principal {
  userId: string;
  workspaceId: string;
  clientSessionId: string;
  email: string;
  csrfHash: string;
  expiresAt: string;
}

const LAST_SEEN_INTERVAL_MS = 60_000;

interface SessionRow {
  last_seen_at: string;
  user_id: string;
  workspace_id: string;
  client_session_id: string;
  email: string;
  csrf_hash: string;
  expires_at: string;
  revoked_at: string | null;
  disabled_at: string | null;
}

export interface SessionCredentials {
  principal: Principal;
  sessionToken: string;
  csrfToken: string;
}

export class AuthService {
  constructor(
    private readonly db: ControlPlaneDatabase,
    private readonly config: ControlPlaneConfig,
  ) {}

  login(email: string, password: string, ip: string, userAgent: string): SessionCredentials {
    invariant(this.config.authMode !== "email", 403, "PASSWORD_LOGIN_DISABLED", "Use an email verification code to sign in");
    const user = this.db.get<{
      user_id: string;
      workspace_id: string;
      email: string;
      password_hash: string;
    }>("SELECT user_id,workspace_id,email,password_hash FROM users WHERE email=? COLLATE NOCASE", email.trim());
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    }

    return this.createSession(user, ip, userAgent);
  }

  loginVerifiedIdentity(identity: { id: string; email: string }, ip: string, userAgent: string): SessionCredentials {
    const email = identity.email.trim().toLowerCase();
    const user = this.db.transaction(() => {
      invariant(!this.db.get("SELECT 1 FROM account_deletion_requests WHERE identity_id=?", identity.id),
        409, "ACCOUNT_DELETION_PENDING", "This account has a pending deletion request");
      const linked = this.db.get<{ user_id: string; workspace_id: string; email: string }>(
        "SELECT user_id,workspace_id,email FROM users WHERE identity_id=?", identity.id,
      );
      if (linked) {
        invariant(linked.email.toLowerCase() === email, 409, "IDENTITY_MISMATCH", "Account email has changed; contact the administrator");
        return linked;
      }
      const existing = this.db.get<{ user_id: string; workspace_id: string; email: string; identity_id: string | null }>(
        "SELECT user_id,workspace_id,email,identity_id FROM users WHERE email=? COLLATE NOCASE", email,
      );
      if (existing) {
        invariant(!existing.identity_id, 409, "IDENTITY_MISMATCH", "Account is already linked to another identity");
        this.db.run("UPDATE users SET identity_id=? WHERE user_id=?", identity.id, existing.user_id);
        return existing;
      }
      const userId = newId("usr"), workspaceId = newId("ws"), createdAt = nowIso();
      this.db.run("INSERT INTO workspaces(workspace_id,name,created_at) VALUES(?,?,?)", workspaceId, email, createdAt);
      // admin is the existing workspace-owner role, not a platform administrator.
      this.db.run("INSERT INTO users(user_id,workspace_id,email,password_hash,role,created_at,identity_id) VALUES(?,?,?,?,?,?,?)",
        userId, workspaceId, email, "!", "admin", createdAt, identity.id);
      this.db.audit({ workspaceId, actorUserId: userId, action: "user.register" });
      return { user_id: userId, workspace_id: workspaceId, email };
    });
    return this.createSession(user, ip, userAgent);
  }

  isPlatformAdmin(principal: Pick<Principal, "email">): boolean {
    return principal.email.toLowerCase() === this.config.adminEmail.toLowerCase();
  }

  requirePlatformAdmin(principal: Principal): void {
    invariant(this.isPlatformAdmin(principal), 403, "ADMIN_REQUIRED", "Platform administrator access is required");
  }

  private createSession(user: { user_id: string; workspace_id: string; email: string }, ip: string, userAgent: string): SessionCredentials {
    const clientSessionId = newId("csess");
    const sessionToken = randomToken(32);
    const csrfToken = randomToken(32);
    const createdAt = nowIso();
    const expiresAt = futureIso(this.config.sessionTtlSeconds);
    const ipHash = sha256(ip);
    const userAgentHash = sha256(userAgent);
    this.db.transaction(() => {
      const status = this.db.get<{ disabled_at: string | null }>("SELECT disabled_at FROM users WHERE user_id=?", user.user_id);
      invariant(status && !status.disabled_at, 403, "ACCOUNT_DISABLED", "This account is disabled. Contact the administrator.");
      this.db.run(
        `INSERT INTO client_sessions(
          client_session_id,workspace_id,user_id,token_hash,csrf_hash,created_at,last_seen_at,
          expires_at,ip_hash,user_agent_hash
        ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        clientSessionId,
        user.workspace_id,
        user.user_id,
        sha256(sessionToken),
        sha256(csrfToken),
        createdAt,
        createdAt,
        expiresAt,
        ipHash,
        userAgentHash,
      );
      this.db.audit({
        workspaceId: user.workspace_id,
        actorUserId: user.user_id,
        actorClientSessionId: clientSessionId,
        action: "client_session.login",
        ipHash,
        userAgentHash,
      });
    });
    return {
      principal: {
        userId: user.user_id,
        workspaceId: user.workspace_id,
        clientSessionId,
        email: user.email,
        csrfHash: sha256(csrfToken),
        expiresAt,
      },
      sessionToken,
      csrfToken,
    };
  }

  servicePrincipal(name: string): Principal {
    invariant(/^[a-z0-9_-]{1,40}$/.test(name), 500, "SERVICE_NAME_INVALID", "Service name is invalid");
    const user = this.db.get<{ user_id: string; workspace_id: string; email: string }>(
      "SELECT user_id,workspace_id,email FROM users WHERE email=? COLLATE NOCASE",
      this.config.adminEmail,
    );
    invariant(user, 500, "SERVICE_PRINCIPAL_UNAVAILABLE", "Administrator account is unavailable");
    const clientSessionId = `csess_service_${name}`;
    const timestamp = nowIso();
    const expiresAt = "9999-12-31T23:59:59.999Z";
    const tokenHash = sha256(`internal-service:${name}:${this.config.adminEmail}`);
    const csrfHash = sha256(`internal-csrf:${name}:${this.config.adminEmail}`);
    this.db.run(
      `INSERT INTO client_sessions(client_session_id,workspace_id,user_id,token_hash,csrf_hash,created_at,last_seen_at,expires_at,ip_hash,user_agent_hash)
       VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(client_session_id) DO UPDATE SET
       workspace_id=excluded.workspace_id,user_id=excluded.user_id,last_seen_at=excluded.last_seen_at,expires_at=excluded.expires_at,revoked_at=NULL`,
      clientSessionId,
      user.workspace_id,
      user.user_id,
      tokenHash,
      csrfHash,
      timestamp,
      timestamp,
      expiresAt,
      sha256("internal"),
      sha256(name),
    );
    return { userId: user.user_id, workspaceId: user.workspace_id, clientSessionId, email: user.email, csrfHash, expiresAt };
  }

  authenticateToken(token: string | undefined): Principal {
    invariant(token, 401, "AUTH_REQUIRED", "Authentication is required");
    const row = this.db.get<SessionRow>(
      `SELECT s.user_id,s.workspace_id,s.client_session_id,u.email,u.disabled_at,s.csrf_hash,s.expires_at,s.revoked_at,s.last_seen_at
       FROM client_sessions s JOIN users u ON u.user_id=s.user_id WHERE s.token_hash=?`,
      sha256(token),
    );
    const now = nowIso();
    invariant(row && !row.disabled_at && !row.revoked_at && row.expires_at > now, 401, "SESSION_INVALID", "Session is expired or revoked");
    // Only coarsen the display timestamp. Every request still checks live credentials.
    // Skip the write entirely so hot reads never acquire the PostgreSQL write lock.
    const age = Date.parse(now) - Date.parse(row.last_seen_at);
    if (!Number.isFinite(age) || age < 0 || age >= LAST_SEEN_INTERVAL_MS) {
      this.db.run("UPDATE client_sessions SET last_seen_at=? WHERE client_session_id=? AND last_seen_at=?", now, row.client_session_id, row.last_seen_at);
    }
    return {
      userId: row.user_id,
      workspaceId: row.workspace_id,
      clientSessionId: row.client_session_id,
      email: row.email,
      csrfHash: row.csrf_hash,
      expiresAt: row.expires_at,
    };
  }

  authenticateRequest(request: FastifyRequest): Principal {
    return this.authenticateToken(request.cookies[this.config.cookieName]);
  }

  requireOrigin(request: FastifyRequest): void {
    const origin = request.headers.origin;
    invariant(origin, 403, "ORIGIN_REQUIRED", "Origin header is required");
    let normalized: string;
    try {
      normalized = new URL(origin).origin;
    } catch {
      throw new AppError(403, "ORIGIN_INVALID", "Origin header is invalid");
    }
    invariant(this.config.allowedOrigins.has(normalized), 403, "ORIGIN_DENIED", "Origin is not allowed");
  }

  requireCsrf(request: FastifyRequest, principal: Principal): void {
    this.requireOrigin(request);
    const token = request.headers["x-csrf-token"];
    const supplied = typeof token === "string" ? sha256(token) : "";
    const matches = (expected: string) => supplied.length > 0 && supplied.length === expected.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
    // Keep legacy tokens valid while allowing a lost browser token to be recovered.
    invariant(matches(principal.csrfHash) || matches(sha256(this.sessionCsrfToken(request, principal))),
      403, "CSRF_INVALID", "CSRF token is missing or invalid");
  }

  sessionCsrfToken(request: FastifyRequest, principal: Principal): string {
    const cookie = request.cookies[this.config.cookieName];
    invariant(cookie, 401, "AUTH_REQUIRED", "Authentication is required");
    // Authenticated callers only. Stable across reloads/tabs/restarts; never rotate
    // the stored hash on a status read or expose the HttpOnly session credential.
    return createHmac("sha256", cookie).update(`agentfleet:csrf:v1:${principal.clientSessionId}`).digest("base64url");
  }

  listSessions(principal: Principal): Array<Record<string, unknown>> {
    return this.db
      .all<{
        client_session_id: string;
        created_at: string;
        last_seen_at: string;
        expires_at: string;
        revoked_at: string | null;
        ip_hash: string | null;
        user_agent_hash: string | null;
      }>(
        `SELECT client_session_id,created_at,last_seen_at,expires_at,revoked_at,ip_hash,user_agent_hash
         FROM client_sessions WHERE user_id=? ORDER BY created_at DESC`,
        principal.userId,
      )
      .map((row) => ({
        clientSessionId: row.client_session_id,
        current: row.client_session_id === principal.clientSessionId,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        ipHash: row.ip_hash,
        userAgentHash: row.user_agent_hash,
      }));
  }

  revokeSession(principal: Principal, targetClientSessionId: string, auditActor: Principal = principal): void {
    this.db.transaction(() => {
      const target = this.db.get<{ client_session_id: string; revoked_at: string | null }>(
        "SELECT client_session_id,revoked_at FROM client_sessions WHERE client_session_id=? AND user_id=?",
        targetClientSessionId,
        principal.userId,
      );
      invariant(target, 404, "CLIENT_SESSION_NOT_FOUND", "Client Session was not found");
      if (target.revoked_at) return;
      const timestamp = nowIso();
      const leases = this.db.all<{ control_lease_id: string; logical_session_id: string }>(
        `SELECT control_lease_id,logical_session_id FROM control_leases
         WHERE holder_client_session_id=? AND state='active'`,
        targetClientSessionId,
      );
      const enrollments = this.db.all<{ enrollment_id: string }>(
        `SELECT enrollment_id FROM enrollment_transactions
         WHERE client_session_id=? AND status IN ('created','claimed','confirmed')`,
        targetClientSessionId,
      );
      this.db.run("UPDATE client_sessions SET revoked_at=? WHERE client_session_id=?", timestamp, targetClientSessionId);
      this.db.run(
        `UPDATE enrollment_transactions SET status='cancelled',cancelled_at=?
         WHERE client_session_id=? AND status IN ('created','claimed','confirmed')`,
        timestamp,
        targetClientSessionId,
      );
      this.db.run(
        `UPDATE control_leases SET state='revoked',version=version+1,ended_at=?
         WHERE holder_client_session_id=? AND state='active'`,
        timestamp,
        targetClientSessionId,
      );
      for (const lease of leases) {
        this.db.run(
          `UPDATE logical_sessions SET control_lease_version=control_lease_version+1,updated_at=?
           WHERE logical_session_id=?`,
          timestamp,
          lease.logical_session_id,
        );
        this.db.audit({
          workspaceId: principal.workspaceId,
          actorUserId: auditActor.userId,
          actorClientSessionId: auditActor.clientSessionId,
          logicalSessionId: lease.logical_session_id,
          controlLeaseId: lease.control_lease_id,
          action: "control_lease.revoke",
          metadata: { targetClientSessionId },
        });
      }
      for (const enrollment of enrollments) {
        this.db.audit({
          workspaceId: principal.workspaceId,
          actorUserId: auditActor.userId,
          actorClientSessionId: auditActor.clientSessionId,
          action: "machine.enrollment.cancel",
          metadata: {
            enrollmentId: enrollment.enrollment_id,
            reason: "client_session_revoked",
            targetClientSessionId,
          },
        });
      }
      this.db.audit({
        workspaceId: principal.workspaceId,
        actorUserId: auditActor.userId,
        actorClientSessionId: auditActor.clientSessionId,
        action: "client_session.revoke",
        metadata: { targetClientSessionId },
      });
    });
  }
}
