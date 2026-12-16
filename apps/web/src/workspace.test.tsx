// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { ApprovalsView, SessionInspector } from "./App";
import { OperationReceipts, receiptStatus } from "./components/OperationReceipts";
import { RuntimeSettingsShortcut } from "./components/RuntimeSettingsShortcut";
import { api, subscribeToFleet } from "./lib/api";
import { draftKey } from "./lib/session-workspace";
import { setTheme } from "./lib/theme";
import { setLocale } from "./i18n";
import { ApiError } from "./lib/types";
import type { Approval, CommandReceipt, Dashboard, FleetSession, SessionDetail } from "./lib/types";

vi.mock("./lib/api", async importOriginal => ({
  versionAtLeast: (await importOriginal<typeof import("./lib/api")>()).versionAtLeast,
  api: { swarmBoard:vi.fn(), conclusions:vi.fn(), antigravityPreferences:vi.fn(),devinPreferences:vi.fn(),saveAntigravityPreferences:vi.fn(),directoryReminderSettings:vi.fn(), managedReleases:vi.fn(), dismissPendingCommit:vi.fn(), decideApproval:vi.fn(), createSession:vi.fn(),saveClaudePreferences:vi.fn(),saveGrokPreferences:vi.fn(),saveRuntimePreferences:vi.fn(), claudePreferences:vi.fn().mockResolvedValue({settings:null,revision:0}), grokPreferences:vi.fn(), sessionProgress:vi.fn().mockResolvedValue(undefined), writingPreferences:vi.fn(),saveWritingPreferences:vi.fn(),writingNLP: vi.fn(), command: vi.fn(), commandReceipts: vi.fn(), permissions: vi.fn(), dashboard: vi.fn(), requestLoginCode: vi.fn(), verifyLoginCode: vi.fn(), clientSessions: vi.fn(), session: vi.fn(), projects: vi.fn(), sessions: vi.fn(), release: vi.fn(), hostOperations: vi.fn(), codexPreferences: vi.fn(), machineCodexPreferences: vi.fn(), usage:vi.fn(), refreshQuota:vi.fn(), createSessionReference:vi.fn(), sessionReferenceIdentity:vi.fn(), sessionReference:vi.fn(), cancelSessionReference:vi.fn() },
  subscribeToFleet: vi.fn(() => Object.assign(() => undefined, {syncSubscriptions: vi.fn()})),
}));

function session(id: string, machineId: string): FleetSession {
  return { id, title: `会话${id}`, machineId, machineName: `主机${machineId}`, projectId: `project-${machineId}`, projectAlias: `项目${machineId}`, nativeThreadId: id,
    historyMode: "legacy", state: { ownership: "agentfleet_owned", threadRuntime: "idle", currentTurn: "none", waitReason: "none", reachability: "live", history: "complete", unknownFreeze: false },
    lastActivityAt: "2026-09-05T00:00:00Z", sessionSeq: 1, projectionEpoch: 1, contentEpoch: 1, executionSegmentId: id,
    threadControlVersion: 1, turnControlVersion: 1, projectLeaseVersion: 1, controlLeaseVersion: 0, queueVersion: 0 };
}
const sessions = [session("A", "1"), session("B", "2")];
function detail(id: string): SessionDetail { return { session: sessions.find((item) => item.id === id)!, writable: true, events: [], queue: [], commands: [] }; }
function dashboard(): Dashboard {
  return { user: { id: "user-1", email: "a@example.com", displayName: "A", clientSessionId: "browser" },
    machines: ["1", "2"].map((id) => ({ id, name: `主机${id}`, hostname: `host-${id}`, os: "Linux", arch: "x64", identity: "paired", reachability: "live", compatibility: "compatible", capacity: "idle", credentialProtectionLevel: "software_protected", agentVersion: "0.16.2", codexVersion: "0.153.2", projects: [{ id: `project-${id}`, machineId: id, alias: `项目${id}`, pathHint: `/srv/${id}`, syncContent: true, retentionDays: 7 }] })), sessions,
    pendingApprovals: [], stats: { liveMachines: 2, runningTurns: 0, approvals: 0 }, serverTime: "2026-09-05T00:00:00Z", compatibilityProfile: { profileVersion: "1", validationStatus: "verified", protocol: "v2", minimumCodexVersion: "0.153.2", managedCodexVersion: "0.153.2", schemaHash: "hash", lastValidatedAt: "2026-09-05T00:00:00Z", upgradePolicy: "when-promoted" } };
}
const noop = async () => undefined;
it("同一条图文消息的 started/completed 合并为一个气泡，真实重复发送仍保留", () => {
  const props = inspectorProps("A");
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  const start = { id: "started", type: "item.started", sessionSeq: 1, occurredAt: "2026-09-07T00:00:00Z", nativeThreadId: "thread", nativeTurnId: "turn", nativeItemId: "item", actor: "user" as const, body: "这是什么图片", images: [image] };
  const view = render(<SessionInspector {...props} detail={{ ...props.detail, events: [start] }} />);
  const bubble = screen.getByText("这是什么图片").closest("article");
  const completed = { ...start, id: "completed", type: "item.completed", sessionSeq: 2 };
  view.rerender(<SessionInspector {...props} detail={{ ...props.detail, events: [start, completed] }} />);
  expect(screen.getAllByText("这是什么图片")).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "查看图片 1" })).toHaveLength(1);
  expect(screen.queryByRole("img", { name: "图片 1" })).toBeNull();
  expect(screen.getByText("这是什么图片").closest("article")).toBe(bubble);
  view.rerender(<SessionInspector {...props} detail={{ ...props.detail, events: [start, completed, { ...completed, id: "next", nativeTurnId: "second-turn", sessionSeq: 3 }] }} />);
  expect(screen.getAllByText("这是什么图片")).toHaveLength(2);
});
it("Antigravity sends with the saved model after the user resolves an unsaved model change",async()=>{
 const props=inspectorProps("A");
 const model='gemini-pro-orchestrator-neon';
 const options=[{id:'model',name:'Model',current:'carbon',values:[{value:'carbon',name:'Carbon'},{value:model,name:'Orchestrator (Neon)'}]}];
 const data={settings:{options:{model:'carbon',mode:'auto'}},revision:1,options,models:[],supported:true,observedAt:null};
 vi.mocked(api.antigravityPreferences).mockResolvedValue(data);
 vi.mocked(api.saveAntigravityPreferences).mockResolvedValue({...data,revision:2,settings:{options:{model,mode:'auto'}}});
 const onSend=vi.fn(noop);
 const view=render(<SessionInspector {...props} detail={{...props.detail,session:{...props.detail.session,provider:'antigravity'}}} onSend={onSend}/>);
 // Settings stay mounted when the sheet closes. A draft there must protect every submit path.
 const picker=await waitFor(()=>{const el=view.container.querySelector<HTMLSelectElement>('select[aria-label="模型"]');expect(el).toBeTruthy();return el!;});
 fireEvent.change(picker,{target:{value:model}});
 const prompt=view.container.querySelector<HTMLTextAreaElement>('textarea.composer-input')??screen.getByRole('textbox',{name:/Antigravity/}) as HTMLTextAreaElement;
 fireEvent.change(prompt,{target:{value:'review'}});
 const send=screen.getByRole('button',{name:'发送'}) as HTMLButtonElement;
 expect(send.disabled).toBe(true);fireEvent.submit(send.form!);expect(onSend).not.toHaveBeenCalled();
 const save=view.container.querySelector<HTMLButtonElement>('.codex-settings-panel .claude-settings-footer button.button--primary')!;
 fireEvent.click(save);
 await waitFor(()=>expect(send.disabled).toBe(false));
 expect(api.saveAntigravityPreferences).toHaveBeenCalledWith('A',{settings:{options:{model,mode:'auto'}},revision:1});
 fireEvent.click(send);await waitFor(()=>expect(onSend).toHaveBeenCalledTimes(1));
});

it("Antigravity appends a screenshot on an updated connector and explains the old connector limit",async()=>{
 const props=inspectorProps("A");
 const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
 localStorage.setItem("agentfleet.images:user-1:A",JSON.stringify([png]));
 vi.mocked(api.antigravityPreferences).mockResolvedValue({settings:null,revision:0,options:[],models:[],supported:true,observedAt:null});
 const running:SessionDetail={...props.detail,session:{...props.detail.session,provider:"antigravity",imageInputSupported:true,
   activeTurnId:"turn-1",actions:{steer:{allowed:true,reasonCode:null,message:null}},state:{...props.detail.session.state,currentTurn:"in_progress",threadRuntime:"active"}}};
 const steer=vi.fn(noop);
 const renderHost=(agentVersion:string)=><SessionInspector {...props} detail={running} onSteer={steer} machine={{...dashboard().machines[0]!,agentVersion}}/>;
 const view=render(renderHost("0.30.194"));
 const append=screen.getByRole("button",{name:"追加本轮"}) as HTMLButtonElement;
 expect(append.disabled).toBe(true);
 expect(screen.getAllByText(/带图追加需要更新主机连接服务/).length).toBeGreaterThan(0);
 view.rerender(renderHost("0.30.195"));
 const input=screen.getByRole("textbox",{name:/Antigravity/});
 fireEvent.change(input,{target:{value:"商品页也出现LCP问题"}});
 expect(append.disabled).toBe(false);
 fireEvent.click(append);
 await waitFor(()=>expect(steer).toHaveBeenCalledWith("商品页也出现LCP问题",[png]));
});

it("图片消息可单独发送，失败保留图片，成功后清空；历史图片按需加载", async () => {
  const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  localStorage.setItem("agentfleet.images:user-1:A",JSON.stringify([png]));
  const props=inspectorProps("A");props.detail={...props.detail,session:{...props.detail.session,imageInputSupported:true},events:[{id:"image",type:"message",occurredAt:"2026-09-07T00:00:00Z",sessionSeq:1,images:[png]}]};
  const onSend=vi.fn().mockRejectedValueOnce(new Error("发送失败，请重试")).mockResolvedValueOnce(undefined);
  render(<SessionInspector {...props} onSend={onSend}/>);
  expect(screen.getAllByRole("img",{name:"图片 1"})).toHaveLength(1);
  fireEvent.click(screen.getByRole("button",{name:"发送"}));await waitFor(()=>expect(screen.getByText("发送失败，请重试")).toBeTruthy());
  expect(localStorage.getItem("agentfleet.images:user-1:A")).toContain(png);
  fireEvent.click(screen.getByRole("button",{name:"发送"}));await waitFor(()=>expect(localStorage.getItem("agentfleet.images:user-1:A")).toBeNull());
  expect(onSend).toHaveBeenLastCalledWith("",undefined,[png]);
});
it("同账号另一个浏览器的租约不阻止发送，也不展示手动控制权按钮", () => {
  const props = inspectorProps("A");
  props.detail = { ...props.detail, releaseManagementSupported: true, session: { ...props.detail.session,
    controlLease: { id: "shared", logicalSessionId: "A", holderClientSessionId: "another-browser", version: 1,
      expiresAt: new Date(Date.now() + 45_000).toISOString(), isMine: true } } };
  render(<SessionInspector {...props} />);
  expect(screen.queryByRole("button", { name: /取得控制权|释放控制权/ })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "发送给 Codex 的消息" }), { target: { value: "继续任务" } });
  expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
});
it("Codex uses the send-mode selector without a duplicate plan toggle", () => {
  const props=inspectorProps("A");
  props.detail={...props.detail,session:{...props.detail.session,collaborationModes:["default","plan"]}};
  const view=render(<SessionInspector {...props}/>);
  fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
  expect(screen.queryByRole("button",{name:/计划模式.*先分析并制定计划/})).toBeNull();
  expect(screen.getByRole("combobox",{name:"切换协作模式"}).closest(".composer-add-popover")).toBeTruthy();
  expect(view.container.querySelector(".runtime-settings-bar select")).toBeNull();
});
it("会话核验期间保留禁用的追加入口，草稿保留", () => {
  const props = inspectorProps("A");
  props.detail = { ...props.detail, session: { ...props.detail.session,
    activeTurnId: "turn-1", state: { ...props.detail.session.state, currentTurn: "in_progress", threadRuntime: "active", reachability: "reconciling" },
  } };
  render(<SessionInspector {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "发送给 Codex 的消息" }), { target: { value: "稍后追加" } });
  expect(screen.getByRole("button", { name: "追加本轮" }).hasAttribute("disabled")).toBe(true);
  expect((screen.getByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement).value).toBe("稍后追加");
});
it("当前任务没有明确模式回执时不会显示默认模式", () => {
  const observed = { accepted: { model: "test-model", effort: "medium", acceptedAt: "2026-09-16T00:00:00Z", nativeTurnId: "turn-1" } };
  const props = { sessionId: "A", summary: { sessionId: "A", loaded: true, changed: false, settings: { model: "test-model", effort: "medium" } }, observed, running: true, activeTurnId: "turn-1", onOpen: vi.fn() };
  const view = render(<RuntimeSettingsShortcut {...props} />);
  expect(screen.getByText(/模式未确认/)).toBeTruthy();
  expect(screen.queryByText(/默认模式/)).toBeNull();
  view.rerender(<RuntimeSettingsShortcut {...props} observed={{ accepted: { ...observed.accepted, mode: "default" } }} />);
  expect(screen.getByText(/普通执行/)).toBeTruthy();
});
it("输入 @ 可按插件名部分匹配并将整个插件加入本次发送", async () => {
  const props = inspectorProps("A");
  props.detail = { ...props.detail, session: { ...props.detail.session, plugins: [
    { pluginId: "shopify@openai-curated-remote", pluginName: "Shopify" },
    { pluginId: "github", pluginName: "GitHub" },
  ] } };
  const send = vi.fn(noop);
  render(<SessionInspector {...props} onSend={send} />);
  const prompt = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
  fireEvent.change(prompt, { target: { value: "@shop" } });
  const choices = await screen.findByRole("listbox", { name: "插件" });
  expect(within(choices).getByRole("option", { name: /Shopify/ })).toBeTruthy();
  expect(within(choices).queryByText(/GitHub/)).toBeNull();
  fireEvent.keyDown(prompt, { key: "Enter" });
  expect((prompt as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByText("Shopify", { selector: ".attachment-chip span" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(send).toHaveBeenCalledWith("", undefined, undefined, { plugins: [{ pluginId: "shopify@openai-curated-remote", pluginName: "Shopify" }] }));
});
it("移动端选择插件或计划模式后立即收起添加菜单", () => {
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({ matches: true } as MediaQueryList);
  try {
    const props = inspectorProps("A");
    props.detail = { ...props.detail, session: { ...props.detail.session,
      collaborationModes: ["default", "plan"],
      plugins: [{ pluginId: "shopify", pluginName: "Shopify" }],
      runtimeSettings: { observed: { model: "test-model", effort: "medium", observedAt: "2026-09-16T00:00:00Z" } },
    } };
    const view = render(<SessionInspector {...props} />);
    const menu = view.container.querySelector(".composer-add-menu") as HTMLDetailsElement;
    fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
    expect(menu.open).toBe(true);
    fireEvent.click(view.container.querySelector(".composer-add-popover__close")!);
    expect(menu.open).toBe(false);
    fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
    fireEvent.click(screen.getByRole("button", { name: "Shopify" }));
    expect(menu.open).toBe(false);
    expect(screen.getByText("Shopify", { selector: ".attachment-chip span" })).toBeTruthy();
    fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
    expect(screen.queryByRole("button", { name: /计划模式.*先分析并制定计划/ })).toBeNull();
  } finally { window.matchMedia = original; }
});
function inspectorProps(id: string) { return { detail: detail(id), loading: false, draftOwner: "user-1", onRefresh: noop, onClaim: noop, onContinueManaged: noop, onReleaseManagement: noop, onSend: noop, onQueue: noop, onSteer: noop, onCancelQueued: noop, onCancel: noop, onApproval: noop }; }

beforeEach(() => {
  vi.mocked(api.directoryReminderSettings).mockResolvedValue({disabled:[]});
  // jsdom lacks dialog methods; every case must work without an earlier test.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.mocked(api.claudePreferences).mockResolvedValue({settings:null,revision:0});
  vi.mocked(api.saveClaudePreferences).mockImplementation(async(_id,body)=>({settings:body.settings,revision:body.revision+1}));
  vi.mocked(api.grokPreferences).mockResolvedValue({settings:null,revision:0,options:[]});
  const defaults={terms:true,suggestions:true,nlp:true,learning:true};
  const overrides:Record<string,Partial<typeof defaults>>={};
  const state=(id?:string)=>({defaults:{...defaults},overrides:id?overrides[id]??null:null,effective:{...defaults,...(id?overrides[id]:{})}});
  vi.mocked(api.writingPreferences).mockImplementation(async id=>state(id));
  vi.mocked(api.saveWritingPreferences).mockImplementation(async(settings,id)=>{
    if(id) {if(settings===null)delete overrides[id];else overrides[id]={...overrides[id],...settings};}
    else Object.assign(defaults,settings);
    return state(id);
  });
  localStorage.clear(); sessionStorage.clear(); history.replaceState(null, "", "/");
  vi.mocked(api.dashboard).mockResolvedValue(dashboard());
  vi.mocked(api.permissions).mockResolvedValue({ profile: "project", source: "default", supported: true, preferences: { machine: { profile: null, revision: 0 }, project: { profile: null, revision: 0 }, session: { profile: null, revision: 0 } } });
  vi.mocked(api.clientSessions).mockResolvedValue({ sessions: [] });
  vi.mocked(api.session).mockImplementation(async (id) => detail(id));
  vi.mocked(api.commandReceipts).mockResolvedValue([]);
  vi.mocked(api.release).mockRejectedValue(new Error("测试不读取发布信息"));
  vi.mocked(api.hostOperations).mockResolvedValue([]);
  vi.mocked(api.managedReleases).mockResolvedValue({configured:false,channels:[]});
  vi.mocked(api.machineCodexPreferences).mockRejectedValue(new Error("未提供模型目录"));
  vi.mocked(api.projects).mockImplementation(async ({ machineId }) => ({ items: dashboard().machines.find((machine) => machine.id === machineId)?.projects ?? [], nextCursor: null }));
  vi.mocked(api.sessions).mockImplementation(async ({ projectId }) => ({ items: sessions.filter((session) => session.projectId === projectId), nextCursor: null }));
  vi.mocked(api.usage).mockResolvedValue({scope:"machine",recorded:null,quotaCycle:null,observedSessions:0,totalSessions:0,firstObservedAt:null,lastObservedAt:null,coverage:"observed-only",discontinuities:0,last:null,nativeTotal:null,modelContextWindow:null,topWeeklyProjects:null,topWeeklySessions:null,topProjects:[],topSessions:[],accounts:[],projects:[],sessions:[]});
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe("会话工作区", () => {
  it("发送时立即显示正文，控制面接单后清空草稿，原生消息同步后只显示一次", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    const prompt = await screen.findByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement;
    const stream = screen.getByRole("region", { name: "会话记录" });
    let receiveHistory!: (snapshot: SessionDetail) => void;
    let acceptSend!: () => void;
    let accepted!: CommandReceipt;
    const startedAt = "2026-09-05T00:00:00Z";
    vi.mocked(api.session).mockImplementation(() => new Promise(resolve => { receiveHistory = resolve; }));
    vi.mocked(api.command).mockImplementation((_id, input) => new Promise(resolve => {
      accepted = { id: "accepted-send", type: "turn.start", state: "accepted", outcome: "pending", clientMutationId: input.clientMutationId, createdAt: startedAt };
      acceptSend = () => resolve({ command: accepted });
    }));
    fireEvent.change(prompt, { target: { value: "开始任务" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(within(stream).getByText("开始任务")).toBeTruthy();
    expect(within(stream).getByRole("status").textContent).toBe("正在发送");
    expect(prompt.value).toBe("开始任务");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(api.command).toHaveBeenCalledTimes(1);

    await act(async () => { acceptSend(); });
    expect(prompt.value).toBe("");
    expect(within(stream).getByRole("status").textContent).toBe("等待主机");
    expect(api.session).toHaveBeenCalledTimes(2);
    expect(api.dashboard).toHaveBeenCalledTimes(1);
    fireEvent.change(prompt, { target: { value: "下一条草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(api.command).toHaveBeenCalledTimes(1);

    const userMessage = { id: "message-id", type: "item.started", itemType: "userMessage", actor: "user", body: "开始任务", nativeThreadId: "thread", nativeTurnId: "turn", nativeItemId: "item", sessionSeq: 2, occurredAt: startedAt } as const;
    await act(async () => {
      receiveHistory({ ...detail("A"), events: [userMessage], commands: [{ ...accepted, state: "applied", outcome: "succeeded", nativeTurnId: "turn" }] });
    });
    expect(within(stream).getAllByText("开始任务")).toHaveLength(1);
    expect(within(stream).queryByRole("status")).toBeNull();
    expect(prompt.value).toBe("下一条草稿");
  });

  it("新会话创建成功后关闭窗口并读取详情，不等概览刷新", async () => {
    render(<App />);
    await screen.findByText("选择一个会话");
    vi.mocked(api.createSession).mockResolvedValue({ session: sessions[0] });
    vi.mocked(api.dashboard).mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getAllByRole("button", { name: "新会话" })[0]);
    const dialog = screen.getByRole("dialog", { name: "创建会话" });
    fireEvent.change(within(dialog).getByLabelText("会话名称"), { target: { value: "新任务" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建会话" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "创建会话" })).toBeNull());
    expect(api.createSession).toHaveBeenCalledWith("1", "project-1", "新任务");
    await screen.findByRole("heading", { name: "会话A" });
    expect(location.pathname).toBe("/sessions/A");
  });

  it("顶部智能体仅筛选切换列表，保留会话、草稿和滚动位置，点选会话才跳转", async () => {
    const claude = {...session("C", "1"), provider: "claude" as const};
    const data = dashboard();
    data.machines[0].agentRuntimes = {claude: {installed: true, version: "2.1.296"}};
    data.sessions = [...data.sessions, claude];
    vi.mocked(api.dashboard).mockResolvedValue(data);
    vi.mocked(api.session).mockImplementation(async id => id === "C" ? {...detail("A"), session: claude} : detail(id));
    history.replaceState(null, "", "/sessions/A");
    render(<App/>);
    const input = await screen.findByRole("textbox", {name: "发送给 Codex 的消息"});
    fireEvent.change(input, {target: {value: "不要丢失的草稿"}});
    const toolbar = document.querySelector<HTMLElement>(".host-agent-toolbar")!;
    const choose = (name: RegExp) => {
      fireEvent.click(within(toolbar).getByRole("button", {name: "选择 Agent"}));
      fireEvent.click(screen.getByRole("menuitemradio", {name}));
    };
    const historyPane = screen.getByRole("region", {name: "会话记录"});
    historyPane.scrollTop = 120;
    choose(/^Claude Code/);
    expect(location.pathname).toBe("/sessions/A");
    expect(screen.getByRole("textbox", {name: "发送给 Codex 的消息"})).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("不要丢失的草稿");
    expect(historyPane.scrollTop).toBe(120);
    fireEvent.click(within(toolbar).getByRole("button", {name: "切换会话"}));
    const picker = document.getElementById("buzhou-session-picker")!;
    expect(within(picker).queryByRole("heading", {name: "Codex"})).toBeNull();
    expect(within(picker).getByRole("heading", {name: "Claude Code"})).toBeTruthy();
    choose(/^全部/);
    expect(location.pathname).toBe("/sessions/A");
    expect(within(picker).getByRole("heading", {name: "Codex"})).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("不要丢失的草稿");
    fireEvent.click(within(picker).getByRole("button", {name: /^会话C/}));
    await waitFor(() => expect(location.pathname).toBe("/sessions/C"));
  });

  it.each([["accepted", "pending"], ["unknown", "unknown"]])("连续相同的未决回执 %s 只查对应命令，状态变化后同步会话一次", async (state, outcome) => {
    vi.useFakeTimers();
    try {
      history.replaceState(null, "", "/sessions/A");
      const pending = {id:"turn-1", type:"turn.start", state, outcome, createdAt:"2026-09-07T17:48:44Z"};
      const past = {...pending, id:"old", state:"applied", outcome:"succeeded"};
      const completed = {...past, id:pending.id, updatedAt:"2026-09-07T17:48:45Z"};
      let snapshot = {...detail("A"), commands:[pending, past]};
      vi.mocked(api.session).mockImplementation(async () => snapshot);
      vi.mocked(api.commandReceipts).mockResolvedValue([{...pending}]);
      await act(async () => {render(<App />);});
      await act(async () => {await vi.advanceTimersByTimeAsync(9_000);});
      expect(api.commandReceipts).toHaveBeenCalledTimes(4);
      expect(vi.mocked(api.commandReceipts).mock.calls.every(([id, ids]) => id === "A" && ids.length === 1 && ids[0] === pending.id)).toBe(true);
      expect(api.session).toHaveBeenCalledTimes(1);
      snapshot = {...snapshot, commands:[completed, past]};
      vi.mocked(api.commandReceipts).mockResolvedValue([completed]);
      await act(async () => {await vi.advanceTimersByTimeAsync(3_000);});
      await act(async () => {await vi.advanceTimersByTimeAsync(6_000);});
      expect(api.commandReceipts).toHaveBeenCalledTimes(5);
      expect(api.session).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("等待主机")).toBeNull();
      expect(api.command).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("历史请求未完成时回执仍可结束等待，晚到的旧详情不会恢复转圈", async () => {
    history.replaceState(null, "", "/sessions/A");
    const pending = { id: "send-1", type: "turn.start", state: "accepted", outcome: "pending", createdAt: "2026-09-07T17:48:44Z", updatedAt: "2026-09-07T17:48:44Z" };
    const completed = { ...pending, state: "applied", outcome: "succeeded", updatedAt: "2026-09-07T17:48:45Z" };
    const snapshot = { ...detail("A"), commands: [pending] };
    let finishHistory!: (value: SessionDetail) => void;
    let finishReceipt!: (value: typeof completed[]) => void;
    vi.mocked(api.session).mockResolvedValueOnce(snapshot).mockImplementationOnce(() => new Promise(resolve => { finishHistory = resolve; })).mockResolvedValue({ ...snapshot, commands: [completed] });
    vi.mocked(api.commandReceipts).mockImplementationOnce(() => new Promise(resolve => { finishReceipt = resolve; }));
    render(<App />);
    await screen.findByText("等待主机");
    fireEvent.focus(window);
    await waitFor(() => expect(api.session).toHaveBeenCalledTimes(2));
    const slowSignal = vi.mocked(api.session).mock.calls[1][1]!;
    for (let index = 0; index < 5; index++) fireEvent.focus(window);
    expect(slowSignal.aborted).toBe(false);
    expect(api.session).toHaveBeenCalledTimes(2);
    await act(async () => { finishReceipt([completed]); });
    await waitFor(() => expect(screen.queryByText("等待主机")).toBeNull());
    expect(screen.getByText("主机已确认")).toBeTruthy();
    await act(async () => { finishHistory(snapshot); });
    await waitFor(() => expect(api.session).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("等待主机")).toBeNull();
    expect(api.command).not.toHaveBeenCalled();
  });
  it("旧接管失败可重新请求，处理中禁止连点，再次失败后刷新仍能重试", async () => {
    history.replaceState(null, "", "/sessions/A");
    const failed = { id: "claim-old", clientMutationId: "old-mutation", type: "thread.claim", state: "applied", outcome: "failed", createdAt: "2026-09-07T11:53:37Z", message: "active writer" };
    let current: SessionDetail = { ...detail("A"), writable: false, session: { ...sessions[0], state: { ...sessions[0].state, ownership: "claimable" } }, commands: [failed] };
    const signature = JSON.stringify({ type: "thread.claim", payload: {}, precondition: { nativeThreadId: "A", threadControlVersion: 1, expectedActiveTurnId: null, projectLeaseVersion: 1 } });
    sessionStorage.setItem("agentfleet.mutation:user-1:A", JSON.stringify({ signature, id: "old-mutation" }));
    vi.mocked(api.session).mockImplementation(async () => current);
    vi.mocked(api.command).mockImplementation(async (_id, input) => {
      const command = { ...failed, id: "claim-new", clientMutationId: input.clientMutationId, state: "accepted", outcome: "pending", message: null };
      current = { ...current, commands: [command, failed] };
      return { command };
    });
    const view = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "接管并同步" }));
    await waitFor(() => expect(api.command).toHaveBeenCalledTimes(1));
    const firstId = vi.mocked(api.command).mock.calls[0][1].clientMutationId;
    expect(firstId).not.toBe("old-mutation");
    await waitFor(() => expect((screen.getByRole("button", { name: "接管并同步" }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "接管并同步" }));
    expect(api.command).toHaveBeenCalledTimes(1);
    current = { ...current, commands: [{ ...failed, id: "claim-new", clientMutationId: firstId }, failed] };
    view.unmount();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "接管并同步" }));
    await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.command).mock.calls[1][1].clientMutationId).not.toBe(firstId);
  });
  it("状态放在标题行、同步详情移入配置，发送与快捷键提示位于输入框内部", () => {
    render(<SessionInspector {...inspectorProps("A")} />);
    const title = screen.getByRole("heading", { name: "会话A" });
    const titleRow = title.closest(".inspector-head--compact")!;
    expect(within(titleRow as HTMLElement).getByText("空闲")).toBeTruthy();
    expect(within(titleRow as HTMLElement).getByText("完整历史")).toBeTruthy();
    expect(within(titleRow as HTMLElement).queryByText("同步详情")).toBeNull();
    expect(screen.getByText("同步详情").closest("dialog")?.getAttribute("aria-label")).toBe("会话配置");
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    expect(prompt.rows).toBe(1);
    expect(screen.getByRole("button", { name: "发送" }).closest(".composer-input")).toBe(prompt.parentElement);
    expect(screen.getByText("Tab 补全 · Enter 发送 · Ctrl / ⌘ + Enter 换行").closest(".composer-input")).toBe(prompt.parentElement);
  });
  it("按上下文补全开发提示语，Tab 接受且不会直接发送", async () => {
    const send = vi.fn(noop);
    render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "请为这个接口补充" } });
    expect(await screen.findByRole("listbox", { name: "编程提示语补全" })).toBeTruthy();
    expect(await screen.findByRole("option", { name: /单元测试，并覆盖正常、边界和异常分支/ })).toBeTruthy();
    fireEvent.keyDown(prompt, { key: "Tab" });
    expect(prompt.value).toBe("请为这个接口补充单元测试，并覆盖正常、边界和异常分支");
    expect(screen.queryByRole("listbox", { name: "编程提示语补全" })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it("补全开发术语，并可用 Esc 关闭当前候选", async () => {
    render(<SessionInspector {...inspectorProps("A")} />);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "请用 type" } });
    expect(await screen.findByRole("option", { name: /TypeScript 类型安全/ })).toBeTruthy();
    fireEvent.keyDown(prompt, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "编程提示语补全" })).toBeNull();
    fireEvent.change(prompt, { target: { value: "请用 types" } });
    expect(await screen.findByRole("option", { name: /TypeScript 类型安全/ })).toBeTruthy();
  });
  it("仅打开配置时读取执行权限，短时间切回会话复用输入偏好", async () => {
    const view = render(<SessionInspector {...inspectorProps("A")} />);
    await waitFor(() => expect(api.writingPreferences).toHaveBeenCalledTimes(1));
    expect(api.permissions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "会话配置"}));
    await waitFor(() => expect(api.permissions).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", {name: "关闭会话配置"}));
    view.rerender(<SessionInspector {...inspectorProps("B")} />);
    await waitFor(() => expect(api.writingPreferences).toHaveBeenCalledTimes(2));
    view.rerender(<SessionInspector {...inspectorProps("A")} />);
    await act(async () => {});
    expect(api.writingPreferences).toHaveBeenCalledTimes(2);
    expect(api.permissions).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new Event("writing-preferences-changed")); });
    expect(api.writingPreferences).toHaveBeenCalledTimes(3);
  });
  it("输入辅助开关分别生效，按会话保存并跨刷新保留", async () => {
    const view = render(<SessionInspector {...inspectorProps("A")} />);
    fireEvent.click(screen.getByRole("button", { name: "会话配置" }));
    fireEvent.click(screen.getByLabelText("输入辅助").querySelector("summary")!);
    await waitFor(()=>expect((screen.getByRole("checkbox", {name:/术语补全/}) as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name: /术语补全/ }));
    await waitFor(()=>expect((screen.getByRole("checkbox",{name:/术语补全/}) as HTMLInputElement).checked).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "保存为此会话配置" }));
    await screen.findByText("输入辅助配置已保存，现已生效。");
    fireEvent.click(screen.getByRole("button", { name: "关闭会话配置" }));
    const input = screen.getByLabelText("发送给 Codex 的消息");
    fireEvent.change(input, { target: { value: "use types" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(input, { target: { value: "页面很卡" } });
    expect(await screen.findByRole("option", { name: /表达优化/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "会话配置" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /提示语与表达建议/ }));
    await waitFor(()=>expect((screen.getByRole("checkbox",{name:/提示语与表达建议/}) as HTMLInputElement).checked).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "保存为此会话配置" }));
    await screen.findByText("输入辅助配置已保存，现已生效。");
    fireEvent.click(screen.getByRole("button", { name: "关闭会话配置" }));
    fireEvent.change(input, { target: { value: "网页很卡" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    view.rerender(<SessionInspector {...inspectorProps("B")} />);
    fireEvent.change(input, { target: { value: "use types" } });
    expect(await screen.findByRole("listbox")).toBeTruthy();
    view.unmount();
    render(<SessionInspector {...inspectorProps("A")} />);
    fireEvent.click(screen.getByRole("button", { name: "会话配置" }));
    fireEvent.click(screen.getByLabelText("输入辅助").querySelector("summary")!);
    await waitFor(()=>expect((screen.getByRole("checkbox", { name: /术语补全/ }) as HTMLInputElement).checked).toBe(false));
    expect((screen.getByRole("checkbox", { name: /提示语与表达建议/ }) as HTMLInputElement).checked).toBe(false);
  });
  it("英文界面支持英文口语改写，点击只更新草稿", async () => {
    await setLocale("en");
    try {
      const send = vi.fn(noop);
      render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
      const input = screen.getByLabelText("Message to Codex") as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "the button doesn't work" } });
      expect(await screen.findByRole("listbox", { name: "Programming prompt completions" })).toBeTruthy();
      fireEvent.click(await screen.findByRole("option", { name: /Rewrite.*investigate/ }));
      expect(input.value).toContain("event handling");
      expect(send).not.toHaveBeenCalled();
    } finally { setLocale("zh-CN"); }
  });
  it("输入法合成、文本选区和失焦时隐藏建议，Shift Tab 不接受", async () => {
    render(<SessionInspector {...inspectorProps("A")} />);
    const input = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "use types" } });
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(input.value).toBe("use types");
    fireEvent.compositionStart(input);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("use types");
    fireEvent.compositionEnd(input);
    expect(await screen.findByRole("listbox")).toBeTruthy();
    input.setSelectionRange(4, 9);
    fireEvent.select(input);
    expect(screen.queryByRole("listbox")).toBeNull();
    input.setSelectionRange(9, 9);
    fireEvent.select(input);
    fireEvent.blur(input);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
  it("中文输入法确认登陆口语后显示表达优化，点击只修改草稿", async () => {
    const send = vi.fn(noop);
    render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
    const input = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "登陆老掉。" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.compositionEnd(input);
    fireEvent.click(await screen.findByRole("option", { name: /表达优化.*排查登录会话/ }));
    expect(input.value).toContain("检查令牌过期");
    expect(send).not.toHaveBeenCalled();
  });
  it("移动端收起键盘后保留表达优化，可以关闭或采用", async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    try {
      const send = vi.fn(noop);
      render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
      const input = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "登陆老掉" } });
      fireEvent.blur(input);
      expect(await screen.findByRole("option", { name: /表达优化.*排查登录会话/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "收起补全建议" }));
      expect(screen.queryByRole("listbox")).toBeNull();
      fireEvent.change(input, { target: { value: "登陆老掉。" } });
      fireEvent.blur(input);
      fireEvent.click(await screen.findByRole("option", { name: /表达优化.*排查登录会话/ }));
      expect(input.value).toContain("检查令牌过期");
      expect(send).not.toHaveBeenCalled();
    } finally { window.matchMedia = original; }
  });
  it("中文合成结束后请求后端建议，关闭中文分词开关会移除候选", async () => {
    // Exercise the debounce without racing a one-second DOM lookup deadline.
    vi.useFakeTimers();
    try {
      const draft="登录之后过一会儿就自己退出来了";
      vi.mocked(api.writingNLP).mockResolvedValue({suggestions:[{label:`排查登录会话意外失效：${draft}`,insertText:`排查登录会话意外失效：${draft}`,replaceStart:0,replaceEnd:draft.length,intent:"session-expiry"}]});
      render(<SessionInspector {...inspectorProps("A")} />);
      const input=screen.getByLabelText("发送给 Codex 的消息");
      fireEvent.compositionStart(input);
      fireEvent.change(input,{target:{value:draft}});
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(api.writingNLP).not.toHaveBeenCalled();
      fireEvent.compositionEnd(input);
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(screen.getByRole("option",{name:/排查登录会话意外失效/})).toBeTruthy();
      fireEvent.click(screen.getByRole("button",{name:"会话配置"}));
      fireEvent.click(screen.getByLabelText("输入辅助").querySelector("summary")!);
      fireEvent.click(screen.getByRole("checkbox",{name:/本地 NLP 建议/}));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存为此会话配置" })); });
      expect(screen.queryByRole("option",{name:/排查登录会话意外失效/})).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("中文输入法确认时不触发快捷键提交", () => {
    const send = vi.fn(noop);
    render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    const submit = vi.spyOn(prompt.form!, "requestSubmit").mockImplementation(() => {});
    fireEvent.change(prompt, { target: { value: "任务草稿" } });
    fireEvent.keyDown(prompt, { key: "Enter", isComposing: true });
    fireEvent.keyDown(prompt, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(prompt, { key: "Enter", repeat: true });
    fireEvent.keyDown(prompt, { key: "Enter", shiftKey: true });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(prompt, { key: "Enter" });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
  it("手机回车只换行，点击发送才提交", async () => {
    const send = vi.fn(noop);
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    try {
      render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
      const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
      const submit = vi.spyOn(prompt.form!, "requestSubmit").mockImplementation(() => {});
      fireEvent.change(prompt, { target: { value: "手机草稿" } });
      fireEvent.keyDown(prompt, { key: "Enter" });
      expect(submit).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() => expect(send).toHaveBeenCalledWith("手机草稿", undefined, undefined));
    } finally { window.matchMedia = original; }
  });
  it.each(["ctrlKey", "metaKey"])("%s + Enter 在选区插入换行、保留光标且不发送，随后 Enter 发送完整文本", async (modifier) => {
    const send = vi.fn(async (_prompt: string) => undefined);
    render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "第一行替换第二行" } });
    prompt.setSelectionRange(3, 5);
    fireEvent.keyDown(prompt, { key: "Enter", [modifier]: true });
    expect(prompt.value).toBe("第一行\n第二行");
    await waitFor(() => expect(prompt.selectionStart).toBe(4));
    expect(prompt.selectionEnd).toBe(4);
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(prompt, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toBe("第一行\n第二行");
  });
  it("第二栏收起后保留搜索、当前会话和草稿，并可原位展开", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", { name: "会话A" });
    const catalog = document.getElementById("workbench-catalog");
    const inspector = document.querySelector(".inspector");
    const draft = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: "收起时保留的任务草稿" } });
    const search = screen.getByRole("textbox", { name: "搜索项目或会话" });
    fireEvent.change(search, { target: { value: "保留查询" } });
    const toggle = screen.getByRole("button", { name: "收起项目与会话" });
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(catalog?.id);
    expect(document.activeElement).toBe(toggle);
    expect(document.querySelector(".fleet-layout--catalog-collapsed")).not.toBeNull();
    expect(document.querySelector(".inspector")).toBe(inspector);
    expect(draft.value).toBe("收起时保留的任务草稿");
    expect(location.pathname).toBe("/sessions/A");
    fireEvent.click(screen.getByRole("button", { name: "展开项目与会话" }));
    expect(document.getElementById("workbench-catalog")).toBe(catalog);
    expect((search as HTMLInputElement).value).toBe("保留查询");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".fleet-layout--catalog-collapsed")).toBeNull();
  });
  it("手机忽略桌面收起偏好并正常加载项目，桌面偏好仍保留", async () => {
    const original = window.matchMedia;
    const key = "agentfleet:workbench:catalog-collapsed";
    localStorage.setItem(key, "true");
    window.matchMedia = vi.fn((query: string) => ({ matches: query === "(max-width: 900px)" })) as unknown as typeof window.matchMedia;
    try {
      history.replaceState(null, "", "/workbench/1");
      render(<App />);
      const catalog = within(await screen.findByRole("region", {name: "项目与会话列表"}));
      await catalog.findByRole("button", { name: /项目1.*\/srv/ });
      expect(document.querySelector(".fleet-layout--catalog-collapsed")).toBeNull();
      expect(localStorage.getItem(key)).toBe("true");
    } finally { window.matchMedia = original; localStorage.removeItem(key); }
  });
  it("手机直接打开会话链接时无需先读取被遮住的目录", async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({ matches: query === "(max-width: 900px)" })) as unknown as typeof window.matchMedia;
    try {
      history.replaceState(null, "", "/sessions/A");
      render(<App />);
      await screen.findByRole("heading", {name: "会话A"});
      expect(api.projects).not.toHaveBeenCalled();
      expect(api.sessions).not.toHaveBeenCalled();
      expect(vi.mocked(api.usage).mock.calls.some(([scope]) => scope === "machine" || scope === "project")).toBe(false);
    } finally { window.matchMedia = original; }
  });
  it("手机打开会话时，背后的项目列表与卡片停止查询，返回后可继续浏览", async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({ matches: query === "(max-width: 900px)" })) as unknown as typeof window.matchMedia;
    try {
      history.replaceState(null, "", "/workbench/1");
      render(<App />);
      const catalog = within(await screen.findByRole("region", {name: "项目与会话列表"}));
      fireEvent.click(await catalog.findByRole("button", { name: /项目1.*\/srv/ }));
      fireEvent.click(await catalog.findByText("会话A"));
      await screen.findByRole("heading", {name: "会话A"});
      vi.mocked(api.projects).mockClear();
      vi.mocked(api.sessions).mockClear();
      vi.mocked(api.usage).mockClear();
      vi.mocked(api.dashboard).mockResolvedValue({ ...dashboard(), serverTime: "2026-09-05T00:05:01Z" });
      await act(async () => { fireEvent.focus(window); fireEvent(document, new Event("visibilitychange")); });
      expect(api.projects).not.toHaveBeenCalled();
      expect(api.sessions).not.toHaveBeenCalled();
      expect(vi.mocked(api.usage).mock.calls.some(([scope]) => scope === "project" || scope === "machine")).toBe(false);
      fireEvent.click(screen.getByRole("button", {name: "关闭会话详情"}));
      expect(await catalog.findByText("会话A")).toBeTruthy();
      await waitFor(() => expect(vi.mocked(api.sessions).mock.calls.map(([params]) => params.projectId)).toContain("project-1"));
    } finally { window.matchMedia = original; }
  });
  it("刷新保留第二栏收起偏好，不影响主机与设置路由", async () => {
    const first = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "收起项目与会话" }));
    first.unmount();
    render(<App />);
    expect((await screen.findByRole("button", { name: "展开项目与会话" })).getAttribute("aria-expanded")).toBe("false");
    const nav = screen.getByRole("navigation", { name: "主导航" });
    fireEvent.click(within(nav).getByRole("button", { name: "主机" }));
    expect(screen.queryByRole("button", { name: "展开项目与会话" })).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: "工作台" }));
    expect(screen.getByRole("button", { name: "展开项目与会话" })).toBeTruthy();
  });
  it("浏览器存储不可用时仍可收起和展开第二栏", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("storage disabled"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage disabled"); });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "收起项目与会话" }));
    expect(screen.getByRole("button", { name: "展开项目与会话" })).toBeTruthy();
  });
  it.each(["/workbench/2", "/hosts/2"])("%s 直接访问及刷新保持第二台主机", async (path) => {
    history.replaceState(null, "", path);
    const first = render(<App />);
    if (path.startsWith("/hosts")) {
      expect((await screen.findByRole("button", { name: /^主机2，/ })).getAttribute("aria-pressed")).toBe("true");
    } else expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("主机2");
    first.unmount();
    render(<App />);
    if (path.startsWith("/hosts")) {
      expect((await screen.findByRole("button", { name: /^主机2，/ })).getAttribute("aria-pressed")).toBe("true");
    } else expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("主机2");
    expect(location.pathname).toBe(path);
    expect(api.session).not.toHaveBeenCalled();
  });
  it("顶部导航和两个页面的主机切换都有独立地址", async () => {
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    fireEvent.click(screen.getByRole("button", { name: "主机2 在线可用" }));
    expect(location.pathname).toBe("/workbench/2");
    fireEvent.click(within(nav).getByRole("button", { name: "主机" }));
    expect(location.pathname).toBe("/hosts/2");
    fireEvent.click(await screen.findByRole("button", { name: /^主机1，/ }));
    expect(location.pathname).toBe("/hosts/1");
    fireEvent.click(within(nav).getByRole("button", { name: "消耗" }));
    expect(location.pathname).toBe("/usage/1");
    expect(await screen.findByRole("heading", { name: "消耗" })).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "设置" }));
    expect(location.pathname).toBe("/settings");
    expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  });
  it("主机重连时保留当前会话，即使返回其他会话详情或同机有另一轮在运行", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", {name:"会话A"});
    const data=dashboard();
    const other={...detail("B").session,machineId:detail("A").session.machineId,activeTurnId:"other-turn",state:{...detail("B").session.state,currentTurn:"in_progress" as const}};
    vi.mocked(api.dashboard).mockResolvedValue({...data,sessions:[other],activitySessions:[other]});
    vi.mocked(api.session).mockResolvedValue(detail("B"));
    await act(async()=>{fireEvent.focus(window);});
    const active=document.querySelector<HTMLButtonElement>(".machine-link--active")!;
    fireEvent.click(active);
    expect(location.pathname).toBe("/sessions/A");
    expect(screen.getByRole("heading",{name:"会话A"})).toBeTruthy();
  });
  it("从更新设置返回工作台时恢复之前的会话",async()=>{
    history.replaceState(null,"","/sessions/A");
    render(<App/>);
    await screen.findByRole("heading",{name:"会话A"});
    const nav=screen.getByRole("navigation",{name:"主导航"});
    fireEvent.click(within(nav).getByRole("button",{name:"设置"}));
    await screen.findByRole("heading",{name:"设置"});
    fireEvent.click(within(nav).getByRole("button",{name:"工作台"}));
    expect(location.pathname).toBe("/sessions/A");
    await screen.findByRole("heading",{name:"会话A"});
  });
  it("设置深链及跨页面 history 恢复不会重写目标地址", async () => {
    history.replaceState(null, "", "/settings");
    render(<App />);
    await screen.findByRole("heading", { name: "设置" });
    for (const path of ["/hosts/2", "/workbench/2", "/sessions/A", "/usage/2", "/settings", "/hosts/2"]) {
      act(() => { history.replaceState(null, "", path); fireEvent.popState(window); });
      expect(location.pathname).toBe(path);
      if (path === "/hosts/2") expect((await screen.findByRole("button", { name: /^主机2，/ })).getAttribute("aria-pressed")).toBe("true");
      if (path === "/workbench/2") expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("主机2");
      if (path === "/sessions/A") await screen.findByRole("heading", { name: "会话A" });
      if (path === "/usage/2") await screen.findByRole("heading", { name: "消耗" });
      if (path === "/settings") await screen.findByRole("heading", { name: "设置" });
    }
  });
  it.each(["/hosts", "/workbench"])("%s 默认主机使用 replace，不添加多余的历史记录", async (path) => {
    history.replaceState(null, "", path);
    const size = history.length;
    render(<App />);
    await waitFor(() => expect(location.pathname).toBe(`${path}/1`));
    expect(history.length).toBe(size);
  });
  it.each(["/hosts/deleted", "/workbench/deleted"])("%s 不会误展示另一台主机", async (path) => {
    history.replaceState(null, "", path);
    render(<App />);
    await screen.findByRole("heading", { name: "该主机不存在或已移除" });
    expect(location.pathname).toBe(path);
    expect(api.machineCodexPreferences).not.toHaveBeenCalled();
    expect(api.projects).not.toHaveBeenCalled();
  });
  it("关闭会话回到其主机地址", async () => {
    history.replaceState(null, "", "/sessions/B");
    render(<App />);
    await screen.findByRole("heading", { name: "会话B" });
    fireEvent.click(screen.getByRole("button", { name: "关闭会话详情" }));
    expect(location.pathname).toBe("/workbench/2");
    expect(screen.getByText("选择一个会话")).toBeTruthy();
  });
  it.each(["SESSION_DELETED", "PANEL_RESOURCE_DELETED"])("切回会话先展示缓存，确认删除后清除缓存 (%s)", async code => {
    history.replaceState(null, "", "/sessions/A");
    const original = detail("A");
    vi.mocked(api.session).mockImplementation(async id => id === "A" ? original : detail(id));
    render(<App />);
    await screen.findByRole("heading", { name: "会话A" });
    act(() => { history.replaceState(null, "", "/sessions/B"); fireEvent.popState(window); });
    await screen.findByRole("heading", { name: "会话B" });

    let rejectRefresh!: (error: ApiError) => void;
    vi.mocked(api.session).mockReturnValueOnce(new Promise((_, reject) => { rejectRefresh = reject; }));
    act(() => { history.replaceState(null, "", "/sessions/A"); fireEvent.popState(window); });
    expect(screen.getByRole("heading", { name: "会话A" })).toBeTruthy();
    expect(vi.mocked(api.session).mock.lastCall?.[2]).toBe(original);

    await act(async () => rejectRefresh(new ApiError("Deleted", 410, code)));
    expect(screen.queryByRole("heading", { name: "会话A" })).toBeNull();
    vi.mocked(api.session).mockReturnValueOnce(new Promise(() => {}));
    act(() => { history.replaceState(null, "", "/sessions/A"); fireEvent.popState(window); });
    expect(screen.queryByRole("heading", { name: "会话A" })).toBeNull();
    expect(vi.mocked(api.session).mock.lastCall?.[2]).toBeUndefined();
  });
  it("浏览器登录会话变更时清除当前会话和最近打开缓存", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", { name: "会话A" });
    act(() => { history.replaceState(null, "", "/sessions/B"); fireEvent.popState(window); });
    await screen.findByRole("heading", { name: "会话B" });

    const next = dashboard();
    next.user = { ...next.user, clientSessionId: "new-browser-session" };
    vi.mocked(api.dashboard).mockResolvedValue(next);
    vi.mocked(api.session).mockImplementation(() => new Promise(() => {}));
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "会话B" })).toBeNull());

    act(() => { history.replaceState(null, "", "/sessions/A"); fireEvent.popState(window); });
    expect(screen.queryByRole("heading", { name: "会话A" })).toBeNull();
    expect(vi.mocked(api.session).mock.lastCall?.[2]).toBeUndefined();
  });
  it.each([new TypeError("Failed to fetch"), new ApiError("Gateway unavailable", 502, "INVALID_RESPONSE")])("启动断网不会误显示登录页，网络恢复后保留会话深链 (%s)", async (error) => {
    history.replaceState(null, "", "/sessions/B");
    vi.mocked(api.dashboard).mockRejectedValueOnce(error);
    render(<App />);
    await screen.findByRole("button", { name: "重试" });
    expect(screen.queryByRole("heading", { name: "登录你的工作区" })).toBeNull();
    expect(location.pathname).toBe("/sessions/B");
    fireEvent(window, new Event("online"));
    await screen.findByRole("heading", { name: "会话B" });
    expect(api.requestLoginCode).not.toHaveBeenCalled();
  });
  it("已登录时网络中断保留当前会话和草稿，恢复后只同步状态", async () => {
    history.replaceState(null, "", "/sessions/B");
    render(<App />);
    await screen.findByRole("heading", { name: "会话B" });
    const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
    fireEvent.change(input, { target: { value: "尚未发送的任务" } });
    vi.mocked(api.dashboard).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => { fireEvent(window, new Event("focus")); });
    await waitFor(() => expect(api.dashboard).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("heading", { name: "登录你的工作区" })).toBeNull();
    expect((input as HTMLTextAreaElement).value).toBe("尚未发送的任务");
    await act(async () => { fireEvent(window, new Event("online")); });
    await waitFor(() => expect(api.dashboard).toHaveBeenCalledTimes(3));
    expect(location.pathname).toBe("/sessions/B");
    expect((screen.getByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement).value).toBe("尚未发送的任务");
    expect(api.command).not.toHaveBeenCalled();
  });
  it("连接失败可手动重试；真实未登录仍显示登录页", async () => {
    vi.mocked(api.dashboard).mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new ApiError("请登录", 401, "AUTH_REQUIRED"));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await screen.findByRole("heading", { name: "登录你的工作区" });
  });
  it("未登录打开第二台主机深链，登录后仍进入指定主机", async () => {
    history.replaceState(null, "", "/hosts/2");
    vi.mocked(api.dashboard).mockRejectedValueOnce(new ApiError("请登录", 401, "UNAUTHORIZED"));
    vi.mocked(api.requestLoginCode).mockResolvedValue({ challengeId: "challenge", expiresIn: 600, resendAfter: 60 });
    vi.mocked(api.verifyLoginCode).mockResolvedValue({ dashboard: dashboard() });
    render(<App />);
    await screen.findByRole("heading", { name: "登录你的工作区" });
    fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
    fireEvent.change(await screen.findByLabelText("6 位验证码"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并登录" }));
    expect((await screen.findByRole("button", { name: /^主机2，/ })).getAttribute("aria-pressed")).toBe("true");
    expect(location.pathname).toBe("/hosts/2");
  });
  it("全局状态只在第一栏底部展示，并保留实时连接状态", async () => {
    render(<App />);
    const status = await screen.findByLabelText("Fleet 摘要");
    expect(status.closest(".machine-rail")).not.toBeNull();
    expect(status.closest(".rail-footer")?.lastElementChild).toBe(status);
    expect(status.closest(".fleet-main")).toBeNull();
    expect(screen.getAllByLabelText("Fleet 摘要")).toHaveLength(1);
    expect(screen.queryByText("P0b")).toBeNull();
    expect(screen.queryByText("remote-restricted-v1")).toBeNull();
    expect(screen.queryByText("项目内写入 · 网络关闭")).toBeNull();
    const rows = Array.from(status.children);
    expect(within(status).getAllByRole("button").filter(button => button.hasAttribute("aria-haspopup")).map(button => button.getAttribute("aria-label"))).toEqual(["查看在线主机（2）", "查看运行中的会话（0）", "查看已接管的会话（2）", "查看已收藏的会话（0）"]);
    const themePicker = within(status).getByRole("combobox", { name: "界面主题" });
    expect(within(themePicker).getByRole("option", { name: "澄蓝" })).toBeTruthy();
    expect(within(themePicker).getByRole("option", { name: "赛博朋克" })).toBeTruthy();
    expect(rows.at(-1)?.textContent).toBe("正在重新连接");
    await waitFor(() => expect(subscribeToFleet).toHaveBeenCalled());
    const onConnected = vi.mocked(subscribeToFleet).mock.calls[0][2];
    act(() => onConnected(true));
    expect(status.textContent).toContain("连接正常");
  });
  it("底部已接管列出所有会话，选择后直接打开对应会话", async () => {
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    expect(within(nav).queryByRole("button", { name: "待处理" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看已接管的会话（2）" }));
    const list = screen.getByRole("dialog", { name: /已接管的会话\s*2/ });
    expect(within(list).getByRole("button", { name: /^会话A/ })).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: /^会话B/ }));
    await waitFor(() => expect(location.pathname).toBe("/sessions/B"));
    expect(await screen.findByRole("textbox", { name: "发送给 Codex 的消息" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("快捷入口使用完整活动快照，可打开最近列表以外的会话并切换在线主机", async () => {
    const old = {...session("outside-page", "2"), state:{...session("outside-page", "2").state,currentTurn:"in_progress" as const}};
    vi.mocked(api.dashboard).mockResolvedValue({...dashboard(),activitySessions:[old,...sessions]});
    vi.mocked(api.session).mockImplementation(async id => id === old.id ? {...detail("B"),session:old} : detail(id));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", {name:"查看运行中的会话（1）"}));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button",{name:/^会话outside-page/}));
    await waitFor(()=>expect(location.pathname).toBe("/sessions/outside-page"));
    await screen.findByRole("textbox",{name:"发送给 Codex 的消息"});
    fireEvent.click(screen.getByRole("button",{name:"查看在线主机（2）"}));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button",{name:/主机1.*Linux/}));
    await waitFor(()=>expect(location.pathname).toBe("/hosts/1"));
    expect((await screen.findByRole("button",{name:/^主机1，/})).getAttribute("aria-pressed")).toBe("true");
  });

  it("有待办时自动显示顶部提醒，区分问题与操作并打开正确会话", async () => {
    const pending: Approval = { id: "question-1", logicalSessionId: "B", approvalVersion: 1, type: "user_input", status: "pending", machineName: "主机2", projectAlias: "项目2", cwd: "/srv/2", summary: "请选择任务范围", risk: "low", policyVersion: "test", actionHash: "test", appServerEpoch: "test", expiresAt: "2099-01-01T00:00:00Z" };
    vi.mocked(api.dashboard).mockResolvedValue({ ...dashboard(), stats: { ...dashboard().stats, approvals: 1 }, pendingApprovals: [pending] });
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    fireEvent.click(within(nav).getByRole("button", { name: /待处理.*1/ }));
    expect(screen.getByText("需要回答")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /请选择任务范围/ }));
    await waitFor(() => expect(api.session).toHaveBeenCalledWith("B", expect.any(AbortSignal)));
  });
  it("待处理只打开会话，不直接批准操作", () => {
    const open = vi.fn();
    const approval = { id: "confirm", logicalSessionId: "A", type: "command", summary: "运行项目检查", machineName: "主机1", projectAlias: "项目1", risk: "medium", command: "npm test" } as Approval;
    render(<ApprovalsView approvals={[approval]} onOpen={open} onBack={vi.fn()} />);
    expect(screen.getByText("需要确认")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "仅本次允许" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /运行项目检查/ }));
    expect(open).toHaveBeenCalledWith("A");
  });
  it("会话配置默认隐藏，斜杠帮助留在输入框，关闭重开配置保留编辑", () => {
    render(<SessionInspector {...inspectorProps("A")} />);
    expect(screen.getByText("完整历史")).toBeTruthy();
    const tools = screen.getByText("更多工具与命令").closest("details")!;
    expect(tools.open).toBe(false);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "/help" } });
    // jsdom does not implement browser scrolling.
    const scroll = Element.prototype.scrollIntoView;
    const showModal = HTMLDialogElement.prototype.showModal;
    const close = HTMLDialogElement.prototype.close;
    Element.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    expect(screen.queryByRole("dialog", {name:"会话配置"})).toBeNull();
    expect(tools.closest("form")).toBeNull();
    try {
      fireEvent.submit(prompt.form!);
      expect(prompt.value).toBe("/");
      expect(tools.open).toBe(false);
      expect(screen.queryByRole("dialog", {name:"会话配置"})).toBeNull();
      fireEvent.click(screen.getByRole("button",{name:"会话配置"}));
      expect(screen.getByRole("dialog", {name:"会话配置"})).toBeTruthy();
      const title = screen.getByLabelText("宿主机会话新标题") as HTMLInputElement;
      fireEvent.change(title, {target:{value:"保留未提交的标题"}});
      fireEvent.click(screen.getByRole("button", {name:"关闭会话配置"}));
      expect(screen.queryByRole("dialog", {name:"会话配置"})).toBeNull();
      fireEvent.click(screen.getByRole("button", {name:"会话配置"}));
      expect((screen.getByLabelText("宿主机会话新标题") as HTMLInputElement).value).toBe("保留未提交的标题");
    } finally { Element.prototype.scrollIntoView = scroll; HTMLDialogElement.prototype.showModal = showModal; HTMLDialogElement.prototype.close = close; }
  });
  it("/init 只准备可编辑草稿，不自动运行；未接入命令解释原因", async () => {
    const send = vi.fn(noop);
    render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
    const prompt = screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "/init" } });
    fireEvent.submit(prompt.form!);
    expect(send).not.toHaveBeenCalled();
    expect(prompt.value).toContain("AGENTS.md");
    expect(prompt.value).toContain("不盲目覆盖");
    fireEvent.change(prompt, { target: { value: "/logout" } });
    fireEvent.submit(prompt.form!);
    expect(screen.getByText(/不是退出面板账号.*未向宿主机发送/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
  it("后台深链不会补拉会话和历史，恢复前台仅打开一次", async () => {
    history.replaceState(null, "", "/sessions/A");
    const visibility = vi.spyOn(document,"visibilityState","get").mockReturnValue("hidden");
    vi.useFakeTimers();
    try {
      render(<App initialDashboard={dashboard()} />);
      await act(async()=>vi.advanceTimersByTimeAsync(30_100));
      expect(api.session).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      fireEvent.focus(window);
      await act(async()=>vi.advanceTimersByTimeAsync(200));
      expect(api.session).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("heading", {name:"会话A"})).toBeTruthy();
    } finally { vi.useRealTimers(); visibility.mockRestore(); }
  });
  it("一次前台恢复只校准一次，之后到达的审批仍立即刷新会话", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", {name:"会话A"});
    const onUpdate=vi.mocked(subscribeToFleet).mock.calls[0][1];
    const visibility=vi.spyOn(document,"visibilityState","get").mockReturnValue("hidden");
    vi.mocked(api.dashboard).mockClear();
    vi.mocked(api.session).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.focus(window);
      await act(async()=>vi.advanceTimersByTimeAsync(200));
      expect(api.dashboard).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      fireEvent(document,new Event("visibilitychange"));
      fireEvent.focus(window);
      await act(async()=>vi.advanceTimersByTimeAsync(150));
      act(()=>onUpdate());
      await act(async()=>vi.advanceTimersByTimeAsync(150));
      expect(api.dashboard).toHaveBeenCalledTimes(1);
      expect(api.session).toHaveBeenCalledTimes(1);
      act(()=>onUpdate({type:"approval.changed",logicalSessionId:"A"}));
      await act(async()=>vi.advanceTimersByTimeAsync(760));
      expect(api.dashboard).toHaveBeenCalledTimes(1);
      expect(api.session).toHaveBeenCalledTimes(2);
    } finally {vi.useRealTimers();visibility.mockRestore();}
  });
  it("刚加载总览时首次连接复用读取，重新连接仍校准总览和当前会话", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", {name:"会话A"});
    const onUpdate = vi.mocked(subscribeToFleet).mock.calls[0][1];
    vi.mocked(api.dashboard).mockClear();
    vi.mocked(api.session).mockClear();
    vi.useFakeTimers();
    try {
      act(() => onUpdate());
      await act(async () => vi.advanceTimersByTimeAsync(150));
      expect(api.dashboard).not.toHaveBeenCalled();
      expect(api.session).not.toHaveBeenCalled();
      act(() => onUpdate({type:"snapshot", logicalSessionId:"A"}));
      await act(async () => vi.advanceTimersByTimeAsync(750));
      expect(api.session).toHaveBeenCalledTimes(1);
      act(() => onUpdate());
      await act(async () => vi.advanceTimersByTimeAsync(150));
      expect(api.dashboard).toHaveBeenCalledTimes(1);
      expect(api.session).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("切换会话后旧会话的延迟通知不会刷新新会话", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", {name:"会话A"});
    const onUpdate = vi.mocked(subscribeToFleet).mock.calls[0][1];
    const sync = vi.mocked(vi.mocked(subscribeToFleet).mock.results[0].value.syncSubscriptions);
    sync.mockClear();
    vi.useFakeTimers();
    try {
      act(() => onUpdate({type:"session.changed", logicalSessionId:"A"}));
      history.pushState(null, "", "/sessions/B");
      await act(async () => fireEvent.popState(window));
      expect(sync).toHaveBeenCalled();
      expect(screen.getByRole("heading", {name:"会话B"})).toBeTruthy();
      vi.mocked(api.session).mockClear();
      act(() => onUpdate({type:"snapshot", logicalSessionId:"A"}));
      await act(async () => vi.advanceTimersByTimeAsync(800));
      expect(api.session).not.toHaveBeenCalled();
      act(() => onUpdate({type:"approval.changed", logicalSessionId:"B"}));
      await act(async () => vi.advanceTimersByTimeAsync(750));
      expect(api.session).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("所有智能体的主机心跳不再触发总览和历史重读", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />); await screen.findByRole("heading", { name: "会话A" });
    const onUpdate = vi.mocked(subscribeToFleet).mock.calls[0][1];
    vi.mocked(api.dashboard).mockClear(); vi.mocked(api.session).mockClear();
    await act(async () => {
      for (let index=0;index<20;index++) onUpdate({type:"machine.changed",machine:dashboard().machines[0]});
      await new Promise(resolve=>setTimeout(resolve,850));
    });
    expect(api.dashboard).not.toHaveBeenCalled(); expect(api.session).not.toHaveBeenCalled();
  });
  it("普通刷新不选会话，项目保持收起", async () => {
    render(<App />);
    await screen.findByText("选择一个会话");
    expect(api.session).not.toHaveBeenCalled();
    expect((await screen.findByRole("button", { name: /项目1.*\/srv/ })).getAttribute("aria-expanded")).toBe("false");
  });
  it("深链定位会话所属主机", async () => {
    history.replaceState(null, "", "/sessions/B");
    render(<App />);
    await waitFor(() => expect(api.session).toHaveBeenCalledWith("B", expect.any(AbortSignal)));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("主机2");
    expect(screen.getByRole("heading", { name: "会话B" })).toBeTruthy();
    expect(api.projects).toHaveBeenCalledTimes(1);
    expect(api.projects).toHaveBeenCalledWith(expect.objectContaining({machineId:"2", includeProjectId:"project-2"}), expect.any(AbortSignal));
  });
  it.each([true,false])("深链只取目标主机和智能体的目录，概览含目标会话为 %s", async known => {
    history.replaceState(null, "", "/sessions/B");
    const target = {...detail("B").session, provider:"claude" as const};
    let finish!: (value:SessionDetail)=>void;
    vi.mocked(api.session).mockImplementationOnce(()=>new Promise(resolve=>{ finish = resolve; }));
    render(<App initialDashboard={{...dashboard(), sessions:known ? [target] : [], activitySessions:[]}} />);
    await act(async()=>{ await new Promise(resolve=>window.setTimeout(resolve,0)); });
    expect(api.projects).toHaveBeenCalledTimes(known ? 1 : 0);
    await act(async()=>finish({...detail("B"), session:target}));
    await act(async()=>{ await new Promise(resolve=>window.setTimeout(resolve,0)); });
    expect(api.projects).toHaveBeenCalledTimes(1);
    expect(api.projects).toHaveBeenCalledWith(expect.objectContaining({machineId:"2", provider:"claude", includeProjectId:"project-2"}), expect.any(AbortSignal));
  });
  it("主机页切换后，实时更新、窗口聚焦和列表重排不会被旧会话拉回", async () => {
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await screen.findByRole("heading", { name: "会话A" });
    fireEvent.change(screen.getByLabelText("发送给 Codex 的消息"), { target: { value: "保留 A 的草稿" } });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    fireEvent.click(within(nav).getByRole("button", { name: "主机" }));
    fireEvent.click(await screen.findByRole("button", { name: "主机2，已连接，当前空闲" }));
    expect(location.pathname).toBe("/hosts/2");
    expect(screen.getByRole("button", { name: /^主机2，/ }).getAttribute("aria-pressed")).toBe("true");
    const [focusedSessions, onUpdate] = vi.mocked(subscribeToFleet).mock.calls[0];
    expect(typeof focusedSessions === "function" ? focusedSessions() : focusedSessions).toEqual([]);
    vi.mocked(api.session).mockClear();
    const clock = vi.spyOn(Date, "now");
    let now = Date.now();
    for (const machines of [dashboard().machines, [...dashboard().machines].reverse()]) {
      clock.mockReturnValue(now += 2_000);
      const next = { ...dashboard(), machines, serverTime: new Date().toISOString() };
      vi.mocked(api.dashboard).mockResolvedValue(next);
      const previousCalls = vi.mocked(api.dashboard).mock.calls.length;
      await act(async () => { fireEvent.focus(window); });
      act(() => onUpdate());
      await waitFor(() => expect(api.dashboard).toHaveBeenCalledTimes(previousCalls + 1));
      expect(screen.getByRole("button", { name: /^主机2，/ }).getAttribute("aria-pressed")).toBe("true");
      expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("主机2");
    }
    clock.mockRestore();
    expect(api.session).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "前往配置" })).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "工作台" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("主机2");
    expect(screen.getByText("选择一个会话")).toBeTruthy();
    expect(localStorage.getItem(draftKey("user-1", "A"))).toBe("保留 A 的草稿");
  });
  it.each(["hosts", "rail"])("%s 切换主机会取消旧详情请求，并忽略晚到的详情和概览", async (target) => {
    let finishDetail!: (value: SessionDetail) => void;
    let finishDashboard!: (value: Dashboard) => void;
    vi.mocked(api.session).mockImplementation(() => new Promise((resolve) => { finishDetail = resolve; }));
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await waitFor(() => expect(api.session).toHaveBeenCalledWith("A", expect.any(AbortSignal)));
    vi.mocked(api.dashboard).mockImplementationOnce(() => new Promise((resolve) => { finishDashboard = resolve; }));
    fireEvent.focus(window);
    await waitFor(() => expect(finishDashboard).toBeTypeOf("function"));
    const oldSignal = vi.mocked(api.session).mock.calls.at(-1)![1]!;
    if (target === "hosts") {
      fireEvent.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", { name: "主机" }));
      fireEvent.click(await screen.findByRole("button", { name: /^主机2，/ }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: "主机2 在线可用" }));
    }
    expect(oldSignal.aborted).toBe(true);
    await act(async () => { finishDetail(detail("A")); finishDashboard(dashboard()); });
    expect(location.pathname).toBe(target === "hosts" ? "/hosts/2" : "/workbench/2");
    if (target === "hosts") expect(screen.getByRole("button", { name: /^主机2，/ }).getAttribute("aria-pressed")).toBe("true");
    else expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("主机2");
    expect(screen.queryByRole("heading", { name: "会话A" })).toBeNull();
  });
  it("旧详情请求晚到也不覆盖新会话，切换不重开实时连接", async () => {
    let finishA: (value: SessionDetail) => void = () => undefined;
    vi.mocked(api.session).mockImplementation((id) => id === "A" ? new Promise((resolve) => { finishA = resolve; }) : Promise.resolve(detail(id)));
    history.replaceState(null, "", "/sessions/A");
    render(<App />);
    await waitFor(() => expect(api.session).toHaveBeenCalledWith("A", expect.any(AbortSignal)));
    history.pushState(null, "", "/sessions/B"); fireEvent.popState(window);
    await screen.findByRole("heading", { name: "会话B" });
    finishA(detail("A"));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "会话A" })).toBeNull());
    expect(subscribeToFleet).toHaveBeenCalledTimes(1);
  });
  it("不同会话与账号草稿隔离，并跨刷新恢复", () => {
    const { rerender, unmount } = render(<SessionInspector {...inspectorProps("A")} />);
    fireEvent.change(screen.getByLabelText("发送给 Codex 的消息"), { target: { value: "只发给A" } });
    rerender(<SessionInspector {...inspectorProps("B")} />);
    expect((screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("发送给 Codex 的消息"), { target: { value: "只发给B" } });
    rerender(<SessionInspector {...inspectorProps("A")} draftOwner="user-2" />);
    expect((screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement).value).toBe("");
    unmount(); render(<SessionInspector {...inspectorProps("A")} />);
    expect((screen.getByLabelText("发送给 Codex 的消息") as HTMLTextAreaElement).value).toBe("只发给A");
    expect(localStorage.getItem(draftKey("user-1", "B"))).toBe("只发给B");
  });
  it("不再提供单独删除云端正文的操作", () => {
    render(<SessionInspector {...inspectorProps("A")} />);
    expect(screen.queryByRole("button", { name: "删除云端会话正文" })).toBeNull();
    expect(screen.queryByText(/删除这个会话的云端正文/)).toBeNull();
  });
  it("正常入队不显示感叹号或未知结果，派发等待与未知状态分开显示", () => {
    const queued = { id: "queued", type: "turn.queue", state: "queued", outcome: "pending", createdAt: "2026-09-05T00:00:00Z" };
    const view = render(<OperationReceipts commands={[queued]} />);
    expect(screen.getByText("等待上一轮结束")).toBeTruthy();
    expect(view.container.querySelector(".operation-receipt--unknown")).toBeNull();
    expect(screen.queryByText(/系统不会自动重发/)).toBeNull();
    view.unmount();
    const props = inspectorProps("A");
    props.detail.queue = [
      {id:"waiting",commandId:"waiting-command",position:1,state:"dispatching",waitingForHost:true,prompt:"稍后执行",createdAt:queued.createdAt,expiresAt:queued.createdAt,mine:true},
      {id:"unknown",commandId:"unknown-command",position:2,state:"unknown",prompt:"待核验",createdAt:queued.createdAt,expiresAt:queued.createdAt,mine:true},
      {id:"done",commandId:"done-command",position:3,state:"applied",prompt:"已派发的旧消息",createdAt:queued.createdAt,expiresAt:queued.createdAt,mine:true},
      {id:"failed",commandId:"failed-command",position:4,state:"invalidated",prompt:"已失败的旧消息",createdAt:queued.createdAt,expiresAt:queued.createdAt,mine:true},
    ];
    render(<SessionInspector {...props} />);
    expect(screen.getByText("等待主机同步后派发")).toBeTruthy();
    expect(screen.getByText("结果待核验，不会自动重发")).toBeTruthy();
    expect(screen.queryByText("正在派发")).toBeNull();
    expect(screen.queryByText("已派发的旧消息")).toBeNull();
    expect(screen.queryByText("已失败的旧消息")).toBeNull();
  });
  it("持久回执区别已接收、失败与未知，未知操作刷新后仍有说明", () => {
    const commands = [
      { id: "cmd-1", type: "thread.release", state: "accepted", outcome: "pending", createdAt: "2026-09-05T00:00:00Z" },
      { id: "cmd-2", type: "thread.claim", state: "applied", outcome: "failed", message: "主机仍有任务", createdAt: "2026-09-05T00:00:00Z" },
      { id: "cmd-3", type: "turn.start", state: "unknown", outcome: "unknown", createdAt: "2026-09-05T00:00:00Z" },
    ];
    render(<OperationReceipts commands={commands} />);
    expect(screen.getByText("等待主机")).toBeTruthy();
    expect(screen.getByText("结果待核验")).toBeTruthy();
    expect(receiptStatus(commands[1]).tone).toBe("failed");
    expect(screen.queryByText("主机已确认")).toBeNull();
  });
});

it("切换语言保留会话、消息正文和草稿，不发送命令", async () => {
  const { setLocale } = await import("./i18n");
  history.replaceState(null, "", "/sessions/A");
  vi.mocked(api.session).mockResolvedValue({ ...detail("A"), events: [{ id: "original", type: "message", sessionSeq: 1, occurredAt: "2026-09-09T00:00:00Z", actor: "user", body: "发送" }] });
  render(<App />);
  const input = await screen.findByRole("textbox", { name: "发送给 Codex 的消息" });
  fireEvent.change(input, { target: { value: "用户草稿 /model 原样保留" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Language / 语言" }), { target: { value: "en" } });
  expect((screen.getByRole("textbox", { name: "Message to Codex" }) as HTMLTextAreaElement).value).toBe("用户草稿 /model 原样保留");
  expect(screen.getByText("发送")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "会话A" })).toBeTruthy();
  expect(location.pathname).toBe("/sessions/A");
  expect(api.command).not.toHaveBeenCalled();
  act(() => setLocale("zh-CN"));
  expect((screen.getByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement).value).toBe("用户草稿 /model 原样保留");
});

it("AI optimization sits immediately before Send or Stop and keeps the shortcut hints",()=>{
 const props=inspectorProps('A');
 const view=render(<SessionInspector {...props}/>);
 let ai=screen.getByRole('button',{name:'优化表达'});
 expect(ai.nextElementSibling?.textContent).toContain('发送');
 expect(document.querySelector('.composer-keyboard-hint')?.textContent).toContain('Tab');
 const running={...props.detail,session:{...props.detail.session,activeTurnId:'turn',state:{...props.detail.session.state,currentTurn:'in_progress' as const}}};
 view.rerender(<SessionInspector {...props} detail={running}/>);
 ai=screen.getByRole('button',{name:'优化表达'});
 expect(ai.nextElementSibling?.textContent).toContain('停止任务');
 expect(ai.parentElement?.className).toBe('composer-primary-pair');
});

it("运行中操作为移动端提供紧凑标签，同时保留完整无障碍名称",()=>{
 const props=inspectorProps('A');
 const running={...props.detail,session:{...props.detail.session,activeTurnId:'turn',state:{...props.detail.session.state,currentTurn:'in_progress' as const}}};
 const view=render(<SessionInspector {...props} detail={running}/>);
 expect(screen.getByRole('button',{name:'加入队列'}).querySelector('.composer-action-label--compact')?.textContent).toBe('排队');
 expect(screen.getByRole('button',{name:'追加本轮'}).querySelector('.composer-action-label--compact')?.textContent).toBe('追加');
 expect(screen.getByRole('button',{name:'优化表达'}).querySelector('.composer-action-label--compact')?.textContent).toBe('优化');
 expect(screen.getByRole('button',{name:'停止任务'}).querySelector('.composer-action-label--compact')?.textContent).toBe('停止');
 expect(view.container.querySelector('.active-turn-actions')).toBeTruthy();
});

it("普通用户看不到管理入口，直接访问管理路由也不会加载管理数据", async () => {
  history.replaceState(null, "", "/admin");
  render(<App />);
  await screen.findByText("无权访问管理页面");
  expect(screen.queryByRole("button", { name: "管理" })).toBeNull();
  expect(screen.queryByText("用户管理")).toBeNull();
  expect(api.release).not.toHaveBeenCalled();
});

it("管理员可见管理入口，普通设置仍独立保留", async () => {
  vi.mocked(api.dashboard).mockResolvedValue({ ...dashboard(), user: { ...dashboard().user, platformAdmin: true } });
  render(<App />);
  expect(await screen.findByRole("button", { name: "管理" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
});

const readyReference = { id: "B", host: "主机2", project: "项目2", title: "会话B", link: "/sessions/B", version: "1:1:4", incomplete: false };
it("粘贴会话链接和加号选择生成同种引用卡片，发送任务和源版本", async () => {
  vi.mocked(api.sessionReferenceIdentity).mockResolvedValue(readyReference);
  vi.mocked(api.sessions).mockResolvedValue({ items: sessions, nextCursor: null, total: 2 });
  const send = vi.fn(async (_prompt: string, _settings?: unknown, _images?: string[], _additions?: unknown) => undefined);
  const props = inspectorProps("A");
  const view = render(<SessionInspector {...props} referenceCandidates={sessions} onSend={send} />);
  const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
  fireEvent.paste(input, { clipboardData: { getData: () => `${window.location.origin}/sessions/B` } });
  await waitFor(() => expect(screen.getByText("引用已就绪")).toBeTruthy());
  expect((input as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(input, { target: { value: "请继续" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.calls[0][0]).toBe("请继续");
  expect(send.mock.calls[0][3]).toMatchObject({ references: [{ id: "B", version: "1:1:4" }] });
  fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
  fireEvent.click(screen.getByRole("button", { name: /复用会话.*添加会话引用/ }));
  fireEvent.click(await screen.findByRole("button", { name: /会话B.*主机2/ }));
  await waitFor(() => expect(screen.getByText("引用已就绪")).toBeTruthy());
});
it("复用会话弹窗可滚动分页、搜索并粘贴链接", async () => {
  vi.mocked(api.sessionReferenceIdentity).mockResolvedValue(readyReference);
  const candidates = Array.from({ length: 23 }, (_, index) => session(`S${String(index + 1).padStart(2, "0")}`, "1"));
  vi.mocked(api.sessions).mockImplementation(async ({ q, cursor }) => {
    const filtered = q ? candidates.filter(item => item.title.includes(q)) : candidates;
    const start = Number(cursor ?? 0);
    return { items: filtered.slice(start, start + 10), nextCursor: start + 10 < filtered.length ? String(start + 10) : null, total: filtered.length };
  });
  const view = render(<SessionInspector {...inspectorProps("A")} referenceCandidates={candidates} />);
  fireEvent.click(view.container.querySelector(".composer-add-trigger")!);
  fireEvent.click(screen.getByRole("button", { name: /复用会话.*添加会话引用/ }));
  const picker = screen.getByRole("dialog", { name: "复用会话" });
  expect(await within(picker).findByText("共 23 个会话 · 第 1 / 3 页")).toBeTruthy();
  expect(within(picker).getByRole("button", { name: /会话S10/ })).toBeTruthy();
  expect(within(picker).queryByRole("button", { name: /会话S11/ })).toBeNull();
  fireEvent.click(within(picker).getByRole("button", { name: "下一页" }));
  expect(await within(picker).findByRole("button", { name: /会话S11/ })).toBeTruthy();
  expect(within(picker).getByText("共 23 个会话 · 第 2 / 3 页")).toBeTruthy();
  fireEvent.change(within(picker).getByRole("textbox", { name: "搜索会话" }), { target: { value: "S23" } });
  expect(await within(picker).findByText("共 1 个会话")).toBeTruthy();
  expect(within(picker).queryByRole("button", { name: "下一页" })).toBeNull();
  const link = within(picker).getByRole("textbox", { name: "粘贴会话链接" });
  fireEvent.change(link, { target: { value: "https://wrong.example/sessions/S22" } });
  fireEvent.click(within(picker).getByRole("button", { name: "添加引用" }));
  expect(within(picker).getByRole("alert").textContent).toContain("请输入本站的会话链接");
  fireEvent.change(link, { target: { value: `${window.location.origin}/sessions/S22` } });
  fireEvent.keyDown(link, { key: "Enter" });
  await waitFor(() => expect(api.sessionReferenceIdentity).toHaveBeenCalledWith("S22", expect.anything()));
  expect(screen.queryByRole("dialog", { name: "复用会话" })).toBeNull();
});
it("引用核验中禁止发送，删除卡片保留草稿且迟到结果不复活", async () => {
  let resolve!: (value: typeof readyReference) => void;
  vi.mocked(api.sessionReferenceIdentity).mockImplementation(() => new Promise(result => { resolve = result; }));
  const send = vi.fn(noop);
  const props = inspectorProps("A");
  render(<SessionInspector {...props} referenceCandidates={sessions} onSend={send} />);
  const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
  fireEvent.change(input, { target: { value: "保留这段文字" } });
  fireEvent.paste(input, { clipboardData: { getData: () => `${window.location.origin}/sessions/B` } });
  expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "删除引用卡片" }));
  await act(async () => resolve(readyReference));
  expect(screen.queryByText("引用已就绪")).toBeNull();
  expect((input as HTMLTextAreaElement).value).toBe("保留这段文字");
  expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
});

it("核验失败卡片可重试；运行中的排队和追加在核验期间均不可用", async () => {
  vi.mocked(api.sessionReferenceIdentity).mockRejectedValueOnce(new Error("会话暂不可用")).mockResolvedValueOnce(readyReference);
  const props = inspectorProps("A");
  props.detail = { ...props.detail, session: { ...props.detail.session, activeTurnId: "turn-a", state: { ...props.detail.session.state, threadRuntime: "active", currentTurn: "in_progress" } } };
  render(<SessionInspector {...props} referenceCandidates={sessions} />);
  const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
  fireEvent.change(input, { target: { value: "继续检查" } });
  fireEvent.paste(input, { clipboardData: { getData: () => `${window.location.origin}/sessions/B` } });
  expect((screen.getByRole("button", { name: "加入队列" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "追加本轮" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(screen.getByText("会话暂不可用")).toBeTruthy());
  expect((screen.getByRole("button", { name: "加入队列" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByText("引用已就绪")).toBeTruthy());
  expect((screen.getByRole("button", { name: "加入队列" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("button", { name: "追加本轮" }) as HTMLButtonElement).disabled).toBe(false);
});

it("active turn retains append controls through reconnect and disables writes until live",()=>{
  const props=inspectorProps("A");
  const running={...props.detail,session:{...props.detail.session,activeTurnId:"turn-live",state:{...props.detail.session.state,currentTurn:"in_progress" as const,threadRuntime:"active" as const}}};
  const view=render(<SessionInspector {...props} detail={running}/>);
  fireEvent.change(screen.getByRole("textbox",{name:"发送给 Codex 的消息"}),{target:{value:"继续检查"}});
  expect(screen.queryByRole("button",{name:"发送"})).toBeNull();
  const append=screen.getByRole("button",{name:"追加本轮"});
  view.rerender(<SessionInspector {...props} detail={{...running,writable:false,session:{...running.session,state:{...running.session.state,reachability:"reconciling"}}}}/>);
  expect(screen.getByRole("button",{name:"追加本轮"})).toBe(append);
  expect(append.hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("textbox",{name:"发送给 Codex 的消息"}).getAttribute("placeholder")).toBe("补充当前任务，或写入下一轮队列…");
  expect(screen.queryByRole("button",{name:"发送"})).toBeNull();
  view.rerender(<SessionInspector {...props} detail={running}/>);
  expect(screen.getByRole("button",{name:"追加本轮"})).toBe(append);
  view.rerender(<SessionInspector {...props} detail={props.detail}/>);
  expect(screen.getByRole("button",{name:"发送"})).toBeTruthy();
});

it.each(["追加本轮","加入队列"])("clears a previous reconciliation warning after %s succeeds",async action=>{
  const operation=vi.fn().mockRejectedValueOnce(new ApiError("Session must finish reconciliation before accepting a command",409,"SESSION_RECONCILING")).mockResolvedValue(undefined);
  const props=inspectorProps("A");
  const running={...props.detail,session:{...props.detail.session,activeTurnId:"turn-1",state:{...props.detail.session.state,currentTurn:"in_progress" as const,threadRuntime:"active" as const}}};
  render(<SessionInspector {...props} detail={running} onSteer={operation} onQueue={operation}/>);
  fireEvent.change(screen.getByPlaceholderText("补充当前任务，或写入下一轮队列…"),{target:{value:"继续检查"}});
  fireEvent.click(screen.getByRole("button",{name:action}));
  await screen.findByText("会话正在恢复状态，请稍候再发送");
  expect(screen.queryByText("Session must finish reconciliation before accepting a command")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:action}));
  await waitFor(()=>expect(operation).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(screen.queryByText("会话正在恢复状态，请稍候再发送")).toBeNull());
});

it("voice composer sends while idle and keeps running work steerable",async()=>{
 vi.stubGlobal("isSecureContext",true);
 vi.stubGlobal("RTCPeerConnection",class {});
 const previous=Object.getOwnPropertyDescriptor(navigator,"mediaDevices");
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:()=>new Promise(()=>{})}});
 const queue=vi.fn(noop),steer=vi.fn(noop),send=vi.fn(noop);const props=inspectorProps("A");
 const view=render(<SessionInspector {...props} onQueue={queue} onSteer={steer} onSend={send}/>);
 try {
  fireEvent.click(screen.getByLabelText("更多会话操作"));
  fireEvent.click(await screen.findByRole("button",{name:"开始语音"}, {timeout: 5000}));
  fireEvent.change(screen.getByRole("textbox",{name:"发送给 Codex 的消息"}),{target:{value:"独立任务"}});
  expect(screen.getByRole("button",{name:"发送"})).toBeTruthy();
  expect(screen.queryByRole("button",{name:"追加本轮"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"发送"}));
  await waitFor(()=>expect(send).toHaveBeenCalledOnce());
  expect(queue).not.toHaveBeenCalled();
  const running={...props.detail,session:{...props.detail.session,activeTurnId:"voice-turn",state:{...props.detail.session.state,threadRuntime:"active" as const,currentTurn:"in_progress" as const}}};
  view.rerender(<SessionInspector {...props} detail={running} onQueue={queue} onSteer={steer} onSend={send}/>);
  fireEvent.change(screen.getByRole("textbox",{name:"发送给 Codex 的消息"}),{target:{value:"补充要求"}});
  fireEvent.click(screen.getByRole("button",{name:"追加本轮"}));
  await waitFor(()=>expect(steer).toHaveBeenCalledOnce());
 } finally {view.unmount();vi.unstubAllGlobals();if(previous)Object.defineProperty(navigator,"mediaDevices",previous);else Reflect.deleteProperty(navigator,"mediaDevices");}
});

it("idle voice send reaches the API with text and images, preserving draft on rejection", async () => {
  history.replaceState(null, "", "/sessions/A");
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise(() => {}) } });
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  localStorage.setItem("agentfleet.images:user-1:A", JSON.stringify([png]));
  const snapshot = { ...detail("A"), session: { ...detail("A").session, imageInputSupported: true } };
  vi.mocked(api.session).mockResolvedValue(snapshot);
  const command = { id: "voice-queue", type: "turn.start", state: "queued" as const, outcome: "pending" as const, createdAt: "2026-10-01T00:00:00Z" };
  vi.mocked(api.command).mockRejectedValueOnce(new Error("排队暂时失败")).mockResolvedValueOnce({ command });
  const view = render(<App />);
  try {
    fireEvent.click(await screen.findByLabelText("更多会话操作"));
    fireEvent.click(await screen.findByRole("button", { name: "开始语音" }));
    const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" });
    fireEvent.change(input, { target: { value: "请检查这张截图" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(api.command).toHaveBeenCalledTimes(1));
    expect(api.command).toHaveBeenLastCalledWith("A", expect.objectContaining({
      type: "turn.start", payload: expect.objectContaining({ prompt: "请检查这张截图", images: [png] }),
      precondition: expect.objectContaining({ expectedActiveTurnId: null }),
    }));
    await screen.findAllByText("排队暂时失败");
    expect((input as HTMLTextAreaElement).value).toBe("请检查这张截图");
    expect(localStorage.getItem("agentfleet.images:user-1:A")).toContain(png);
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
    expect(localStorage.getItem("agentfleet.images:user-1:A")).toBeNull();
  } finally {
    view.unmount(); vi.unstubAllGlobals();
    if (previous) Object.defineProperty(navigator, "mediaDevices", previous);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

it.each(["buzhoushan","daylight","official","midnight"] as const)("%s 切主机优先选择运行会话，返回不自动恢复空闲接管会话", async(theme)=>{
 const original=window.matchMedia;
 vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){} unobserve(){}});
 window.matchMedia=vi.fn().mockReturnValue({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()});
 setTheme(theme);
 try {
  const running={...session('outside-recent','2'),activeTurnId:'active',state:{...session('x','2').state,currentTurn:'in_progress' as const}};
  const data={...dashboard(),activitySessions:[...sessions,running]};
  vi.mocked(api.dashboard).mockResolvedValue(data);
  vi.mocked(api.session).mockImplementation(async id=>id===running.id?{...detail('B'),session:running}:detail(id));
  history.replaceState(null,'','/sessions/A');render(<App/>);
  await screen.findByRole('heading',{name:'会话A'});
  fireEvent.click(screen.getByRole('button',{name:'主机2 在线可用'}));
  await screen.findByRole('heading',{name:'会话outside-recent'});
  expect(location.pathname).toBe('/sessions/outside-recent');
  fireEvent.click(screen.getByRole('button',{name:'主机1 在线可用'}));
  await screen.findByRole('button',{name:'选择一个会话'});
  expect(location.pathname).toBe('/workbench/1');
  expect(api.command).not.toHaveBeenCalled();
 } finally {cleanup();setTheme('daylight');window.matchMedia=original;vi.unstubAllGlobals();}
});

it.each([['buzhoushan', true], ['daylight', true], ['buzhoushan', false]] as const)('ordinary messages do not enable subagent observation in theme %s desktop %s', async (theme, desktop) => {
 const original = window.matchMedia;
 window.matchMedia = (() => ({matches: desktop, addEventListener: () => {}, removeEventListener: () => {}})) as unknown as typeof window.matchMedia;
 try {
   act(() => setTheme(theme));
   const onSend = vi.fn().mockResolvedValue(undefined);
   render(<SessionInspector {...inspectorProps('A')} onSend={onSend}/>);
   fireEvent.change(screen.getByRole('textbox', {name: '发送给 Codex 的消息'}), {target: {value: '研究资料并验证结果'}});
   fireEvent.click(screen.getByRole('button', {name: '发送'}));
   await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
   expect(onSend.mock.calls[0][0]).toBe('研究资料并验证结果');
   expect(onSend.mock.calls[0][3]).toBeUndefined();
   expect(screen.queryByRole('button', {name: '子 Agent'})).toBeNull();
   expect(screen.queryByRole('region', {name: '子 Agent 进度'})).toBeNull();
 } finally {cleanup(); window.matchMedia = original; act(() => setTheme('daylight'));}
});

it('Buzhoushan shows running conversation normally while retaining both activity tabs',async ()=>{
 const original=window.matchMedia;
 window.matchMedia=(()=>({matches:true,addEventListener:()=>{},removeEventListener:()=>{}})) as unknown as typeof window.matchMedia;
 try {
  act(()=>setTheme('buzhoushan'));
  const props=inspectorProps('A');
  const running:SessionDetail={...props.detail,session:{...props.detail.session,activeTurnId:'active',state:{...props.detail.session.state,currentTurn:'in_progress',threadRuntime:'active'}},events:[{id:'reply',type:'item.completed',itemType:'agentMessage',actor:'agent',body:'正在检查布局',nativeTurnId:'active',nativeItemId:'reply',sessionSeq:1,occurredAt:'2026-10-13T00:00:00Z'}]};
  const view=render(<SessionInspector {...props} detail={running}/>);
  const main=view.container.querySelector('.conversation-viewport')!;
  expect(within(main as HTMLElement).getByText('正在检查布局')).toBeTruthy();
  expect(view.container.querySelector('.buzhou-heartbeat')).toBeNull();
  expect(await screen.findByRole('button',{name:'执行过程'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'人机对话'}));
  expect(within(view.container.querySelector('.buzhou-dock__chat') as HTMLElement).getByText('正在检查布局')).toBeTruthy();
  view.rerender(<SessionInspector {...props} detail={{...running,session:{...running.session,activeTurnId:undefined,state:{...running.session.state,currentTurn:'none',threadRuntime:'idle'}}}}/>);
  expect(within(main as HTMLElement).getByText('正在检查布局')).toBeTruthy();
  expect(view.container.querySelector('.buzhou-heartbeat')).toBeNull();
 } finally {cleanup();window.matchMedia=original;act(()=>setTheme('daylight'));}
});

it.each(['grok','qwen','kimi','cursor','codebuddy'] as const)('%s 图片能力可用时发送原始图片，不注入 Codex 设置；能力撤回时保留草稿并说明原因',async provider=>{
 const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
 localStorage.setItem("agentfleet.images:user-1:A",JSON.stringify([png]));
 const props=inspectorProps("A");
 props.detail={...props.detail,session:{...props.detail.session,provider,imageInputSupported:false}};
 const onSend=vi.fn().mockResolvedValue(undefined);
 const view=render(<SessionInspector {...props} onSend={onSend}/>);
 expect(screen.getByText('当前智能体暂不可接收图片，请检查其原生版本、模型及主机连接服务')).toBeTruthy();
 expect((screen.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(true);
 expect(screen.queryByText('请先在主机页更新连接服务，才能发送图片')).toBeNull();
 props.detail={...props.detail,session:{...props.detail.session,imageInputSupported:true}};
 view.rerender(<SessionInspector {...props} onSend={onSend}/>);
 await waitFor(()=>expect((screen.getByRole('button',{name:'发送'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByRole('button',{name:'发送'}));
 await waitFor(()=>expect(onSend).toHaveBeenCalledWith('',undefined,[png]));
 expect(localStorage.getItem('agentfleet.images:user-1:A')).toBeNull();
});

it('运行中可追加时不误报连接错误；同步期间保留草稿和写入保护，恢复后自动解除提示',async()=>{
 const props=inspectorProps('A');
 props.detail={...props.detail,session:{...props.detail.session,activeTurnId:'active',state:{...props.detail.session.state,currentTurn:'in_progress',threadRuntime:'active'}},writable:true};
 const onQueue=vi.fn(),onSteer=vi.fn();
 const view=render(<SessionInspector {...props} onQueue={onQueue} onSteer={onSteer}/>);
 const input=screen.getByRole('textbox',{name:'发送给 Codex 的消息'});
 fireEvent.change(input,{target:{value:'Keep this draft'}});
 expect(screen.getByText('任务执行中，可追加本轮或加入队列')).toBeTruthy();
 expect(screen.queryByText('请先检查会话连接与执行状态')).toBeNull();
 const syncing={...props.detail,writable:false,hostOnline:false,runtimeSyncUntil:Date.now()+15000,writeBlockedReason:'等待主机恢复在线并完成对账',session:{...props.detail.session,state:{...props.detail.session.state,reachability:'reconciling' as const}}};
 view.rerender(<SessionInspector {...props} detail={syncing} onQueue={onQueue} onSteer={onSteer}/>);
 expect(screen.getAllByText('主机连接正常，正在同步会话状态；同步后恢复发送').length).toBeGreaterThan(0);
 expect((screen.getByRole('button',{name:'追加本轮'}) as HTMLButtonElement).disabled).toBe(true);
 expect((input as HTMLTextAreaElement).value).toBe('Keep this draft');
 view.rerender(<SessionInspector {...props} onQueue={onQueue} onSteer={onSteer}/>);
 expect((screen.getByRole('button',{name:'追加本轮'}) as HTMLButtonElement).disabled).toBe(false);
 expect(screen.queryByText('主机连接正常，正在同步会话状态；同步后恢复发送')).toBeNull();
 expect(onQueue).not.toHaveBeenCalled();expect(onSteer).not.toHaveBeenCalled();
});

it("Claude 部分输入可点击选模型，与发送使用同步，不弹配置窗或调用模型", async()=>{
  const props=inspectorProps("A"),send=vi.fn(noop);
  props.detail={...props.detail,session:{...props.detail.session,provider:"claude",collaborationModes:["default","plan"],claudeModels:[{model:"claude-sonnet-test",displayName:"Sonnet test",efforts:["low","medium"]}]}};
  render(<SessionInspector {...props} onSend={send}/>);
  const input=screen.getByRole("textbox",{name:"发送给 Claude Code 的消息"}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:"/mo"}});
  fireEvent.click(await screen.findByRole("option",{name:/^\/model/}));
  expect(input.value).toBe("/model ");
  await waitFor(()=>expect((screen.getByRole("option",{name:"Sonnet test"}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("option",{name:"Sonnet test"}));
  await waitFor(()=>expect(input.value).toBe(""));
  expect(api.saveClaudePreferences).toHaveBeenCalledWith("A",{settings:{model:"claude-sonnet-test",mode:"default",effort:undefined,permissionMode:undefined},revision:0});
  expect(screen.queryByRole("dialog")).toBeNull();expect(screen.queryByText(/Claude Code 模型：/)).toBeNull();
  expect(document.querySelector('.runtime-settings-bar')?.textContent).toContain('Sonnet test');
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(input,{target:{value:"/logout"}});fireEvent.submit(input.form!);
  expect(screen.getByText(/此 Claude Code 终端命令尚未接入面板/)).toBeTruthy();expect(send).not.toHaveBeenCalled();
});
it("会话搜索命令从菜单直接打开，也能接受关键词", () => {
  const search = vi.fn(), send = vi.fn(noop);
  render(<SessionInspector {...inspectorProps("A")} onSearchSessions={search} onSend={send} />);
  const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "/r" } });
  fireEvent.click(screen.getByRole("option", { name: /^\/resume/ }));
  expect(search).toHaveBeenLastCalledWith("");
  expect(input.value).toBe("");
  fireEvent.change(input, { target: { value: "/search Shopify 文案" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(search).toHaveBeenLastCalledWith("Shopify 文案");
  expect(send).not.toHaveBeenCalled();
});

it("目标命令填入目标草稿，发送明确任务时才提交目标", async () => {
  const send = vi.fn(noop);
  render(<SessionInspector {...inspectorProps("A")} onSend={send} />);
  const input = screen.getByRole("textbox", { name: "发送给 Codex 的消息" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "/goal 完成移动端验证" } });
  fireEvent.submit(input.form!);
  expect((screen.getByPlaceholderText("输入目标…") as HTMLInputElement).value).toBe("完成移动端验证");
  expect(input.value).toBe("");
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "开始验证" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(send).toHaveBeenCalledWith("开始验证", undefined, undefined, { goal: "完成移动端验证" }));
});

it.each(["grok", "antigravity"] as const)("%s 会话只发送主机公布的命令，并走实际 turn.start 路径", async provider => {
  const nativeSession = { ...sessions[0]!, provider };
  const preferences = { revision: 0, settings: null, options: [], commands: [{ name: "workflow", description: "Workflow" }] };
  vi.mocked(api.dashboard).mockResolvedValue({ ...dashboard(), sessions: [nativeSession] });
  vi.mocked(api.session).mockResolvedValue({ ...detail("A"), session: nativeSession });
  if (provider === "grok") vi.mocked(api.grokPreferences).mockResolvedValue(preferences);
  else vi.mocked(api.antigravityPreferences).mockResolvedValue({ ...preferences, models: [], supported: true, observedAt: null });
  vi.mocked(api.command).mockResolvedValue({ command: { id: "native-command", type: "turn.start", state: "accepted", outcome: "pending", createdAt: nativeSession.lastActivityAt } });
  history.replaceState(null, "", "/sessions/A");
  render(<App />);
  const input = await screen.findByRole("textbox", { name: provider === "grok" ? "发送给 Grok Build 的消息" : "发送给 Antigravity 的消息" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "/unknown sample" } });
  fireEvent.submit(input.form!);
  expect(screen.getByText(/未识别，未向宿主机发送/)).toBeTruthy();
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "/work" } });
  fireEvent.click(await screen.findByRole("option", { name: /^\/workflow/ }));
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "/workflow runs" } });
  fireEvent.submit(input.form!);
  await waitFor(() => expect(api.command).toHaveBeenCalledWith("A", expect.objectContaining({ type: "turn.start", payload: expect.objectContaining({ prompt: "/workflow runs" }) })));
});

it("旧主机 Claude 快捷命令不能绕过能力校验",async()=>{
  const props=inspectorProps("A"),send=vi.fn(noop);
  props.detail={...props.detail,session:{...props.detail.session,provider:"claude",collaborationModes:[]}};
  render(<SessionInspector {...props} onSend={send}/>);
  const input=screen.getByRole("textbox",{name:"发送给 Claude Code 的消息"}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:"/plan on"}});fireEvent.submit(input.form!);
  expect(screen.getByRole('alert').textContent).toContain('需要 Agent 0.30.57');
  expect(api.saveClaudePreferences).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();expect(input.value).toBe('/plan on');
});
it("运行中修改 Claude 强度只保存下次配置，不进入追加或排队链路",async()=>{
 const props=inspectorProps('A'),send=vi.fn(noop),queue=vi.fn(noop),steer=vi.fn(noop);
 props.detail={...props.detail,session:{...props.detail.session,provider:'claude',collaborationModes:['default','plan'],claudeModels:[{model:'claude-test',displayName:'Claude test',efforts:['low','high']}],activeTurnId:'running',state:{...props.detail.session.state,currentTurn:'in_progress'}}};
 render(<SessionInspector {...props} onSend={send} onQueue={queue} onSteer={steer}/>);
 const input=screen.getByRole('textbox',{name:'发送给 Claude Code 的消息'}) as HTMLTextAreaElement;
 await waitFor(()=>expect(screen.queryByText('请先读取 Grok 会话配置')).toBeNull());
 fireEvent.change(input,{target:{value:'/effort high'}});
 await waitFor(()=>expect((screen.getByRole('option',{name:'high'}) as HTMLButtonElement).disabled).toBe(false));
 expect(screen.queryByRole('button',{name:'加入队列'})).toBeNull();expect(screen.queryByRole('button',{name:'追加本轮'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'确认'}));
 await waitFor(()=>expect(input.value).toBe(''));
 expect(api.saveClaudePreferences).toHaveBeenCalledWith('A',expect.objectContaining({settings:expect.objectContaining({effort:'high'})}));
 expect(send).not.toHaveBeenCalled();expect(queue).not.toHaveBeenCalled();expect(steer).not.toHaveBeenCalled();
});

it("目录提醒独立于确认数量，且不会把目录绑定到旧会话", async () => {
  const item = { id: "m:/repo", projectId: "p", projects: [{id:"p",alias:"项目2",provider:"claude" as const,cwd:"/repo",worktree:true}], previewSupported:false, machineId: "m", machineName: "主机2", projectAlias: "项目2", path: "/repo/worktree", provider: "claude" as const, checkedAt: new Date().toISOString() };
  vi.mocked(api.dashboard).mockResolvedValue({ ...dashboard(), sessions: [sessions[0]!], pendingCommits: [item],
    stats: { ...dashboard().stats, approvals: 1 }, pendingApprovals: [{ id: "confirm", logicalSessionId: "A", type: "command", summary: "运行检查", machineName: "主机1", projectAlias: "项目1", risk: "medium" } as Approval] });
  render(<App />);
  const nav = await screen.findByRole("navigation", { name: "主导航" });
  fireEvent.click(within(nav).getByRole("button", { name: /待处理.*1/ }));
  expect(screen.getByText("需要确认")).toBeTruthy();
  expect(screen.getByRole("heading",{name:"改动提醒"})).toBeTruthy();
  expect(screen.getByText("此目录有未提交改动。")).toBeTruthy();
  expect(screen.queryByText("修复分页")).toBeNull();
  expect(api.session).not.toHaveBeenCalledWith("B", expect.any(AbortSignal));
  expect(api.decideApproval).not.toHaveBeenCalled();
});


it("忽略当前改动只移除当前提醒和计数，刷新保持生效，新改动重新显示", async () => {
  const item = { id: "m:/repo", projectId: "p", projects: [], previewSupported:false, machineId: "m", machineName: "主机2", projectAlias: "项目2", path: "/repo", provider: "claude" as const, checkedAt: new Date().toISOString(), dismissalToken: "a".repeat(64) };
  const data = { ...dashboard(), pendingCommits: [item], stats: { ...dashboard().stats, approvals: 0 }, pendingApprovals: [] };
  vi.mocked(api.dashboard).mockResolvedValue(data);
  vi.mocked(api.dismissPendingCommit).mockImplementation(async () => { vi.mocked(api.dashboard).mockResolvedValue({ ...data, pendingCommits: [] }); return {ok: true}; });
  const page = render(<App />);
  const nav = await screen.findByRole("navigation", { name: "主导航" });
  fireEvent.click(within(nav).getByRole("button", { name: "待处理" }));
  const before = vi.mocked(api.session).mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "忽略当前改动" }));
  await screen.findByText("暂无待处理事项");
  expect(api.dismissPendingCommit).toHaveBeenCalledWith(item.id, item.dismissalToken);
  expect(api.decideApproval).not.toHaveBeenCalled();
  expect(vi.mocked(api.session).mock.calls.length).toBe(before);
  expect(within(nav).queryByRole("button", { name: /待处理.*1/ })).toBeNull();
  page.unmount(); render(<App />);
  await screen.findByText("暂无待处理事项");
  cleanup();
  vi.mocked(api.dashboard).mockResolvedValue({ ...data, pendingCommits: [{ ...item, dismissalToken: "b".repeat(64) }] });
  render(<App />);
  await screen.findByRole("button", { name: "忽略当前改动" });
  expect(screen.getByRole("heading",{name:"项目2"})).toBeTruthy();
});

it("忽略失败保留卡片并显示错误，旧版 Agent 不允许永久忽略", async () => {
  const item = { id: "m:/repo", projectId: "p", projects: [], previewSupported:false, machineId: "m", machineName: "主机", projectAlias: "项目", path: "/repo", provider: "codex" as const, checkedAt: new Date().toISOString(), dismissalToken: "a".repeat(64) };
  const onDismiss = vi.fn().mockRejectedValue(new Error("提醒已变化，请刷新后重试"));
  const onOpen = vi.fn();
  const props = { approvals: [], pendingCommits: [item], onOpen, onBack: vi.fn(), onDismiss };
  const view = render(<ApprovalsView {...props} />);
  fireEvent.click(screen.getByRole("button", {name: "忽略当前改动"}));
  await screen.findByRole("alert");
  expect(screen.getByRole("heading",{name:"项目"})).toBeTruthy(); expect(onOpen).not.toHaveBeenCalled();
  view.rerender(<ApprovalsView {...props} pendingCommits={[{...item, dismissalToken: undefined}]} />);
  expect((screen.getByRole("button", {name: "忽略当前改动"}) as HTMLButtonElement).disabled).toBe(true);
});

it('未接管且仅运行状态未知的会话不显示任务失败横幅或无效恢复入口',()=>{
 const props=inspectorProps('A');
 props.detail={...props.detail,writable:false,hostOnline:true,writeBlockedReason:'先接管并同步这个宿主机会话',session:{...props.detail.session,provider:'antigravity',state:{...props.detail.session.state,ownership:'claimable',threadRuntime:'unknown',currentTurn:'unknown',unknownFreeze:false}}};
 render(<SessionInspector {...props}/>);
 expect(screen.queryByText('上一次任务的结果尚未确认')).toBeNull();
 expect(screen.queryByRole('button',{name:'重试恢复'})).toBeNull();
 expect(screen.getAllByText('先接管并同步这个宿主机会话').length).toBeGreaterThan(0);
});

it("opens the conclusion timeline from the active session menu and returns to the same conversation", async () => {
  history.replaceState(null, "", "/sessions/A");
  vi.mocked(api.conclusions).mockResolvedValue({title:"会话A",provider:"codex",items:[],next:null,backfilling:false});
  render(<App />);
  fireEvent.click(await screen.findByLabelText("更多会话操作"));
  expect(screen.queryByRole("link", {name:"Swarm 看板"})).toBeNull();
  const link = screen.getByRole("link", {name:"结论时间轴"});
  expect(link.getAttribute("href")).toBe("/sessions/A/conclusions");
  fireEvent.click(link);
  await screen.findByText("还没有已同步的结论", {}, {timeout: 4000});
  expect(location.pathname).toBe("/sessions/A/conclusions");
  fireEvent.click(screen.getByRole("button", {name:"返回会话"}));
  await screen.findByLabelText("更多会话操作");
  expect(location.pathname).toBe("/sessions/A");
});

it("opens the Swarm board from an Antigravity session and returns to it", async () => {
  history.replaceState(null, "", "/sessions/A");
  const active = detail("A");
  vi.mocked(api.session).mockResolvedValue({...active, session:{...active.session,provider:"antigravity"}});
  vi.mocked(api.antigravityPreferences).mockResolvedValue({settings:null,revision:0,options:[],models:[],supported:true,observedAt:null});
  vi.mocked(api.swarmBoard).mockResolvedValue({provider:"antigravity",board:null});
  render(<App/>);
  fireEvent.click(await screen.findByLabelText("更多会话操作"));
  const link = screen.getByRole("link", { name: "Swarm 看板" });
  expect(link.getAttribute("href")).toBe("/sessions/A/swarm");
  fireEvent.click(link);
  await screen.findByText(/尚无 Swarm/, {}, {timeout: 4000});
  expect(location.pathname).toBe("/sessions/A/swarm");
  fireEvent.click(screen.getByRole("button", {name:"返回会话"}));
  await screen.findByLabelText("更多会话操作");
  expect(location.pathname).toBe("/sessions/A");
});

it.each(["codex", "claude", "qwen", "kimi", "codebuddy", "grok", "antigravity", "devin"] as const)("%s keeps supported actions available during a verified routine sync", async provider => {
  const props = inspectorProps("A");
  const blocked = {allowed:false, reasonCode:"MACHINE_OFFLINE", message:"等待主机重新连接"};
  props.detail = {...props.detail, writable:false, runtimeSyncUntil:Date.now()+15000,
    writeBlockedReason:"等待主机恢复在线并完成对账", session:{...props.detail.session, provider,
      actions:{steer:blocked,queue:blocked}, activeTurnId:"current", state:{...props.detail.session.state,
        currentTurn:"in_progress",threadRuntime:"active",reachability:"reconciling"}}};
  vi.mocked(api.antigravityPreferences).mockResolvedValue({settings:null,revision:0,options:[],models:[],supported:true,observedAt:null});
  vi.mocked(api.devinPreferences).mockResolvedValue({settings:null,revision:0,options:[],models:[],supported:true,observedAt:null});
  const steer = vi.fn().mockRejectedValue(new Error("Turn changed"));
  const view = render(<SessionInspector {...props} onSteer={steer}/>);
  const input = await screen.findByRole("textbox", {name:/发送给 .* 的消息/});
  fireEvent.change(input,{target:{value:"Check results"}});
  const button = screen.getByRole("button",{name:"追加本轮"}) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  expect((screen.getByRole("button",{name:"加入队列"}) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(()=>expect(steer).toHaveBeenCalledOnce());
  expect((input as HTMLTextAreaElement).value).toBe("Check results");
  view.rerender(<SessionInspector {...props} detail={{...props.detail, runtimeSyncUntil:null}} onSteer={steer}/>);
  const offline = screen.queryByRole("button",{name:"追加本轮"}) as HTMLButtonElement | null;
  expect(offline === null || offline.disabled).toBe(true);
  expect((screen.getByRole("button",{name:"加入队列"}) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps only queue available for an agent without native steering during routine sync", async () => {
  const props = inspectorProps("A");
  props.detail = {...props.detail, writable:false, runtimeSyncUntil:Date.now()+15000,
    writeBlockedReason:"等待主机恢复在线并完成对账", session:{...props.detail.session, provider:"claude",
      actions:{steer:{allowed:false,reasonCode:"AGENT_CAPABILITY_UNAVAILABLE",message:null},queue:{allowed:false,reasonCode:"SESSION_RECONCILING",message:null}},
      activeTurnId:"current", state:{...props.detail.session.state,currentTurn:"in_progress",threadRuntime:"active",reachability:"reconciling"}}};
  const queue = vi.fn().mockResolvedValue(undefined);
  render(<SessionInspector {...props} onQueue={queue}/>);
  fireEvent.change(await screen.findByRole("textbox",{name:/发送给 .* 的消息/}), {target:{value:"Follow up"}});
  expect(screen.queryByRole("button",{name:"追加本轮"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"加入队列"}));
  await waitFor(()=>expect(queue).toHaveBeenCalledOnce());
});
