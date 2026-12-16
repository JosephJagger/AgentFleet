// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationViewport } from "./components/ConversationViewport";
import { CommandExecution } from "./components/CommandExecution";
import type { TimelineEvent } from "./lib/types";

let viewportHeight = 200;
const event = (id: string, body = id): TimelineEvent => ({ id, sessionSeq: 1, type: "message", body, occurredAt: "2026-09-07T00:00:00Z" });
const initial = ["a", "b", "c", "d", "e"].map(id => event(id));
function History({ events, session = "A" }: { events: TimelineEvent[]; session?: string }) {
  return <ConversationViewport key={session} events={events}>{events.map(item => <article key={item.id} data-scroll-anchor={item.id}>{item.body}</article>)}</ConversationViewport>;
}
beforeEach(() => {
  viewportHeight = 200;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function(this: HTMLElement) { return this.classList.contains("timeline-scroll") || this.classList.contains("command-execution__log") ? viewportHeight : 0; });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function(this: HTMLElement) {
    return this.classList.contains("timeline-scroll") ? this.querySelectorAll("article").length * 100 : this.classList.contains("command-execution__log") ? (this.textContent?.length ?? 0) * 10 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    const parent = this.closest(".timeline-scroll") as HTMLElement | null;
    const index = parent ? Array.from(parent.querySelectorAll("article")).indexOf(this) : -1;
    const top = index < 0 ? 0 : index * 100 - parent!.scrollTop;
    return { top, bottom: top + (index < 0 ? viewportHeight : 100), left: 0, right: 400, width: 400, height: 100, x: 0, y: top, toJSON() {} };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("初次打开默认到底部，在底部时自动跟随新增记录", () => {
  const { rerender } = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  expect(view.scrollTop).toBe(300);
  rerender(<History events={[...initial, event("f")]} />);
  expect(view.scrollTop).toBe(400);
  expect(screen.queryByRole("button", { name: "新消息" })).toBeNull();
});
it("向上翻阅暂停跟随，流式内容更新出现提示，点击后恢复", () => {
  const { rerender } = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  view.scrollTop = 100; fireEvent.scroll(view);
  expect(screen.getByRole("button", { name: "回到最新" })).toBeTruthy();
  rerender(<History events={[...initial.slice(0, -1), event("e", "stream update")]} />);
  expect(view.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "新消息" }));
  expect(view.scrollTop).toBe(300);
  rerender(<History events={[...initial, event("f")]} />);
  expect(view.scrollTop).toBe(400);
});
it("前插旧历史并同时收到新消息时保留原可见记录的位置", () => {
  const { rerender } = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  view.scrollTop = 125; fireEvent.scroll(view);
  const anchor = screen.getByText("b");
  const top = anchor.getBoundingClientRect().top;
  rerender(<History events={[event("older-1"), event("older-2"), ...initial, event("f")]} />);
  expect(view.scrollTop).toBe(325);
  expect(anchor.getBoundingClientRect().top).toBe(top);
  expect(screen.getByRole("button", { name: "新消息" })).toBeTruthy();
});
it("仅加载旧历史或相同内容刷新不误报新消息", () => {
  const { rerender } = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  view.scrollTop = 0; fireEvent.scroll(view);
  rerender(<History events={[event("old"), ...initial.map(item => ({ ...item }))]} />);
  expect(view.scrollTop).toBe(100);
  expect(screen.queryByRole("button", { name: "新消息" })).toBeNull();
});
it("手动返回底部恢复跟随，切换会话重置定位，空历史到达后也定位最新", () => {
  const { rerender } = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  view.scrollTop = 0; fireEvent.scroll(view);
  view.scrollTop = 300; fireEvent.scroll(view);
  expect(screen.queryByRole("button", { name: "回到最新" })).toBeNull();
  rerender(<History events={[]} session="B" />);
  rerender(<History events={initial} session="B" />);
  expect(screen.getByRole("region", { name: "会话记录" }).scrollTop).toBe(300);
});
it("输入框或窗口高度变化时仅在跟随模式保持底部", () => {
  render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  viewportHeight = 100; fireEvent.resize(window);
  expect(view.scrollTop).toBe(400);
  view.scrollTop = 100; fireEvent.scroll(view);
  viewportHeight = 150; fireEvent.resize(window);
  expect(view.scrollTop).toBe(100);
});
it("命令日志独立跟随末尾，向上看旧输出时不被新输出打断", () => {
  const { rerender } = render(<CommandExecution output={"x".repeat(50)} />);
  fireEvent.click(screen.getByRole("button", { name: "展开全部" }));
  const log = screen.getByRole("region", { name: "命令与输出内容" });
  expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
  log.scrollTop = 100; fireEvent.scroll(log);
  rerender(<CommandExecution output={"x".repeat(60)} />);
  expect(log.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "新输出 ↓" }));
  expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
});

function HeartbeatHistory({ events = initial, enabled = true, mode = 'heartbeat' }: { events?: TimelineEvent[]; enabled?: boolean; mode?: string }) {
  return <ConversationViewport events={events} wholeMessagesDuringHeartbeat={enabled}>
    {events.map(item => <article className="timeline-event" key={item.id} data-scroll-anchor={item.id}>{item.body}</article>)}
    {mode !== 'ended' && <div className="buzhou-heartbeat" data-mode={mode}/>}
  </ConversationViewport>;
}
it("心跳跟随时完整显示能放下的消息，裁切消息只隐藏展示且不改变滚动高度", () => {
  viewportHeight = 150;
  render(<HeartbeatHistory/>);
  const view = screen.getByRole('region', { name: '会话记录' });
  expect(screen.getByText('d').getAttribute('data-heartbeat-clipped')).toBe('true');
  expect(screen.getByText('e').hasAttribute('data-heartbeat-clipped')).toBe(false);
  expect(view.scrollHeight).toBe(500);
  expect(view.scrollTop).toBe(350);
  fireEvent.wheel(view, { deltaY: -10 });
  expect(screen.getByText('d').hasAttribute('aria-hidden')).toBe(false);
  expect(screen.getByText('d').inert).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '回到最新' }));
  expect(screen.getByText('d').getAttribute('aria-hidden')).toBe('true');
});
it("追加消息、窗口变小也不露半条；回复和本轮结束立即恢复正文", () => {
  viewportHeight = 80;
  const { rerender } = render(<HeartbeatHistory/>);
  expect(screen.getByText('e').getAttribute('aria-hidden')).toBe('true');
  const appended = [...initial, event('supplement', '追加本轮内容')];
  rerender(<HeartbeatHistory events={appended}/>);
  expect(screen.getByText('追加本轮内容').getAttribute('aria-hidden')).toBe('true');
  expect(screen.getByText('追加本轮内容').textContent).toBe('追加本轮内容');
  viewportHeight = 150; fireEvent.resize(window);
  expect(screen.getByText('追加本轮内容').hasAttribute('aria-hidden')).toBe(false);
  viewportHeight = 80; fireEvent.resize(window);
  expect(screen.getByText('追加本轮内容').getAttribute('aria-hidden')).toBe('true');
  rerender(<HeartbeatHistory events={appended} mode="reply"/>);
  expect(screen.getByText('追加本轮内容').hasAttribute('aria-hidden')).toBe(false);
  rerender(<HeartbeatHistory events={appended} mode="heartbeat"/>);
  expect(screen.getByText('追加本轮内容').getAttribute('aria-hidden')).toBe('true');
  rerender(<HeartbeatHistory events={appended} mode="ended"/>);
  expect(screen.getByText('追加本轮内容').hasAttribute('aria-hidden')).toBe(false);
});
it("非不周山桌面视图不启用整条隐藏规则", () => {
  viewportHeight = 80;
  render(<HeartbeatHistory enabled={false}/>);
  expect(screen.getByText('e').hasAttribute('aria-hidden')).toBe(false);
});

it("心跳子组件独立切换为回复时恢复消息，无需父组件刷新", async () => {
  viewportHeight = 80;
  const { container } = render(<HeartbeatHistory/>);
  const message = screen.getByText('e');
  expect(message.getAttribute('aria-hidden')).toBe('true');
  container.querySelector('.buzhou-heartbeat')!.setAttribute('data-mode', 'reply');
  await waitFor(() => expect(message.hasAttribute('aria-hidden')).toBe(false));
  container.querySelector('.buzhou-heartbeat')!.setAttribute('data-mode', 'heartbeat');
  await waitFor(() => expect(message.getAttribute('aria-hidden')).toBe('true'));
});

it('search lands on its message and remains there through stream updates, resizing and pagination',()=>{
  const exit=vi.fn();
  function Found({events}:{events:TimelineEvent[]}){return <ConversationViewport events={events} targetEventId="c" onReturnToLatest={exit}>{events.map(item=><article key={item.id} data-scroll-anchor={item.id}>{item.body}</article>)}</ConversationViewport>;}
  const {rerender}=render(<Found events={initial}/>);
  const view=screen.getByRole('region',{name:'会话记录'});
  expect(view.scrollTop).toBe(176);
  fireEvent.scroll(view);const position=screen.getByText('c').getBoundingClientRect().top;
  rerender(<Found events={[event('older'),...initial,event('new')]}/>);
  expect(screen.getByText('c').getBoundingClientRect().top).toBe(position);
  viewportHeight=100;fireEvent.resize(window);
  expect(screen.getByText('c').getBoundingClientRect().top).toBe(position);
  fireEvent.click(screen.getByRole('button',{name:'新消息'}));expect(exit).toHaveBeenCalledOnce();
});

it("preserves a visible startup disclosure when prepending changes its first event ID", () => {
  function Grouped({older}: {older:boolean}) {
    return <ConversationViewport events={initial}>
      {older && <article data-scroll-anchor="old">older</article>}
      <article key={older ? "1" : "2"} data-scroll-anchor={older ? "1" : "2"} data-diagnostic-first={older ? "1" : "2"} data-diagnostic-last="9">MCP</article>
      {initial.map(item => <article key={item.id} data-scroll-anchor={item.id}>{item.body}</article>)}
    </ConversationViewport>;
  }
  const {rerender} = render(<Grouped older={false} />);
  const view = screen.getByRole("region", {name: "会话记录"});
  view.scrollTop = 10; fireEvent.scroll(view);
  rerender(<Grouped older />);
  expect(view.scrollTop).toBe(110);
});

it("renders a collapsed MCP disclosure alongside the failing service", async () => {
  const { Timeline } = await import("./App");
  const { mapEvent } = await import("./lib/api");
  const { timelineItems } = await import("./lib/timeline-items");
  const statuses = [
    { serverName: "docs", status: "starting" }, { serverName: "docs", status: "ready" },
    { serverName: "shop", status: "failed", failureReason: "reauthenticationRequired" },
  ];
  const rows = timelineItems(statuses.map((payload, seq) => mapEvent({
    eventId: String(seq), sessionSeq: seq, type: "codex.mcp_status", nativeThreadId: "thread", payload,
  })));
  const {container} = render(<Timeline events={rows} sessionId="session" provider="codex" />);
  expect(container.querySelectorAll("article")).toHaveLength(2);
  const disclosure = container.querySelector("details")!;
  expect(disclosure.open).toBe(false);
  expect(disclosure.querySelector("summary")!.textContent).toContain("MCP 连接状态 (2)");
  expect(screen.getByText("MCP 需要重新授权").closest("details")).toBeNull();
  expect(screen.getByText("shop").closest("details")).toBeNull();
  fireEvent.click(disclosure.querySelector("summary")!);
  expect(disclosure.open).toBe(true);
  expect(disclosure.textContent).toContain("docs · 已连接");
});

it("does not remeasure unchanged logs when another message streams", () => {
  const { rerender } = render(<CommandExecution output="history" />);
  const log = screen.getByRole("region", { name: "命令与输出内容" });
  const reads = vi.fn(() => 500);
  Object.defineProperty(log, "scrollHeight", { get: reads });
  for (let i = 0; i < 40; i++) rerender(<CommandExecution output="history" />);
  expect(reads).not.toHaveBeenCalled();
  rerender(<CommandExecution output="history and new data" />);
  expect(log.scrollTop).toBe(300);
});

it("触屏向上翻阅时，滚动事件到达前也不会被实时消息拉回底部", () => {
  const {rerender} = render(<History events={initial} />);
  const view = screen.getByRole("region", { name: "会话记录" });
  fireEvent.touchStart(view, {touches:[{clientY:100}]});
  fireEvent.touchMove(view, {touches:[{clientY:103}]});
  expect(screen.queryByText("回到最新")).toBeNull();
  fireEvent.touchMove(view, {touches:[{clientY:130}]});
  rerender(<History events={[...initial, event("live")]} />);
  expect(view.scrollTop).toBe(300);
  fireEvent.click(screen.getByRole("button", { name: "新消息" }));
  expect(view.scrollTop).toBe(400);
});
