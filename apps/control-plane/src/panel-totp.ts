import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import { SecretBox } from "./secret-box.js";
import { AppError, invariant } from "./errors.js";
import { sha256 } from "./crypto.js";
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Buffer): string {
  let bits = 0,
    value = 0,
    result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
export function totp(secret: string, step: number): string {
  let bits = 0,
    value = 0;
  const bytes: number[] = [];
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = hash[19]! & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
type Row = {
  secret: string | null;
  last_step: number;
  pending_secret: string | null;
  pending_id: string | null;
  pending_session: string | null;
  pending_until: number | null;
  failures: number;
  locked_until: number;
};
export class PanelTotp {
  private secrets: SecretBox;
  constructor(
    private db: ControlPlaneDatabase,
    path: string,
    private clock = () => Date.now(),
  ) {
    this.secrets = new SecretBox(path, "panel-totp.key");
  }
  private row(p: Principal) {
    return this.db.get<Row>(
      "SELECT * FROM panel_totp WHERE user_id=?",
      p.userId,
    );
  }
  status(p: Principal) {
    return {
      bound: Boolean(this.row(p)?.secret),
      recoveryCodesRemaining: this.db.get<{ n: number }>(
        "SELECT count(*) AS n FROM panel_recovery_codes WHERE user_id=?",
        p.userId,
      )!.n,
    };
  }
  private failure(p: Principal, row: Row): AppError {
    const failures = row.failures + 1;
    this.db.run(
      "UPDATE panel_totp SET failures=?,locked_until=? WHERE user_id=?",
      failures >= 5 ? 0 : failures,
      failures >= 5 ? this.clock() + 300000 : 0,
      p.userId,
    );
    this.db.audit({
      workspaceId: p.workspaceId,
      actorUserId: p.userId,
      action: "totp.verification_failed",
      outcome: "denied",
    });
    return new AppError(
      403,
      "TOTP_INVALID",
      "验证码错误、过期或已使用，请使用下一组验证码",
    );
  }
  private check(
    p: Principal,
    code: unknown,
    secret: string,
    lastStep: number,
    row: Row,
  ): number | AppError {
    if (row.locked_until > this.clock())
      return new AppError(
        429,
        "TOTP_RATE_LIMIT",
        "验证尝试过多，请在 5 分钟后重试",
      );
    const step = Math.floor(this.clock() / 30000);
    if (typeof code === "string" && /^\d{6}$/.test(code))
      for (const candidate of [step, step - 1, step + 1])
        if (
          candidate > lastStep &&
          timingSafeEqual(
            Buffer.from(code),
            Buffer.from(totp(this.secrets.decrypt(secret), candidate)),
          )
        )
          return candidate;
    return this.failure(p, row);
  }
  verified<T>(p: Principal, code: unknown, operation: () => T): T {
    const result = this.db.transaction(() => {
      const row = this.row(p);
      if (!row?.secret)
        return new AppError(403, "TOTP_REQUIRED", "请先绑定验证器", {
          settingsPath: "/settings?section=security",
        });
      const step = this.check(p, code, row.secret, row.last_step, row);
      if (step instanceof AppError) return step;
      this.db.run(
        "UPDATE panel_totp SET last_step=?,failures=0,locked_until=0 WHERE user_id=?",
        step,
        p.userId,
      );
      return operation();
    });
    if (result instanceof AppError) throw result;
    return result;
  }
  begin(p: Principal, input: Record<string, unknown>) {
    const start = () => {
      const current = this.row(p);
      invariant(
        !current?.secret || current.secret === row?.secret,
        409,
        "TOTP_CHANGED",
        "验证器状态已变化，请重新验证",
      );
      const secret = base32(randomBytes(20)),
        id = randomUUID();
      this.db.run(
        `INSERT INTO panel_totp(user_id,pending_secret,pending_id,pending_session,pending_until) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET pending_secret=excluded.pending_secret,pending_id=excluded.pending_id,pending_session=excluded.pending_session,pending_until=excluded.pending_until`,
        p.userId,
        this.secrets.encrypt(secret),
        id,
        p.clientSessionId,
        this.clock() + 600000,
      );
      this.db.audit({
        workspaceId: p.workspaceId,
        actorUserId: p.userId,
        action: "totp.enrollment_started",
      });
      return {
        id,
        secret,
        uri: `otpauth://totp/${encodeURIComponent("AgentFleets:" + p.email)}?secret=${secret}&issuer=AgentFleets&algorithm=SHA1&digits=6&period=30`,
        expiresAt: new Date(this.clock() + 600000).toISOString(),
      };
    };
    const row = this.row(p);
    if (row?.secret) {
      if (typeof input.recoveryCode === "string") {
        const result = this.db.transaction(() => {
          const current = this.row(p)!;
          if (current.locked_until > this.clock())
            return new AppError(
              429,
              "TOTP_RATE_LIMIT",
              "验证尝试过多，请稍后重试",
            );
          const hash = sha256(input.recoveryCode as string);
          if (
            !this.db.get(
              "SELECT 1 FROM panel_recovery_codes WHERE user_id=? AND code_hash=?",
              p.userId,
              hash,
            )
          )
            return this.failure(p, current);
          this.db.run(
            "DELETE FROM panel_recovery_codes WHERE user_id=? AND code_hash=?",
            p.userId,
            hash,
          );
          return start();
        });
        if (result instanceof AppError) throw result;
        return result;
      }
      // A pending enrollment may be refreshed only by the same session with its unguessable enrollment ID.
      if (
        row.pending_id === input.pendingId &&
        row.pending_session === p.clientSessionId &&
        (row.pending_until ?? 0) > this.clock()
      )
        return this.db.transaction(start);
      return this.verified(p, input.code, start);
    }
    return this.db.transaction(start);
  }
  confirm(p: Principal, input: Record<string, unknown>) {
    const result = this.db.transaction(() => {
      const row = this.row(p);
      invariant(
        row?.pending_secret &&
          row.pending_id === input.id &&
          row.pending_session === p.clientSessionId &&
          (row.pending_until ?? 0) > this.clock(),
        409,
        "TOTP_ENROLLMENT_EXPIRED",
        "绑定二维码已失效，请重新生成",
      );
      const step = this.check(p, input.code, row.pending_secret, -1, row);
      if (step instanceof AppError) return step;
      const codes = Array.from({ length: 10 }, () =>
        randomBytes(12).toString("hex"),
      );
      this.db.run("DELETE FROM panel_recovery_codes WHERE user_id=?", p.userId);
      for (const code of codes)
        this.db.run(
          "INSERT INTO panel_recovery_codes VALUES(?,?)",
          p.userId,
          sha256(code),
        );
      this.db.run(
        "UPDATE panel_totp SET secret=pending_secret,last_step=?,pending_secret=NULL,pending_id=NULL,pending_session=NULL,pending_until=NULL,failures=0,locked_until=0 WHERE user_id=?",
        step,
        p.userId,
      );
      if (row.secret)
        this.db.run(
          "UPDATE client_sessions SET revoked_at=? WHERE user_id=? AND client_session_id<>? AND revoked_at IS NULL",
          new Date(this.clock()).toISOString(),
          p.userId,
          p.clientSessionId,
        );
      this.db.audit({
        workspaceId: p.workspaceId,
        actorUserId: p.userId,
        action: row.secret ? "totp.rebound" : "totp.bound",
      });
      return { recoveryCodes: codes };
    });
    if (result instanceof AppError) throw result;
    return result;
  }
}
