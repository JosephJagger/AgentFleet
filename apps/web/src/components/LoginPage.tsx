import { useEffect, useState } from "react";
import { Clock3, Laptop, LockKeyhole, Monitor, Server, ShieldCheck } from "lucide-react";
import { t, useLocale } from "../i18n";
import type { Dashboard } from "../lib/types";
import { EmailLoginForm } from "./EmailLoginForm";
import { PasswordLoginForm } from "./PasswordLoginForm";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { ThemeEmblem, ThemeSwitcher } from "./ThemeSwitcher";

export function LoginPage({ onLogin, appleWeb: knownAppleWeb }: { onLogin: (dashboard: Dashboard) => void; appleWeb?: boolean }) {
  useLocale();
  const [appleWeb, setAppleWeb] = useState(false);
  const appleFailed = new URLSearchParams(window.location.search).get("appleLogin") === "failed";
  useEffect(() => {
    if (knownAppleWeb !== undefined) return;
    const controller = new AbortController();
    void fetch("/api/auth/options", { signal: controller.signal, credentials: "same-origin" })
      .then(response => response.ok ? response.json() : null)
      .then(options => setAppleWeb(options?.appleWeb === true))
      .catch(() => {});
    return () => controller.abort();
  }, [knownAppleWeb]);
  const [method, setMethod] = useState<"email" | "password" | "register">("email");
  return <main className="login-page">
    <header className="login-header">
      <div className="login-brand">
        <span className="login-brand__mark"><ThemeEmblem /></span>
        <span>AgentFleets</span>
      </div>
      <div className="login-preferences">
        <LanguageSwitcher compact />
        <ThemeSwitcher nameOnly />
      </div>
    </header>

    <div className="login-layout">
      <section className="login-intro" aria-labelledby="login-heading">
        <p className="login-kicker">{t("多智能体 · 多主机工作台")}</p>
        <h1 className="login-heading" id="login-heading">{t("随时接续你的工作")}</h1>
        <p className="login-description">{t("在一个工作台连接 Codex、Claude Code 与你的多台主机。")}</p>
      </section>

      <section className="login-card" aria-labelledby="login-title">
        <h2 id="login-title">{t(method === "register" ? "创建账号" : "登录你的工作区")}</h2>
        {method !== "register" && <div className="login-methods" role="group" aria-label={t("登录方式")}>
          <button type="button" aria-pressed={method === "email"} onClick={() => setMethod("email")}>{t("邮箱验证码")}</button>
          <button type="button" aria-pressed={method === "password"} onClick={() => setMethod("password")}>{t("密码")}</button>
        </div>}
        {appleFailed && <p role="alert" className="form-error">{t("Apple 登录未完成，请重试。")}</p>}
        {method === "password" ? <PasswordLoginForm onLogin={onLogin} />
          : <EmailLoginForm key={method} onLogin={onLogin} register={method === "register"} />}
        {(knownAppleWeb ?? appleWeb) && method !== "register" && <a className="button login-apple" href="/api/auth/apple/web/start">{t("通过 Apple 登录")}</a>}
        <div className="login-account-action">
          {method === "register"
            ? <button type="button" className="login-link" onClick={() => setMethod("email")}>{t("登录你的工作区")}</button>
            : <button type="button" className="login-link" onClick={() => setMethod("register")}>{t("创建账号")}</button>}
        </div>
      </section>

      <div className="login-connections">
        <div className="login-visual" role="img" aria-label={t("在同一个工作台连接 Linux、macOS 与 Windows 上的智能体") }>
          <div className="login-scene" />
          <div className="login-hosts">
            <span><Server size={18} />Linux</span>
            <span><Laptop size={18} />macOS</span>
            <span><Monitor size={18} />Windows</span>
          </div>
          <div className="login-routes" />
          <div className="login-hub"><ThemeEmblem /></div>
        </div>
        <p className="login-agents"><span>Codex</span><span>Claude Code</span><span>Cursor</span><span>Grok</span></p>
        <p className="login-host-note">{t("代码在你的主机上运行，会话从这里接续。")}</p>
      </div>
    </div>

    <footer className="login-footer">
      <span><ShieldCheck size={15} aria-hidden="true" />{t("权限按需配置")}</span>
      <span><LockKeyhole size={15} aria-hidden="true" />{t("无入站端口")}</span>
      <span><Clock3 size={15} aria-hidden="true" />{t("正文保留 1–30 天")}</span>
    </footer>
  </main>;
}
