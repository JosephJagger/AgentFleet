import type { ControlPlaneConfig } from "./config.js";
import { AppError, invariant } from "./errors.js";

// Only the control plane can call Django. Browser-supplied identity/email claims
// are never trusted for provisioning a workspace or issuing a session.
export class IdentityService {
  constructor(private readonly config: ControlPlaneConfig) {}

  async call(action: "request-code" | "verify-code" | "apple-challenge" | "apple-verify" | "delete-account" | "register" | "password-login", payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    invariant(this.config.authMode === "email" && this.config.djangoAuthUrl && this.config.djangoAuthServiceToken,
      503, "IDENTITY_UNAVAILABLE", "Email sign-in is not configured");
    let response: Response;
    let data: Record<string, unknown>;
    try {
      response = await fetch(`${this.config.djangoAuthUrl.replace(/\/$/, "")}/internal/auth/${action}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.config.djangoAuthServiceToken}` },
        body: JSON.stringify(payload),
      });
      data = await response.json() as Record<string, unknown>;
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid response");
    } catch {
      throw new AppError(503, "IDENTITY_UNAVAILABLE", "Email sign-in is temporarily unavailable");
    }
    if (!response.ok) {
      const code = (data.error as { code?: string } | undefined)?.code;
      const known: Record<string, [number, string]> = {
        APPLE_NOT_CONFIGURED: [503, "面板尚未启用 Apple 登录，请先使用邮箱登录"],
        APPLE_CLIENT_NOT_ALLOWED: [400, "此 App 的 Bundle ID 尚未注册，请联系管理员"],
        APPLE_INVALID_CREDENTIAL: [401, "Apple 授权已过期，请重新登录"],
        APPLE_UNAVAILABLE: [503, "暂时无法验证 Apple 授权，请稍后重试"],
        APPLE_EMAIL_REQUIRED: [400, "请允许 Apple 提供邮箱，或先用邮箱登录后在设置中绑定"],
        APPLE_LINK_REQUIRED: [409, "此邮箱已有账号，请先用邮箱登录，再到设置绑定 Apple，以保留原工作区"],
        APPLE_ALREADY_LINKED: [409, "此 Apple 账号或工作区已绑定其他账号"],
        ADMIN_ACCOUNT_PROTECTED: [409, "The identity administrator is protected"],
        AUTH_REQUIRED: [401, "请先登录已有账号，再绑定 Apple"],
        INVALID_CREDENTIALS: [401, "Username or password is incorrect"],
        INVALID_REGISTRATION: [400, "Use a 3–32 character username and a 12–128 character password"],
        USERNAME_UNAVAILABLE: [409, "This username is already taken"],
        PASSWORD_ACCOUNT_EXISTS: [409, "This email already has a password account"],
        INVALID_INPUT: [400, "Please check the email address or verification code"],
        INVALID_OR_EXPIRED_CODE: [401, "The code is invalid or expired"],
        RATE_LIMITED: [429, "Too many attempts. Please try again later."],
        EMAIL_DELIVERY_UNAVAILABLE: [503, "Email delivery is temporarily unavailable"],
      };
      const mapped = code && known[code];
      if (mapped) throw new AppError(mapped[0], code!, mapped[1], { retryAfterSeconds: data.retryAfter });
      throw new AppError(503, "IDENTITY_UNAVAILABLE", "Email sign-in is temporarily unavailable");
    }
    return data;
  }

  async deleteAccount(userId: string) {
    const result = await this.call("delete-account", { userId });
    invariant(result.deleted === true, 503, "IDENTITY_UNAVAILABLE", "The identity service has not confirmed deletion");
    return result;
  }

  async appleChallenge(clientId: string, clientIp: string, linkUserId?: string, redirectURI?: string) {
    const result = await this.call("apple-challenge", { clientId, clientIp, linkUserId, redirectURI });
    invariant(typeof result.challengeId === "string" && /^[0-9a-f-]{36}$/.test(result.challengeId)
      && typeof result.nonce === "string" && /^[0-9a-f]{64}$/.test(result.nonce)
      && typeof result.expiresIn === "number", 503, "IDENTITY_UNAVAILABLE", "Invalid Apple challenge");
    return { challengeId: result.challengeId, nonce: result.nonce, expiresIn: result.expiresIn };
  }

  async verifyApple(challengeId: string, identityToken: string, authorizationCode: string, clientIp: string, linkUserId?: string, redirectURI?: string) {
    const result = await this.call("apple-verify", { challengeId, identityToken, authorizationCode, clientIp, linkUserId, redirectURI });
    const user = result.user as { id?: unknown; email?: unknown } | undefined;
    invariant(user && typeof user.id === "string" && /^[0-9a-f-]{36}$/.test(user.id)
      && typeof user.email === "string" && user.email.length <= 254 && user.email.includes("@")
      && typeof result.appleUserId === "string" && result.appleUserId.length > 0 && result.appleUserId.length <= 255,
      503, "IDENTITY_UNAVAILABLE", "Invalid Apple identity");
    if (linkUserId) invariant(user.id === linkUserId, 409, "IDENTITY_MISMATCH", "Linked identity mismatch");
    return { id: user.id as string, email: user.email as string, appleUserId: result.appleUserId as string };
  }

  async requestCode(email: string, clientIp: string, locale: string, purpose: "login" | "register" = "login") {
    const result = await this.call("request-code", { email, clientIp, locale, ...(purpose === "register" ? { purpose } : {}) });
    invariant(typeof result.challengeId === "string" && typeof result.expiresIn === "number" && typeof result.resendAfter === "number",
      503, "IDENTITY_UNAVAILABLE", "Email sign-in is temporarily unavailable");
    return { challengeId: result.challengeId, expiresIn: result.expiresIn, resendAfter: result.resendAfter };
  }

  async verifyCode(challengeId: string, code: string, clientIp: string) {
    return this.identityUser(await this.call("verify-code", { challengeId, code, clientIp }));
  }

  async register(challengeId: string, code: string, username: string, password: string, clientIp: string) {
    return this.identityUser(await this.call("register", { challengeId, code, username, password, clientIp }));
  }

  async passwordLogin(username: string, password: string, clientIp: string) {
    return this.identityUser(await this.call("password-login", { username, password, clientIp }));
  }

  private identityUser(result: Record<string, unknown>) {
    const user = result.user as { id?: unknown; email?: unknown } | undefined;
    invariant(user && typeof user.id === "string" && /^[0-9a-f-]{36}$/.test(user.id)
      && typeof user.email === "string" && user.email.length <= 254 && user.email.includes("@"),
      503, "IDENTITY_UNAVAILABLE", "Email sign-in is temporarily unavailable");
    return { id: user.id as string, email: user.email as string };
  }
}
