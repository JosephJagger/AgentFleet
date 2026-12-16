import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { t, systemText } from "../i18n";
import { api } from "../lib/api";
import type { FleetSession } from "../lib/types";

export function SessionRename({ session }: { session: FleetSession }) {
  const [editing, setEditing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (editing) form.current?.scrollIntoView?.({ block: "nearest" });
  }, [editing]);
  const [draft, setDraft] = useState("");
  const [original, setOriginal] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const title = draft.trim();
  async function submit() {
    if (!title || title === original || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const current = await api.sessionSummary(session.id);
      if (current.title !== original) throw new Error(t("宿主机标题已经改变，请刷新会话后重试；本次没有覆盖新标题"));
      if (!current.actions?.rename?.allowed) throw new Error(current.actions?.rename?.message || t("此主机尚未报告支持此操作，请更新连接服务。"));
      await api.renameSession(current, title);
      setEditing(false);
      setNotice(t("请求已提交，请在操作进度中查看宿主机回执。"));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t("操作失败"));
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="button button--quiet session-rename-button" aria-label={t("重命名会话") + " · " + session.title}
      title={t("重命名会话")} aria-expanded={editing} disabled={busy} onClick={() => {
        setDraft(session.title); setOriginal(session.title); setEditing(!editing); setNotice("");
      }}><Pencil size={16} aria-hidden="true" /></button>
    {editing && <form ref={form} className="session-rename-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <label>{t("新标题")}<input autoFocus required maxLength={200} value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} /></label>
      <button type="button" className="button button--quiet" disabled={busy} onClick={() => { setEditing(false); setNotice(""); }}>{t("取消")}</button>
      <button className="button button--primary" disabled={busy || !title || title === original}>{t("确认")}</button>
    </form>}
    {notice && (editing || session.title !== title) && <p role="status" className="session-rename-notice">{systemText(notice)}</p>}
  </>;
}
