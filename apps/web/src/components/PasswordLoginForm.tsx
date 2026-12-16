import { useRef, useState, type FormEvent } from "react";
import { AlertTriangle, LoaderCircle } from "lucide-react";
import { t } from "../i18n";
import { ApiError, type Dashboard } from "../lib/types";

export function PasswordLoginForm({ onLogin }: { onLogin: (dashboard: Dashboard) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    void import("../App").catch(() => {});
    void import("../workspace-styles").catch(() => {});
    try {
      const { api } = await import("../lib/api");
      const { dashboard } = await api.passwordLogin(username.trim(), password);
      onLogin(dashboard);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "RATE_LIMITED") {
        setError("尝试次数太多，请稍后再试。");
      } else if (caught instanceof ApiError && caught.code === "INVALID_CREDENTIALS") {
        setError("用户名或密码不正确。");
      } else {
        setError("密码登录暂时不可用，请稍后再试。");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <form onSubmit={submit} aria-busy={busy}>
    <label>
      <span>{t("用户名")}</span>
      <input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} required disabled={busy}
        value={username} onChange={event => setUsername(event.target.value)} />
    </label>
    <label>
      <span>{t("密码")}</span>
      <input type="password" autoComplete="current-password" maxLength={128} required disabled={busy}
        value={password} onChange={event => setPassword(event.target.value)} />
    </label>
    {error && <div className="form-error" role="alert"><AlertTriangle size={15} />{t(error)}</div>}
    <button className="button button--primary login-submit" disabled={busy}>
      {busy && <LoaderCircle className="spin" size={17} aria-hidden="true" />}
      {t("登录你的工作区")}
    </button>
  </form>;
}
