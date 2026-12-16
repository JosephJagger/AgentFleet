// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceCatalog } from "./components/WorkspaceCatalog";
import { api } from "./lib/api";
import { ApiError, type FleetSession, type Page, type Project } from "./lib/types";

vi.mock("./lib/api", () => ({ api: { projects: vi.fn(), sessions: vi.fn(), sessionSummary: vi.fn(), renameSession: vi.fn(), projectUsageSummaries: vi.fn() } }));
const project: Project = { id: "p", machineId: "m", alias: "测试项目", pathHint: "/srv/test", syncContent: true, retentionDays: 7 };
const row = (id: string) => ({ id, title: `会话 ${id}`, machineName: "主机", projectAlias: "测试项目", lastActivityAt: "2026-09-05T00:00:00Z", state: { ownership: "claimable", reachability: "live", history: "complete" } } as FleetSession);
const props = { machineId: "m", onSelect: vi.fn(), onCreate: vi.fn() };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.projectUsageSummaries).mockResolvedValue([]);
  vi.mocked(api.projects).mockResolvedValue({ items: [project], nextCursor: null });
  vi.mocked(api.sessions).mockResolvedValue({ items: [row("1")], nextCursor: null });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("收起五分钟连续对账不读目录，重开先显示缓存，再更新旧会话", async () => {
  const timestamp = (tick: number) => new Date(Date.UTC(2026, 0, 1) + tick * 30_000).toISOString();
  const catalog = (visible: boolean, tick: number) => <WorkspaceCatalog {...props} visible={visible}
    refreshKey="stable" reconciledAt={timestamp(tick)} knownSessions={[]} />;
  const view = render(catalog(true, 0));
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  const old = await screen.findByText("会话 1");
  const reads = [vi.mocked(api.projects).mock.calls.length, vi.mocked(api.sessions).mock.calls.length];
  for (let tick = 1; tick <= 11; tick++) view.rerender(catalog(false, tick));
  expect([vi.mocked(api.projects).mock.calls.length, vi.mocked(api.sessions).mock.calls.length]).toEqual(reads);

  const updated = deferred<Page<FleetSession>>();
  vi.mocked(api.sessions).mockReturnValue(updated.promise);
  view.rerender(catalog(true, 11));
  expect(screen.getByText("会话 1")).toBe(old);
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(reads[0]! + 1));
  expect(api.sessions).toHaveBeenCalledTimes(reads[1]! + 1);
  await act(async () => updated.resolve({ items: [row("新")], nextCursor: null }));
  expect(await screen.findByText("会话 新")).toBeTruthy();

  vi.mocked(api.sessions).mockResolvedValue({ items: [], nextCursor: null });
  view.rerender(catalog(true, 12));
  expect(api.sessions).toHaveBeenCalledTimes(reads[1]! + 1);
  view.rerender(catalog(true, 21));
  await waitFor(() => expect(screen.queryByText("会话 新")).toBeNull());
});

it("一次项目变化只重读对应展开目录，空闲对账或其他主机变化不重读", async () => {
  const otherProject = { ...project, id: "p2", alias: "另一个项目" };
  const projects = [project, otherProject];
  vi.mocked(api.projects).mockResolvedValue({ items: projects, nextCursor: null });
  const first = { ...row("甲"), machineId: "m", projectId: project.id };
  const second = { ...row("乙"), machineId: "m", projectId: otherProject.id };
  const remote = { ...row("丙"), machineId: "elsewhere", projectId: "remote" };
  vi.mocked(api.sessions).mockImplementation(async ({projectId}) => ({
    items: [projectId === project.id ? first : second], nextCursor: null,
  }));
  const catalog = (knownSessions: FleetSession[], second: number) => <WorkspaceCatalog {...props} refreshKey="stable"
    knownProjects={projects} knownSessions={knownSessions} reconciledAt={new Date(2026, 0, 1, 0, 0, second).toISOString()}/>;
  const view = render(catalog([first, second, remote], 0));
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  fireEvent.click(screen.getByRole("button", { name: /另一个项目.*\/srv/ }));
  await screen.findByText("会话 甲");
  await screen.findByText("会话 乙");
  vi.mocked(api.sessions).mockClear();
  vi.mocked(api.projects).mockClear();
  view.rerender(catalog([second, { ...remote, title: "其他主机已变更" }, first], 30));
  expect(api.sessions).not.toHaveBeenCalled();
  vi.mocked(api.sessions).mockResolvedValue({ items: [{ ...first, title: "改名" }], nextCursor: null });
  view.rerender(catalog([second, { ...first, title: "改名" }], 60));
  await screen.findByText("改名");
  expect(vi.mocked(api.sessions).mock.calls.map(([params]) => params.projectId)).toEqual([project.id]);
  expect(api.projects).not.toHaveBeenCalled();
});

it("只在当前主机的项目变化时重读目录", async () => {
  const remote = { ...project, id: "remote", machineId: "elsewhere" };
  const catalog = (local: Project, other: Project) => <WorkspaceCatalog {...props} refreshKey="stable" knownProjects={[local, other]} />;
  const view = render(catalog(project, remote));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(1));
  const renamed = { ...remote, alias: "其他主机新名称" };
  view.rerender(catalog(project, renamed));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(api.projects).toHaveBeenCalledTimes(1);
  view.rerender(catalog({ ...project, alias: "本机新名称" }, renamed));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(2));
  view.rerender(catalog({ ...project, machineId: "elsewhere" }, renamed));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(3));
});

it("查看全部主机时仍会响应任意主机的项目变更", async () => {
  const other = { ...project, id: "remote", machineId: "elsewhere" };
  const catalog = (alias: string) => <WorkspaceCatalog {...props} machineId={undefined} refreshKey="stable" knownProjects={[project, {...other, alias}]} />;
  const view = render(catalog("名称"));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(1));
  view.rerender(catalog("新名称"));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(2));
});

it("会话移到其他主机时仍会刷新原主机展开的项目", async () => {
  const first = { ...row("会话"), machineId: "m", projectId: project.id };
  const catalog = (session: FleetSession) => <WorkspaceCatalog {...props} refreshKey="stable" knownProjects={[project]} knownSessions={[session]} />;
  vi.mocked(api.sessions).mockResolvedValue({ items:[first], nextCursor:null });
  const view = render(catalog(first));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: /测试项目.*\/srv/ }));
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(1));
  vi.mocked(api.sessions).mockResolvedValue({ items:[], nextCursor:null });
  view.rerender(catalog({ ...first, machineId: "elsewhere", projectId: "remote" }));
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText(first.title)).toBeNull());
});

it("会话卡片显示接管状态，并在目录刷新后更新标签", async () => {
  const managed = row("已管理");
  managed.state.ownership = "agentfleet_owned";
  const hostSession = row("宿主机");
  hostSession.state.ownership = "claimable";
  vi.mocked(api.sessions).mockResolvedValue({ items: [managed, hostSession], nextCursor: null });
  const { rerender } = render(<WorkspaceCatalog {...props} refreshKey="before-claim" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));

  const managedCard = await screen.findByRole("button", { name: /^会话 已管理/ });
  const hostCard = screen.getByRole("button", { name: /^会话 宿主机/ });
  expect(within(managedCard).getByText("已接管")).toBeTruthy();
  expect(within(hostCard).getByText("未接管")).toBeTruthy();

  vi.mocked(api.sessions).mockResolvedValue({
    items: [managed, { ...hostSession, state: { ...hostSession.state, ownership: "agentfleet_owned" } }],
    nextCursor: null,
  });
  rerender(<WorkspaceCatalog {...props} refreshKey="after-claim" />);
  expect(await within(hostCard).findByText("已接管")).toBeTruthy();
  expect(within(hostCard).queryByText("未接管")).toBeNull();
});

it("从目录修改标题，以最新宿主机状态提交，等待确认后显示新名称", async () => {
  const session = row("1");
  const current = { ...session, actions: { rename: { allowed: true } } } as FleetSession;
  vi.mocked(api.sessionSummary).mockResolvedValue(current);
  render(<WorkspaceCatalog {...props} refreshKey="rename" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  fireEvent.click(await screen.findByRole("button", { name: "重命名会话 · 会话 1" }));
  fireEvent.change(screen.getByLabelText("新标题"), { target: { value: " 新标题 " } });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith(current, "新标题"));
  expect(screen.getByText("会话 1")).toBeTruthy();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it("项目列表提供独立的新项目入口", async () => {
  const onCreateProject = vi.fn();
  render(<WorkspaceCatalog {...props} refreshKey="create-project" onCreateProject={onCreateProject} />);
  fireEvent.click(screen.getByRole("button", { name: "新项目" }));
  expect(onCreateProject).toHaveBeenCalledOnce();
});

it("没有历史会话的项目也可以打开配置", async () => {
  vi.mocked(api.sessions).mockResolvedValue({ items: [], nextCursor: null });
  const onConfigureProject = vi.fn();
  render(<WorkspaceCatalog {...props} refreshKey="configure-project" onConfigureProject={onConfigureProject} />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  fireEvent.click(await screen.findByRole("button", { name: "配置项目" }));
  expect(onConfigureProject).toHaveBeenCalledTimes(1);
  expect(onConfigureProject).toHaveBeenCalledWith(project);
});

it("项目分页在左侧显示总页数并通过前后按钮翻页", async () => {
  vi.mocked(api.projects).mockImplementation(async ({ offset }) => ({
    items: [{ ...project, id: offset === 8 ? "p-9" : "p-1", alias: offset === 8 ? "第九个项目" : "第一个项目" }],
    nextCursor: offset === 32 ? null : "next",
    total: 40,
  }));
  render(<WorkspaceCatalog {...props} refreshKey="pages" />);
  await screen.findByRole("navigation", { name: "项目分页" });
  expect(screen.getByText("第 1 / 5 页")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "第 1 页" })).toBeNull();
  expect(screen.getAllByRole("button", { name: /上一页|下一页/ })).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("第九个项目");
  expect(screen.getByText("第 2 / 5 页")).toBeTruthy();
  expect(api.projects).toHaveBeenLastCalledWith({ machineId: "m", provider: "codex", offset: 8, limit: 8, groupWorktrees: true }, expect.any(AbortSignal));
});

it("后台刷新不插入加载行，保留已有项目和会话 DOM", async () => {
  const { rerender, container } = render(<WorkspaceCatalog {...props} refreshKey="1" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  const original = await screen.findByText("会话 1");
  const pending = deferred<Page<FleetSession>>();
  vi.mocked(api.sessions).mockReturnValue(pending.promise);
  rerender(<WorkspaceCatalog {...props} refreshKey="2" />);
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
  expect(container.querySelectorAll(".catalog-loading").length).toBe(0);
  expect(screen.getByText("会话 1")).toBe(original);
  await act(async () => pending.resolve({ items: [row("1")], nextCursor: null }));
  expect(screen.getByText("会话 1")).toBe(original);
});

it("后台刷新保留所有已加载页，较晚页失败也不提交半份列表", async () => {
  vi.mocked(api.sessions).mockImplementation(async ({ cursor }) => cursor ? { items: [row("31")], nextCursor: null } : { items: Array.from({ length: 30 }, (_, i) => row(String(i + 1))), nextCursor: "page-2" });
  const { rerender } = render(<WorkspaceCatalog {...props} refreshKey="1" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  await screen.findByText("会话 1");
  for (let i = 0; i < 6; i++) fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("会话 31");
  expect(vi.mocked(api.sessions).mock.calls.map(([options])=>options.cursor)).toEqual([undefined,"page-2"]);
  rerender(<WorkspaceCatalog {...props} refreshKey="2" />);
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(4));
  expect(screen.getByText("会话 31")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "加载更多会话" })).toBeNull();
  vi.mocked(api.sessions).mockImplementation(async ({ cursor }) => {
    if (cursor) throw new Error("网络暂时不可用");
    return { items: [row("new")], nextCursor: "page-2" };
  });
  rerender(<WorkspaceCatalog {...props} refreshKey="3" />);
  await screen.findByText("网络暂时不可用");
  expect(screen.queryByText("会话 1")).toBeNull();
  expect(screen.getByText("会话 31")).toBeTruthy();
  expect(screen.queryByText("会话 new")).toBeNull();
});

it("空项目后台刷新时空状态不消失", async () => {
  vi.mocked(api.projects).mockResolvedValue({ items: [], nextCursor: null });
  const { rerender, container } = render(<WorkspaceCatalog {...props} refreshKey="1" />);
  const empty = await screen.findByText(/暂无项目/);
  vi.mocked(api.projects).mockReturnValue(new Promise(() => undefined));
  rerender(<WorkspaceCatalog {...props} refreshKey="2" />);
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(2));
  expect(screen.getByText(/暂无项目/)).toBe(empty);
  expect(container.querySelector(".catalog-loading")).toBeNull();
});

it("项目刷新失败不会卸载已展开的会话", async () => {
  const { rerender } = render(<WorkspaceCatalog {...props} refreshKey="1" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  const original = await screen.findByText("会话 1");
  vi.mocked(api.projects).mockRejectedValue(new Error("项目请求失败"));
  rerender(<WorkspaceCatalog {...props} refreshKey="2" />);
  await screen.findByText("项目请求失败");
  expect(screen.getByText("会话 1")).toBe(original);
});

it("已取消的慢刷新不会覆盖最新会话", async () => {
  const { rerender } = render(<WorkspaceCatalog {...props} refreshKey="1" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  await screen.findByText("会话 1");
  const pending = deferred<Page<FleetSession>>();
  vi.mocked(api.sessions).mockReturnValueOnce(pending.promise);
  rerender(<WorkspaceCatalog {...props} refreshKey="2" />);
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
  vi.mocked(api.sessions).mockResolvedValue({ items: [row("latest")], nextCursor: null });
  rerender(<WorkspaceCatalog {...props} refreshKey="3" />);
  await screen.findByText("会话 latest");
  await act(async () => pending.resolve({ items: [row("stale")], nextCursor: null }));
  expect(screen.getByText("会话 latest")).toBeTruthy();
  expect(screen.queryByText("会话 stale")).toBeNull();
});

it("会话行在状态标签后展示独立 token 数，并区分零和未记录", async () => {
  vi.mocked(api.sessions).mockResolvedValue({ items: [{...row("used"),recordedTokens:1200},{...row("zero"),recordedTokens:0},row("missing")], nextCursor:null });
  const {container}=render(<WorkspaceCatalog {...props} refreshKey="usage" />);
  fireEvent.click(await screen.findByRole("button",{name:/测试项目.*\/srv/}));
  await screen.findByText("会话 used");
  const labels=container.querySelectorAll(".session-row__tokens");
  expect(labels).toHaveLength(3);
  expect(labels[0].getAttribute("title")).toBe("总消耗 1,200 tokens · 本周消耗 — tokens");
  expect(labels[0].previousElementSibling?.textContent).toBe("未接管");
  expect(labels[1].textContent).toBe("累计 0 · 本周 — tokens");
  expect(labels[2].textContent).toBe("累计 — · 本周 — tokens");
});

it("切换 Agent 重新加载独立项目目录", async () => {
  vi.mocked(api.projects).mockImplementation(async options => ({ items: [{...project, id: options.provider === "claude" ? "claude-p" : "codex-p", alias: options.provider === "claude" ? "Claude 项目" : "Codex 项目"}],nextCursor:null }));
  const view = render(<WorkspaceCatalog {...props} provider="codex" refreshKey="agents" />);
  await screen.findByText("Codex 项目");
  view.rerender(<WorkspaceCatalog {...props} provider="claude" refreshKey="agents" />);
  await screen.findByText("Claude 项目");
  expect(screen.queryByText("Codex 项目")).toBeNull();
  expect(api.projects).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "claude", offset: 0 }), expect.any(AbortSignal));
});

it("工作树收起和展开时均提供新会话与定时任务，并传递工作树项目", async () => {
  const child: Project = { ...project, id: "lane", alias: "测试项目-seo", pathHint: "/srv/.test.worktrees/seo", repoRoot: project.pathHint, gitBranch: "feat/seo", parentProjectId: project.id, activity: { running: 1, waiting: 0, uncertain: 0 } };
  vi.mocked(api.projects).mockResolvedValue({ items: [child, project], nextCursor: null, total: 1 });
  const onSchedule = vi.fn();
  const view = render(<WorkspaceCatalog {...props} refreshKey="tree" onSchedule={onSchedule} />);
  const parent = await screen.findByRole("button", { name: /测试项目.*\/srv/ });
  expect(screen.getByText("执行中 1")).toBeTruthy();
  expect(screen.queryByText("seo")).toBeNull();
  fireEvent.click(parent);
  fireEvent.click(screen.getByRole("button", { name: /^工作树 · 1/ }));
  const lane = screen.getByRole("button", { name: /seo.*分支：feat\/seo/ });
  expect(lane.closest(".catalog-worktrees-list")).toBeTruthy();
  expect(view.container.querySelectorAll(".workspace-catalog > .project-session-group")).toHaveLength(1);
  expect(lane.getAttribute("aria-expanded")).toBe("false");
  const worktree = lane.closest(".project-session-group")!;
  expect(worktree.querySelector(".project-usage")).toBeNull();
  expect(within(worktree as HTMLElement).queryByText("目录详情")).toBeNull();
  const more = within(worktree as HTMLElement).getByRole("button", { name: "更多" });
  fireEvent.click(more);
  expect(within(worktree as HTMLElement).getByText(child.pathHint)).toBeTruthy();
  expect(within(worktree as HTMLElement).getByRole("button", { name: "归档" })).toBeTruthy();
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "在 测试项目-seo 新建会话" }));
  expect(props.onCreate).toHaveBeenLastCalledWith(child);
  fireEvent.click(screen.getByRole("button", { name: "管理 测试项目-seo 的定时任务" }));
  expect(onSchedule).toHaveBeenLastCalledWith(child);
  expect(lane.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(lane);
  await within(worktree as HTMLElement).findByText("会话 1");
  expect(worktree.querySelector(".session-row__tokens")).toBeNull();
  expect(worktree.querySelector(".session-row__meta")).toBeNull();
  expect(view.container.querySelector(".project-usage")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "在 测试项目-seo 新建会话" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "管理 测试项目-seo 的定时任务" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "管理 测试项目 的定时任务" }));
  expect(onSchedule).toHaveBeenLastCalledWith(project);
  fireEvent.click(screen.getByRole("button", { name: /^工作树 · 1/ }));
  view.unmount();
  render(<WorkspaceCatalog {...props} refreshKey="remount" />);
  expect((await screen.findByRole("button", { name: /测试项目.*\/srv/ })).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /^工作树 · 1/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("seo")).toBeNull();
});

it("选中工作树会话展开归属位置，刷新不重新打开手动收起的工作树", async () => {
  const child: Project = { ...project, id: "lane", alias: "测试项目-seo", pathHint: "/srv/seo", repoRoot: project.pathHint, parentProjectId: project.id };
  vi.mocked(api.projects).mockResolvedValue({ items: [project, child], nextCursor: null, total: 1 });
  const selected = { ...row("selected"), machineId: "m", projectId: "lane", provider: "codex" as const };
  vi.mocked(api.sessions).mockImplementation(async ({ projectId }) => ({ items: projectId === "lane" ? [selected] : [], nextCursor: null }));
  const view = render(<WorkspaceCatalog {...props} selectedSession={selected} refreshKey="one" />);
  await screen.findByText("会话 selected");
  fireEvent.click(screen.getByRole("button", { name: /^工作树 · 1/ }));
  view.rerender(<WorkspaceCatalog {...props} selectedSession={selected} refreshKey="two" />);
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: /^工作树 · 1/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("会话 selected")).toBeNull();
  view.unmount();
  render(<WorkspaceCatalog {...props} selectedSession={selected} refreshKey="reloaded" />);
  await screen.findByRole("button", { name: /^工作树 · 1/ });
  expect(screen.getByRole("button", { name: /^工作树 · 1/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("会话 selected")).toBeNull();
});


it("主目录每页五条，支持按钮和左右滑动，并忽略纵向滚动与多指手势", async () => {
  vi.mocked(api.sessions).mockResolvedValue({ items: Array.from({ length: 12 }, (_, i) => row(String(i + 1))), nextCursor: null });
  const { container, rerender } = render(<WorkspaceCatalog {...props} refreshKey="pages" />);
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  await screen.findByText("会话 1");
  expect(container.querySelectorAll(".session-row")).toHaveLength(5);
  expect(screen.queryByText("会话 6")).toBeNull();
  expect((screen.getByRole("button", { name: "上一页" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getByText("会话 6")).toBeTruthy();
  const area = container.querySelector(".catalog-main-session-pages")!;
  const swipe = (x: number, y: number) => {
    fireEvent.touchStart(area, { touches: [{ clientX: 150, clientY: 100 }] });
    fireEvent.touchMove(area, { touches: [{ clientX: x, clientY: y }] });
    fireEvent.touchEnd(area, { changedTouches: [{ clientX: x, clientY: y }] });
  };
  swipe(50, 200);
  expect(screen.getByText("会话 6")).toBeTruthy();
  fireEvent.touchStart(area, { touches: [{ clientX: 150, clientY: 100 }, { clientX: 180, clientY: 100 }] });
  fireEvent.touchEnd(area, { changedTouches: [{ clientX: 50, clientY: 100 }] });
  expect(screen.getByText("会话 6")).toBeTruthy();
  swipe(50, 100);
  expect(screen.getByText("第 3 / 3 页")).toBeTruthy();
  expect(container.querySelectorAll(".session-row")).toHaveLength(2);
  expect((screen.getByRole("button", { name: "下一页" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("会话 11"), { detail: 1 });
  expect(props.onSelect).not.toHaveBeenCalled();
  swipe(250, 100);
  expect(screen.getByText("会话 6")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  expect(screen.getByText("会话 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  vi.mocked(api.sessions).mockResolvedValue({ items: [row("1")], nextCursor: null });
  rerender(<WorkspaceCatalog {...props} refreshKey="shrunk" />);
  await screen.findByText("会话 1");
  expect(screen.queryByRole("navigation", { name: "会话分页" })).toBeNull();
});

it("可见目录每次只查询一批项目用量摘要，后台暂停", async () => {
  const other = { ...project, id:"q", alias:"另一个项目" };
  vi.mocked(api.projects).mockResolvedValue({items:[project,other],nextCursor:null});
  const visibility = vi.spyOn(document,"visibilityState","get").mockReturnValue("visible");
  const view = render(<WorkspaceCatalog {...props} refreshKey="same" />);
  try {
    await waitFor(()=>expect(api.projectUsageSummaries).toHaveBeenCalledTimes(1));
    expect(api.projectUsageSummaries).toHaveBeenCalledWith([
      {id:"p",includeWorktrees:false},{id:"q",includeWorktrees:false},
    ],expect.any(AbortSignal));
    const signal=vi.mocked(api.projectUsageSummaries).mock.calls[0][1];
    visibility.mockReturnValue("hidden");
    fireEvent(document,new Event("visibilitychange"));
    expect(signal?.aborted).toBe(true);
    expect(api.projectUsageSummaries).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    fireEvent(document,new Event("visibilitychange"));
    await waitFor(()=>expect(api.projectUsageSummaries).toHaveBeenCalledTimes(2));
  } finally {
    view.unmount();
    visibility.mockRestore();
  }
});

it("展开时立即使用同主机同项目的摘要，并用分页结果替换；短时重开不重读", async () => {
  const known = { ...row("先显示"), provider: "codex" as const, projectId: "p", machineId: "m" };
  const response = deferred<Page<FleetSession>>();
  vi.mocked(api.sessions).mockReturnValue(response.promise);
  const view = render(<WorkspaceCatalog {...props} refreshKey="one" knownSessions={[
    known, { ...known, id: "hidden", title: "其他主机", machineId: "other" },
  ]} />);
  const heading = await screen.findByRole("button", { name: /测试项目.*\/srv/ });
  fireEvent.click(heading);
  expect(screen.getByText("会话 先显示")).toBeTruthy();
  expect(screen.queryByText("其他主机")).toBeNull();
  expect(api.sessions).toHaveBeenCalledTimes(1);
  await act(async () => response.resolve({ items: [row("完整")], nextCursor: null }));
  expect(screen.getByText("会话 完整")).toBeTruthy();
  expect(screen.queryByText("会话 先显示")).toBeNull();
  fireEvent.click(heading);
  fireEvent.click(heading);
  expect(screen.getByText("会话 完整")).toBeTruthy();
  expect(api.sessions).toHaveBeenCalledTimes(1);
  vi.mocked(api.sessions).mockResolvedValue({ items: [], nextCursor: null });
  view.rerender(<WorkspaceCatalog {...props} refreshKey="two" knownSessions={[known]} />);
  await waitFor(() => expect(screen.queryByText("会话 完整")).toBeNull());
  expect(api.sessions).toHaveBeenCalledTimes(2);
});

it("选择当前页内项目不重读分组目录，跳到页外再返回时移除额外的项目", async () => {
  const projects = Array.from({ length: 9 }, (_, i) => ({ ...project, id: String(i), alias: `项目${i}` }));
  vi.mocked(api.projects).mockImplementation(async ({includeProjectId}) => ({
    items: includeProjectId === "8" ? projects : projects.slice(0, 8), nextCursor: null, total: 9,
  }));
  const catalog = (id?: string) => <WorkspaceCatalog {...props} refreshKey="one"
    selectedSession={id === undefined ? undefined : { ...row(id), projectId: id, machineId: "m" }} />;
  const view = render(catalog());
  await screen.findByText("项目0");
  view.rerender(catalog("1"));
  await screen.findByText("会话 1");
  expect(api.projects).toHaveBeenCalledTimes(1);
  view.rerender(catalog("8"));
  await screen.findByText("项目8");
  expect(api.projects).toHaveBeenCalledTimes(2);
  view.rerender(catalog("1"));
  await waitFor(() => expect(screen.queryByText("项目8")).toBeNull());
  expect(api.projects).toHaveBeenCalledTimes(3);
});

it("会话分页或目录权限撤销时清除已有结果", async () => {
  const known = { ...row("1"), projectId: "p", machineId: "m" };
  const catalog = (key: string) => <WorkspaceCatalog {...props} refreshKey={key} knownSessions={[known]} />;
  const view = render(catalog("first"));
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(1));
  vi.mocked(api.sessions).mockRejectedValue(new ApiError("会话访问已撤销", 403));
  view.rerender(catalog("session-revoked"));
  await screen.findByText("会话访问已撤销");
  expect(screen.queryByText("会话 1")).toBeNull();
  vi.mocked(api.projects).mockRejectedValue(new ApiError("项目访问已撤销", 403));
  view.rerender(catalog("project-revoked"));
  await screen.findByText("项目访问已撤销");
  expect(screen.queryByRole("button", { name: /测试项目.*\/srv/ })).toBeNull();
});

it("首次切主机直接显示同主机的项目族，短时切回不重读目录、会话和用量", async () => {
  const other = {...project, id:"remote",machineId:"elsewhere",alias:"另一主机"};
  const tree = {...project,id:"tree",alias:"tree-branch",pathHint:"/wt/branch",repoRoot:project.pathHint};
  const pending = deferred<Page<Project>>();
  vi.mocked(api.projects).mockImplementation(async options => options.machineId === "m" ? pending.promise : { items:[other], nextCursor:null });
  const renderHost = (machineId:string) => <WorkspaceCatalog {...props} machineId={machineId} refreshKey="1" knownProjects={[project, tree, other]} />;
  const view = render(renderHost("m"));
  expect(screen.getByText("测试项目")).toBeTruthy();
  expect(screen.getByText("工作树 · 1")).toBeTruthy();
  expect(screen.queryByText("另一主机")).toBeNull();
  expect(api.projectUsageSummaries).not.toHaveBeenCalled();
  await act(async () => pending.resolve({items:[project,{...tree,parentProjectId:project.id}],nextCursor:null,total:1}));
  fireEvent.click(screen.getByRole("button", {name:/测试项目.*\/srv/}));
  await screen.findByText("会话 1");
  view.rerender(renderHost("elsewhere"));
  await waitFor(() => expect(api.projectUsageSummaries).toHaveBeenCalledTimes(2));
  const reads = [api.projects,api.sessions,api.projectUsageSummaries].map(f=>vi.mocked(f).mock.calls.length);
  view.rerender(renderHost("m"));
  expect(await screen.findByText("会话 1")).toBeTruthy();
  await act(async()=>{ await new Promise(resolve=>setTimeout(resolve,25)); });
  expect([api.projects,api.sessions,api.projectUsageSummaries].map(f=>vi.mocked(f).mock.calls.length)).toEqual(reads);
});

it("切主机或首次挂载时若已有预览项目与选中工作树会话，首帧即展开对应项目与工作树且不插加载行", async () => {
  const tree = { ...project, id: "tree", alias: "tree-branch", pathHint: "/wt/branch", repoRoot: project.pathHint };
  const selected = { ...row("wt-active"), provider: "codex" as const, projectId: tree.id, machineId: "m" };
  const pendingProjects = deferred<Page<Project>>();
  const pendingSessions = deferred<Page<FleetSession>>();
  vi.mocked(api.projects).mockReturnValue(pendingProjects.promise);
  vi.mocked(api.sessions).mockImplementation(async ({ projectId }) =>
    projectId === tree.id ? pendingSessions.promise : { items: [], nextCursor: null },
  );

  const view = render(
    <WorkspaceCatalog
      {...props}
      refreshKey="host-switch"
      knownProjects={[project, tree]}
      knownSessions={[selected]}
      selectedSession={selected}
    />,
  );

  expect(view.container.querySelector(".catalog-loading")).toBeNull();
  expect(screen.getByRole("button", { name: /^工作树 · 1/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /tree-branch.*分支/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("会话 wt-active")).toBeTruthy();
  expect(api.sessions).not.toHaveBeenCalled();

  await act(async () => pendingProjects.resolve({ items: [project, { ...tree, parentProjectId: project.id }], nextCursor: null, total: 1 }));
  await waitFor(() => expect(api.sessions).toHaveBeenCalledWith({ projectId: tree.id, limit: 30 }, expect.any(AbortSignal)));
  expect(screen.getByText("会话 wt-active")).toBeTruthy();
  await act(async () => pendingSessions.resolve({ items: [selected, row("older")], nextCursor: null }));
  expect(screen.getByText("会话 older")).toBeTruthy();
});

it("任务开始、等待审批和分支状态变化使用仪表盘数据，不重读项目分页", async () => {
  const lane = { ...project, id: "lane", alias: "测试项目-dev", pathHint: "/srv/test-dev", repoRoot: project.pathHint,
    parentProjectId: project.id, gitBranch: "before", activity: { running: 0, waiting: 0, uncertain: 1 } };
  vi.mocked(api.projects).mockResolvedValue({ items: [project, lane], nextCursor: null, total: 1 });
  const session = { ...row("task"), machineId: "m", projectId: "lane" };
  const running: FleetSession = { ...session, state: { ...session.state, currentTurn: "in_progress", waitReason: "none" } };
  const catalog = (sessions: FleetSession[], gitBranch: string) => <WorkspaceCatalog {...props} refreshKey="steady"
    knownProjects={[project,{...lane, gitBranch, gitDirty: gitBranch !== "before"}]} knownSessions={sessions} activitySessions={sessions} />;
  const view = render(catalog([], "before"));
  await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(1));
  fireEvent.click(await screen.findByRole("button", { name: /测试项目.*\/srv/ }));
  fireEvent.click(screen.getByRole("button", { name: /^工作树 · 1/ }));
  view.rerender(catalog([running], "after"));
  expect(screen.getByRole("button", {name: /dev.*分支：after.*执行中 1/})).toBeTruthy();
  view.rerender(catalog([{...running, state: {...running.state, waitReason:"approval"}}], "after"));
  expect(screen.getByRole("button", {name: /dev.*等待确认 1.*待核验 1/})).toBeTruthy();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(api.projects).toHaveBeenCalledTimes(1);
});
