import { useEffect, useId, useState } from "react";
import { ArrowLeft, ChevronDown, GitFork, Layers3, MessageSquare, RotateCw, Users } from "lucide-react";
import { api, type SwarmBoardData } from "../lib/api";
import { ApiError } from "../lib/types";
import { t } from "../i18n";
import "./conclusion-timeline.css";
import "./swarm-board.css";

function MemberMark({ name, lead }: { name: string; lead: boolean }) {
  const parts = name.split(/[-_ ]+/u).filter(Boolean);
  const initials = parts.slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase();
  return <span className={lead ? "swarm-mark swarm-mark--lead" : "swarm-mark"} aria-hidden="true">
    {lead ? <GitFork size={17}/> : initials}
  </span>;
}

function MessageCard({ post, lead }: { post: SwarmBoardData["posts"][number]; lead: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const preview = Array.from(post.text.split("\n", 5).join("\n")).slice(0, 300).join("");
  const collapsible = preview.length < post.text.length;
  return <li className="swarm-card swarm-post">
    <div className="swarm-post-byline">
      <MemberMark name={post.author} lead={lead}/>
      <strong>@{post.author}</strong><time>{post.time}</time>
    </div>
    <p id={bodyId}>{collapsible && !expanded ? preview.trimEnd() + "…" : post.text}</p>
    {collapsible && <button type="button" className="swarm-expand" aria-controls={bodyId} aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>{expanded ? t("收起") : t("展开")}<ChevronDown size={14}/></button>}
  </li>;
}

export function SwarmBoard({ sessionId, onReturn }: { sessionId: string; onReturn: () => void }) {
  const [board, setBoard] = useState<SwarmBoardData | null>();
  const [retrying, setRetrying] = useState(false);
  const [lastRead, setLastRead] = useState<Date>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let delay = 10000;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (controller.signal.aborted) return;
      if (!document.hidden) {
        setBusy(true);
        try {
          const result = await api.swarmBoard(sessionId, controller.signal);
          if (!controller.signal.aborted) { setBoard(result.board); setLastRead(new Date()); setError(""); setRetrying(false); failures = 0; delay = 10000; }
        } catch (cause) {
          if (!controller.signal.aborted) {
            const transient = cause instanceof ApiError && ["SUBAGENTS_HOST_OFFLINE", "SUBAGENTS_BUSY", "SUBAGENTS_TIMEOUT"].includes(cause.code ?? "");
            setRetrying(transient);
            if (transient) {
              setError("");
              delay = Math.min(10000, 2000 * 2 ** Math.min(failures++, 3));
            } else {
              setBoard(undefined);
              setLastRead(undefined);
              setError(cause instanceof Error ? cause.message : t("加载失败"));
              delay = 10000;
            }
          }
        } finally {
          if (!controller.signal.aborted) setBusy(false);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(load, delay);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, revision]);

  return <main className="conclusion-page swarm-page">
    <nav className="conclusion-navigation">
      <button className="button button--quiet" onClick={onReturn}><ArrowLeft size={16}/>{t("返回会话")}</button>
      <button className="button button--quiet" disabled={busy} onClick={() => refresh(n => n + 1)}><RotateCw size={16}/>{t("刷新")}</button>
    </nav>
    <header className="swarm-heading"><Layers3 size={24} aria-hidden="true"/><div><h1>{t("Swarm 看板")}</h1>{board?.title && <p>{board.title}</p>}</div></header>
    {retrying && <p role="status">{t("稍后自动刷新")}{lastRead && <> · {t("最近更新")} {lastRead.toLocaleTimeString()}</>}</p>}
    {error && <p role="alert">{error}</p>}
    {!retrying && !error && board === undefined && <p role="status">{t("正在加载…")}</p>}
    {!retrying && board === null && <p>{t("当前会话尚无 Swarm 看板。发送 /swarm 加上任务描述即可开始。")}</p>}
    {board && <div className="swarm-columns">
        <section>
          <h2><Users size={17} aria-hidden="true"/>{t("成员")}<span className="swarm-count">{board.members.length}</span></h2>
          <ul className="swarm-roster">{board.members.map(member => <li className="swarm-card swarm-member" key={member.name}>
            <MemberMark name={member.name} lead={member.role === "coordinator"}/>
            <div><strong>@{member.name}</strong><small>{[member.role, member.stopped && t("已停止")].filter(Boolean).join(" · ")}</small>
              {member.model && <span className="swarm-model">{member.model}</span>}</div>
          </li>)}</ul>
        </section>
        <section>
          <h2><MessageSquare size={17} aria-hidden="true"/>{t("主频道消息")}</h2>
          {board.partial && <p>{t("仅显示近期消息")}</p>}
          {!board.posts.length && <p>{t("暂无消息")}</p>}
          <ol className="swarm-feed">{board.posts.map(post => <MessageCard key={post.seq} post={post}
            lead={board.members.some(member => member.name === post.author && member.role === "coordinator")}/>)}</ol>
        </section>
      </div>}
  </main>;
}
