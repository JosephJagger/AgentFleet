import { t } from "../i18n";
import { ArrowDown } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { TimelineEvent } from "../lib/types";
import { useFollowScroll } from "../lib/follow-scroll";

export function ConversationViewport({ events, children, wholeMessagesDuringHeartbeat = false, targetEventId, onReturnToLatest }: { events: TimelineEvent[]; children: ReactNode; wholeMessagesDuringHeartbeat?: boolean; targetEventId?:string; onReturnToLatest?:()=>void }) {
  const last = events.at(-1);
  const version = useMemo(() => JSON.stringify(last ? [last.id, last.body, last.command, last.output, last.diff, last.images, last.payloadState, last.diagnosticGroup?.lastSeq] : []), [last]);
  const scroll = useFollowScroll(version, !targetEventId, children);
  const touchY = useRef<number | undefined>(undefined);
  const located = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!targetEventId || located.current === targetEventId) return;
    if (scroll.reveal(targetEventId)) located.current = targetEventId;
  }, [targetEventId, events, scroll.reveal]);
  useLayoutEffect(() => {
    if (!wholeMessagesDuringHeartbeat) return;
    const view = scroll.viewport.current;
    const content = scroll.content.current;
    if (!view || !content) return;
    const restore = (node: HTMLElement) => {
      node.removeAttribute("data-heartbeat-clipped");
      node.removeAttribute("aria-hidden");
      node.inert = false;
    };
    const update = () => {
      const active = scroll.following && Boolean(content.querySelector('.buzhou-heartbeat[data-mode="heartbeat"]'));
      const bounds = view.getBoundingClientRect();
      for (const node of content.querySelectorAll<HTMLElement>('article[data-scroll-anchor]')) {
        const rect = node.getBoundingClientRect();
        const intersects = rect.bottom > bounds.top && rect.top < bounds.bottom;
        const clipped = rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1;
        if (active && intersects && clipped) {
          // Preserve geometry: removing the item would change scroll position and
          // repeatedly toggle fit. Reading history restores the original item.
          node.setAttribute("data-heartbeat-clipped", "true");
          node.setAttribute("aria-hidden", "true");
          node.inert = true;
        } else if (node.hasAttribute("data-heartbeat-clipped")) restore(node);
      }
    };
    update();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    resize?.observe(view);
    resize?.observe(content);
    // Heartbeat mode changes independently of the parent and message list.
    const mutations = new MutationObserver(update);
    mutations.observe(content, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-mode"] });
    view.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      resize?.disconnect(); mutations.disconnect();
      view.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      content.querySelectorAll<HTMLElement>('[data-heartbeat-clipped]').forEach(restore);
    };
  });
  const jumpLabel = scroll.hasNewContent ? t("新消息") : t("回到最新");
  return <div className="conversation-viewport">
    <div className="timeline-scroll" ref={scroll.viewport} onScroll={scroll.onScroll} onTouchStartCapture={event => {
      touchY.current = event.touches.length === 1 ? event.touches[0].clientY : undefined;
    }} onTouchMoveCapture={event => {
      if (touchY.current === undefined || event.touches.length !== 1) return;
      if (event.touches[0].clientY - touchY.current > 6 && event.currentTarget.scrollHeight > event.currentTarget.clientHeight) {
        touchY.current = undefined;
        scroll.pause();
      }
    }} onWheelCapture={event => { if (event.deltaY < 0) scroll.pause(); }} role="region" aria-label={t("会话记录")} tabIndex={0}>
      <div ref={scroll.content}>{children}</div>
    </div>
    {!scroll.following && <button type="button" className="timeline-jump" aria-label={jumpLabel} title={jumpLabel} onClick={onReturnToLatest ?? scroll.jumpToLatest}>
      <ArrowDown size={17} aria-hidden="true" /><span data-unread={scroll.hasNewContent}>{jumpLabel}</span>
    </button>}
  </div>;
}
