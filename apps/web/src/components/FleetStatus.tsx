import { SessionFavorite } from "./SessionFavorite";
import { displayName } from "../lib/display-name";
import { agentName } from "../lib/agent-provider";
import { t, localized } from "../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowUpRight, ChevronRight, Layers3, Server, Star, X } from "lucide-react";
import type { FleetSession, Machine } from "../lib/types";
import { hostCardState } from "./HostCards";
import { hasLiveTransport } from "../lib/machine-order";

type Category = "hosts" | "running" | "managed" | "favorites";
const categories = localized(() => ([
  { id: "hosts", label: t("在线主机"), shortLabel: t("在线"), title: t("在线主机"), icon: Server },
  { id: "running", label: t("运行中"), shortLabel: t("运行"), title: t("运行中的会话"), icon: Activity },
  { id: "managed", label: t("已接管"), shortLabel: t("接管"), title: t("已接管的会话"), icon: Layers3 },
  { id: "favorites", label: t("已收藏"), shortLabel: t("收藏"), title: t("已收藏的会话"), icon: Star },
] as const));

function sessionActivity(session: FleetSession, machines: Machine[]): string {
  const machine = machines.find(candidate => candidate.id === session.machineId);
  if (!machine || !hasLiveTransport(machine)) return t("等待主机连接");
  if (!session.nativeThreadId) return t("待建立 · 发送第一条消息后可继续");
  if (session.state.unknownFreeze) return t("结果待核验");
  if (session.state.reachability !== "live") return t("等待主机连接");
  if (session.state.waitReason === "approval") return t("等待确认");
  if (session.state.waitReason === "user_input") return t("等待回答");
  if (session.state.currentTurn === "in_progress") return t("任务运行中");
  if (session.state.ownership === "unknown") return t("状态未知");
  return session.state.ownership === "agentfleet_owned" ? t("已接管 · 可打开会话") : t("未接管");
}

function recentActivityFirst(sessions: FleetSession[]): FleetSession[] {
  return [...sessions].sort((left, right) => {
    const leftTime = Date.parse(left.lastMessageAt ?? left.lastTurnEndedAt ?? left.createdAt ?? left.lastActivityAt);
    const rightTime = Date.parse(right.lastMessageAt ?? right.lastTurnEndedAt ?? right.createdAt ?? right.lastActivityAt);
    return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
  });
}

export function RelayState({ connected }: { connected: boolean }) {
  return <div className="relay-state"><span className={`status-dot status-dot--${connected ? "live" : "warning"}`} aria-hidden="true" /><span>{connected ? t("连接正常") : t("正在重新连接")}</span></div>;
}

export function FleetStatus({ machines, sessions, connected, onSession, onMachine, utility }: {
  machines: Machine[]; sessions: FleetSession[]; connected: boolean;
  onSession: (id: string) => void; onMachine: (id: string) => void; utility?: ReactNode;
}) {
  const [category, setCategory] = useState<Category>();
  const dialog = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const online = machines.filter(hasLiveTransport);
  const running = recentActivityFirst(sessions.filter(session => session.state.currentTurn === "in_progress"));
  // A panel-created draft is owned by AgentFleets so its first prompt can be
  // sent safely, but it has no native writer yet. Keep it in its project list
  // and exclude it from the quick list of established controlled sessions.
  // New conversation items outrank previous turn completion. Host reconnects and
  // control updates must not move a quiet session to the top.
  // This is presentation-only and does not change ownership or auto-release.
  const managed = recentActivityFirst(sessions.filter(session => session.state.ownership === "agentfleet_owned" && Boolean(session.nativeThreadId)));
  const favorites = recentActivityFirst(sessions.filter(session => session.favoriteKind));
  const counts = { favorites: favorites.length, hosts: online.length, running: running.length, managed: managed.length };
  const close = () => { setCategory(undefined); trigger.current?.focus(); };
  const open = category !== undefined;
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setCategory(undefined); trigger.current?.focus(); }
      if (event.key === "Tab") {
        const controls = dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
        const first = controls?.[0], last = controls?.[controls.length - 1];
        if (!dialog.current?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener("keydown", keydown); };
  }, [open]);
  const selected = categories.find(item => item.id === category);
  const visible = category === "running" ? running : category === "favorites" ? favorites : managed;
  return <>
    <div className="rail-status" aria-label={t("Fleet 摘要")}>
      {categories.map(({ id, label, shortLabel, title, icon: Icon }) => <button key={id} type="button" className={`fleet-shortcut fleet-shortcut--${id}`} aria-label={t("查看{0}（{1}）", title, counts[id])} aria-haspopup="dialog" aria-expanded={category === id} onClick={event => { trigger.current = event.currentTarget; setCategory(id); }}>
        <span className="stat-value">{counts[id]}</span><span className="fleet-shortcut__label"><span className="fleet-shortcut__full">{label}</span><span className="fleet-shortcut__short">{shortLabel}</span></span><Icon className="fleet-shortcut__icon" size={14} aria-hidden="true" /><ChevronRight size={13} aria-hidden="true" />
      </button>)}
      {utility && <div className="rail-theme">{utility}</div>}
      <RelayState connected={connected}/>
    </div>
    {selected && createPortal(<div className="activity-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="activity-panel" role="dialog" aria-modal="true" aria-labelledby="activity-title" ref={dialog}>
        <header className="activity-panel__head"><div><span className="eyebrow">{t("快捷访问")}</span><h2 id="activity-title">{displayName(selected.title)}<span>{counts[selected.id]}</span></h2></div><button className="icon-button" type="button" aria-label={t("关闭快捷列表")} onClick={close}><X size={19} /></button></header>
        <div className="activity-tabs" role="group" aria-label={t("快捷列表分类")}>{categories.map(({id,label}) => <button type="button" key={id} aria-pressed={category === id} onClick={() => setCategory(id)}>{label}<span>{counts[id]}</span></button>)}</div>
        <div className="activity-list">
          {category === "hosts" ? online.map(machine => {
            const state = hostCardState(machine);
            return <button className="activity-item" type="button" key={machine.id} onClick={() => { close(); onMachine(machine.id); }}>
              <span className={`activity-item__icon${state.tone === "running" ? " activity-item__icon--running" : ""}`}><Server size={20} /></span>
              <span className="activity-item__copy"><strong>{displayName(machine.name)}</strong><small>{machine.os} · {machine.arch}</small><em>{state.activity}</em></span><ArrowUpRight size={17} aria-hidden="true" />
            </button>;
          }) : visible.map(session => <div className="favorite-card activity-favorite-card" key={session.id}><button className="activity-item" type="button" onClick={() => { close(); onSession(session.id); }}>
            <span className={`activity-item__icon${session.state.currentTurn === "in_progress" && session.state.reachability === "live" ? " activity-item__icon--running" : ""}`}><Activity size={20} /></span>
            <span className="activity-item__copy"><strong>{displayName(session.title)}</strong><small>{displayName(session.machineName)} · {agentName(session.provider)} · {displayName(session.projectAlias)}</small><em>{sessionActivity(session, machines)}</em></span><ArrowUpRight size={17} aria-hidden="true" />
          </button><SessionFavorite session={session}/></div>)}
          {counts[selected.id] === 0 && <div className="activity-empty"><selected.icon size={30} /><h3>{category === "hosts" ? t("暂无在线主机") : category === "running" ? t("暂无运行中的会话") : category === "favorites" ? t("暂无已收藏的会话") : t("暂无已接管的会话")}</h3><p>{category === "hosts" ? t("主机连接后会显示在这里。") : category === "running" ? t("开始任务后，可从这里快速回到会话。") : category === "favorites" ? t("点击会话卡片里的星标即可收藏。") : t("在会话中点击接管，即可在这里集中访问。")}</p></div>}
        </div>
        <footer className="activity-panel__foot">{category === "favorites" ? t("主会话 {0}/10 · 分支会话 {1}/10", favorites.filter(s => s.favoriteKind === "main").length, favorites.filter(s => s.favoriteKind === "worktree").length) : category === "hosts" ? t("选择主机，查看配置与连接状态") : t("选择会话，直接回到对话")}</footer>
      </section>
    </div>, document.body)}
  </>;
}
