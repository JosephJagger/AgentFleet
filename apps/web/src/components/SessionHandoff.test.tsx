// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { SessionHandoffDialog } from "./SessionHandoff";

const choice = (allowed: boolean) => ({ allowed, reasonCode: null, message: null });
const project = { projectId: "branch", machineId: "host", provider: "antigravity", alias: "Shopify-layout", canonicalRoot: "/worktrees/layout", repoRoot: "/Shopify", branch: "feat/layout" };
const main = { ...project, projectId: "main", canonicalRoot: "/Shopify", branch: "main" };
const baseSession = { logicalSessionId: "target", nativeThreadId: "native", machineId: "host", projectId: "branch", provider: "antigravity", title: "布局改版", executionSegmentId: "segment", threadControlVersion: 6, projectLeaseVersion: 7, reachability: "live" };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openHandoff({ claim = false, loseFirstReply = false } = {}) {
  const requests: URL[] = [];
  const commands: Array<Record<string, unknown>> = [];
  let summaryReads = 0;
  let claimed = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    const url = new URL(path, "https://fixture.test");
    requests.push(url);
    const { pathname } = url;
    const json = (body: unknown) => new Response(JSON.stringify(body));
    if (pathname.endsWith("/handoff-targets")) {
      return json({ items: [main, project], providers: ["antigravity"], nextCursor: null });
    }
    if (pathname === "/api/sessions/source/summary") {
      return json({ session: { ...baseSession, logicalSessionId: "source", projectId: "main", canonicalRoot: "/Shopify" } });
    }
    if (pathname === "/api/sessions") {
      return json({ items: url.searchParams.get("projectId") === "branch" ? [baseSession] : [] });
    }
    if (pathname.endsWith("/target/summary")) {
      summaryReads++;
      return json({ session: { ...baseSession, managed: !claim || claimed, activeTurnId: claim ? null : "turn",
        queueVersion: summaryReads + 10,
        actions: { start: choice(claimed), queue: choice(!claim), claim: choice(claim && !claimed) } } });
    }
    if (pathname.endsWith("/antigravity-settings")) return json({ supported: false, options: [], models: [], revision: 0 });
    if (pathname.endsWith("/control-lease")) return json({ leaseId: "lease", logicalSessionId: "target" });
    if (pathname.endsWith("/receipts")) {
      claimed = true;
      return json({ commands: [{ commandId: "claim", type: "thread.claim", state: "applied", outcome: "succeeded" }] });
    }
    if (pathname.endsWith("/commands")) {
      const command = JSON.parse(String(options?.body));
      commands.push(command);
      if (command.type === "thread.claim") return json({ command: { commandId: "claim", type: "thread.claim", state: "accepted" } });
      if (loseFirstReply && commands.length === 1) throw new Error("连接中断");
      return json({ command: { commandId: "send", state: "accepted" } });
    }
    throw new Error(`Unexpected request: ${pathname}`);
  }));
  const source = await api.sessionSummary("source");
  const onClose = vi.fn();
  render(<SessionHandoffDialog source={source} body="继续检查布局" onClose={onClose} />);
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByRole("option", { name: /工作树.*feat\/layout/ });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "目录" }), { target: { value: "branch" } });
  await within(dialog).findByRole("option", { name: "布局改版" });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "选择会话" }), { target: { value: "target" } });
  const send = within(dialog).getByRole<HTMLButtonElement>("button", { name: /^转交$/ });
  await waitFor(() => expect(send.disabled).toBe(false));
  expect(requests.some(url => url.pathname === "/api/sessions" && url.searchParams.get("projectId") === "branch")).toBe(true);
  return { send, requests, commands, onClose };
}

it("selects a branch and queues with the latest queue version without downloading history", async () => {
  const { send, requests, commands, onClose } = await openHandoff({ loseFirstReply: true });
  fireEvent.click(send);
  await screen.findByText("连接中断");
  fireEvent.click(send);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(commands[0]).toMatchObject({ type: "turn.queue", precondition: { expectedActiveTurnId: "turn", queueVersion: 12 } });
  expect(commands[1]).toEqual(commands[0]);
  expect(requests.filter(url => url.pathname.endsWith("/target/summary"))).toHaveLength(2);
  expect(requests.some(url => url.pathname.endsWith("/events"))).toBe(false);
});

it("checks only the claim receipt and then submits to the managed session", async () => {
  const { send, requests, commands, onClose } = await openHandoff({ claim: true });
  fireEvent.click(send);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(commands.map(command => command.type)).toEqual(["thread.claim", "turn.start"]);
  expect(requests.filter(url => url.pathname.endsWith("/receipts")).map(url => url.searchParams.getAll("id"))).toEqual([["claim"]]);
  expect(requests.some(url => url.pathname.endsWith("/events"))).toBe(false);
});

it("filters target sessions by managed and favorite status and clears stale selection", async () => {
  const requests: URL[] = [];
  const commands: Array<Record<string, unknown>> = [];
  let claimedFavorite = false;
  const allSession = { ...baseSession, logicalSessionId: "all-only", title: "未接管普通会话", managed: false, favoriteKind: null, actions: { start: choice(false), queue: choice(false), claim: choice(true) } };
  const managedSession = { ...baseSession, logicalSessionId: "managed-only", title: "已接管开发会话", managed: true, favoriteKind: null, actions: { start: choice(true), queue: choice(false), claim: choice(false) } };
  const favoriteSession = { ...baseSession, logicalSessionId: "favorite-only", title: "已收藏重构会话", managed: false, favoriteKind: "worktree", actions: { start: choice(false), queue: choice(false), claim: choice(true) } };
  const sourceSummary = { ...baseSession, logicalSessionId: "source", projectId: "main", canonicalRoot: "/Shopify" };

  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    const url = new URL(path, "https://fixture.test");
    requests.push(url);
    const { pathname } = url;
    const json = (body: unknown) => new Response(JSON.stringify(body));
    if (pathname.endsWith("/handoff-targets")) {
      return json({ items: [main, project], providers: ["antigravity"], nextCursor: null });
    }
    if (pathname === "/api/sessions/source/summary") {
      return json({ session: sourceSummary });
    }
    if (pathname === "/api/sessions") {
      if (url.searchParams.get("projectId") !== "branch") return json({ items: [] });
      if (url.searchParams.get("managed") === "true") return json({ items: [managedSession] });
      if (url.searchParams.get("favorite") === "true") return json({ items: [favoriteSession] });
      return json({ items: [allSession, managedSession, favoriteSession] });
    }
    if (pathname === "/api/sessions/all-only/summary") return json({ session: allSession });
    if (pathname === "/api/sessions/managed-only/summary") return json({ session: managedSession });
    if (pathname === "/api/sessions/favorite-only/summary") {
      return json({
        session: {
          ...favoriteSession,
          managed: claimedFavorite,
          actions: { start: choice(claimedFavorite), queue: choice(false), claim: choice(!claimedFavorite) },
        },
      });
    }
    if (pathname.endsWith("/antigravity-settings")) return json({ supported: false, options: [], models: [], revision: 0 });
    if (pathname.endsWith("/control-lease")) return json({ leaseId: "lease", logicalSessionId: "favorite-only" });
    if (pathname.endsWith("/commands")) {
      const command = JSON.parse(String(options?.body));
      commands.push(command);
      if (command.type === "thread.claim") {
        claimedFavorite = true;
        return json({ command: { commandId: "claim", type: "thread.claim", state: "applied", outcome: "succeeded" } });
      }
      return json({ command: { commandId: "send", state: "accepted" } });
    }
    throw new Error(`Unexpected request: ${pathname}`);
  }));

  const source = await api.sessionSummary("source");
  const onClose = vi.fn();
  render(<SessionHandoffDialog source={source} body="继续重构" onClose={onClose} />);
  const dialog = screen.getByRole("dialog");

  await within(dialog).findByRole("option", { name: /工作树.*feat\/layout/ });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "目录" }), { target: { value: "branch" } });
  await within(dialog).findByRole("option", { name: "未接管普通会话" });

  const filterGroup = within(dialog).getByRole("group", { name: "筛选会话状态" });
  const allBtn = within(filterGroup).getByRole("button", { name: "全部" });
  const managedBtn = within(filterGroup).getByRole("button", { name: "已接管" });
  const favoriteBtn = within(filterGroup).getByRole("button", { name: "已收藏" });

  expect(allBtn.getAttribute("aria-pressed")).toBe("true");
  expect(managedBtn.getAttribute("aria-pressed")).toBe("false");
  expect(favoriteBtn.getAttribute("aria-pressed")).toBe("false");

  const initialBranchReq = requests.filter(url => url.pathname === "/api/sessions" && url.searchParams.get("projectId") === "branch").at(-1)!;
  expect(initialBranchReq.searchParams.has("managed")).toBe(false);
  expect(initialBranchReq.searchParams.has("favorite")).toBe(false);

  const sessionSelect = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "选择会话" });
  const sendBtn = within(dialog).getByRole<HTMLButtonElement>("button", { name: /^转交$/ });
  fireEvent.change(sessionSelect, { target: { value: "all-only" } });
  await waitFor(() => expect(sendBtn.disabled).toBe(false));

  fireEvent.click(managedBtn);
  expect(managedBtn.getAttribute("aria-pressed")).toBe("true");
  expect(allBtn.getAttribute("aria-pressed")).toBe("false");
  expect(sessionSelect.value).toBe("");
  expect(sendBtn.disabled).toBe(true);

  await within(dialog).findByRole("option", { name: "已接管开发会话" });
  expect(within(dialog).queryByRole("option", { name: "未接管普通会话" })).toBeNull();
  expect(within(dialog).queryByRole("option", { name: "已收藏重构会话" })).toBeNull();
  const managedReq = requests.filter(url => url.pathname === "/api/sessions" && url.searchParams.get("projectId") === "branch").at(-1)!;
  expect(managedReq.searchParams.get("managed")).toBe("true");
  expect(managedReq.searchParams.has("favorite")).toBe(false);

  fireEvent.click(favoriteBtn);
  expect(favoriteBtn.getAttribute("aria-pressed")).toBe("true");
  expect(managedBtn.getAttribute("aria-pressed")).toBe("false");
  await within(dialog).findByRole("option", { name: "已收藏重构会话" });
  expect(within(dialog).queryByRole("option", { name: "已接管开发会话" })).toBeNull();
  const favoriteReq = requests.filter(url => url.pathname === "/api/sessions" && url.searchParams.get("projectId") === "branch").at(-1)!;
  expect(favoriteReq.searchParams.get("favorite")).toBe("true");
  expect(favoriteReq.searchParams.has("managed")).toBe(false);

  fireEvent.click(allBtn);
  expect(allBtn.getAttribute("aria-pressed")).toBe("true");
  await within(dialog).findByRole("option", { name: "未接管普通会话" });
  const resetAllReq = requests.filter(url => url.pathname === "/api/sessions" && url.searchParams.get("projectId") === "branch").at(-1)!;
  expect(resetAllReq.searchParams.has("managed")).toBe(false);
  expect(resetAllReq.searchParams.has("favorite")).toBe(false);

  fireEvent.click(favoriteBtn);
  await within(dialog).findByRole("option", { name: "已收藏重构会话" });
  fireEvent.change(sessionSelect, { target: { value: "favorite-only" } });
  await waitFor(() => expect(sendBtn.disabled).toBe(false));
  fireEvent.click(sendBtn);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(commands.map(command => command.type)).toEqual(["thread.claim", "turn.start"]);
});
