// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NativeSessionActions } from "./components/NativeSessionActions";
import { CodexOperationsPanel } from "./components/CodexOperationsPanel";
import { api } from "./lib/api";
import { setLocale, t } from "./i18n";
import type { CommandReceipt, FleetSession, Machine, HostOperation } from "./lib/types";
vi.mock("./lib/api", () => ({ api: { hostCodexOperation: vi.fn(), command: vi.fn() } }));
afterEach(cleanup); beforeEach(() => vi.clearAllMocks());
const session = { id: "s", nativeThreadId: "thread", executionSegmentId: "segment", threadControlVersion: 4, projectLeaseVersion: 2, activeTurnId: null, actions: { manage: { allowed: true } } } as FleetSession;

it("reading usage is explicit and unavailable telemetry is not rendered as zero", async () => {
  vi.mocked(api.command).mockResolvedValue({ command: { id: "request" } as CommandReceipt });
  const changed = vi.fn();
  const view = render(<CodexOperationsPanel session={session} commands={[]} onChanged={changed} />);
  fireEvent.click(screen.getByText("Codex 工具与账号", { selector: "summary > span" }));
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "读取官方用量" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ type: "codex.manage", payload: { operation: "usage.read", arguments: { scope: "account" } } }));
  view.rerender(<CodexOperationsPanel session={session} commands={[{ id: "request", type: "codex.manage", createdAt: "now", state: "applied", codexResult: { operation: "usage.read", status: "unavailable", rows: [] } } as CommandReceipt]} onChanged={changed} />);
  expect(screen.getByText("当前账号未返回此项数据，无法据此计算用量。")).toBeTruthy();
});

it("reset credit consumption requires a separate explicit confirmation and exact session precondition", async () => {
  vi.mocked(api.command).mockResolvedValue({ command: { id: "reset" } as CommandReceipt });
  render(<CodexOperationsPanel session={session} commands={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByText("Codex 工具与账号", { selector: "summary > span" }));
  fireEvent.change(screen.getByLabelText("操作"), { target: { value: "resetCard.consume" } });
  const button = screen.getByRole("button", { name: "使用重置卡" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "确认在此宿主机执行所选操作" })); fireEvent.click(button);
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ payload: { operation: "resetCard.consume", arguments: { confirmed: true } }, precondition: { nativeThreadId: "thread", executionSegmentId: "segment", threadControlVersion: 4, projectLeaseVersion: 2, expectedActiveTurnId: null } }));
});

it("unknown prior receipt blocks another mutation", () => {
  render(<CodexOperationsPanel session={session} commands={[{ id: "old", type: "codex.manage", createdAt: "now", state: "unknown" } as CommandReceipt]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByText("Codex 工具与账号", { selector: "summary > span" }));
  expect((screen.getByRole("button", { name: "等待主机回执" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.command).not.toHaveBeenCalled();
});

it("experimental interfaces require opt-in and live settings carry the exact active turn", async () => {
  vi.mocked(api.command).mockResolvedValue({ command: { id: "live" } as CommandReceipt });
  render(<CodexOperationsPanel session={{ ...session, activeTurnId: "active-turn" }} commands={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByText("Codex 工具与账号", { selector: "summary > span" }));
  expect(screen.queryByRole("option", { name: "实验：调整当前任务设置" })).toBeNull();
  fireEvent.click(screen.getByLabelText("显示已验证的 Codex 实验接口"));
  fireEvent.change(screen.getByLabelText("操作"), { target: { value: "turn.settings" } });
  fireEvent.change(screen.getByLabelText("模型名称（留空不改）"), { target: { value: "advertised-model" } });
  fireEvent.click(screen.getByLabelText("确认在此宿主机执行所选操作"));
  fireEvent.click(screen.getByRole("button", { name: "实验：调整当前任务设置" }));
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ payload: { operation: "turn.settings", arguments: { model: "advertised-model", confirmed: true, experimental: true } }, precondition: expect.objectContaining({ expectedActiveTurnId: "active-turn" }) }));
});


it("fork range requires a native task and preserves the exact target in the request", async () => {
  vi.mocked(api.command).mockResolvedValue({ command: { id: "fork" } as CommandReceipt });
  const target = { ...session, title: "source", actions: { ...session.actions, fork: { allowed: true } } } as FleetSession;
  const view = render(<NativeSessionActions session={target} pending={false} onChanged={vi.fn()} request={{ action: "fork", args: "", nonce: 1 }} />);
  fireEvent.change(screen.getByLabelText("分支历史范围"), { target: { value: "before" } });
  const button = screen.getByRole("button", { name: "确认从当前历史创建分支" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("原生任务 Turn ID"), { target: { value: "task-boundary" } });
  fireEvent.click(button);
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ type: "thread.fork", payload: { beforeTurnId: "task-boundary" }, precondition: expect.objectContaining({ nativeThreadId: "thread", expectedActiveTurnId: null }) }));
  view.rerender(<NativeSessionActions session={{ ...target, id: "another", actions: { fork: { allowed: true } } } as FleetSession} pending={false} onChanged={vi.fn()} request={{ action: "fork", args: "", nonce: 2 }} />);
  expect(screen.queryByLabelText("原生任务 Turn ID")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "确认从当前历史创建分支" }));
  await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2));
  expect(api.command).toHaveBeenLastCalledWith("another", expect.objectContaining({ payload: {} }));
});


it("goal management defaults to paused and has no autonomous activation option", async () => {
  vi.mocked(api.command).mockResolvedValue({ command: { id: "goal" } as CommandReceipt });
  render(<CodexOperationsPanel session={session} commands={[]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByText("Codex 工具与账号", { selector: "summary > span" }));
  fireEvent.change(screen.getByLabelText("操作"), { target: { value: "goal.set" } });
  expect((screen.getByLabelText("目标状态") as HTMLSelectElement).value).toBe("paused");
  expect(screen.queryByRole("option", { name: "进行中" })).toBeNull();
  fireEvent.change(screen.getByLabelText("目标内容（可留空保留原目标）"), { target: { value: "Verify the project" } });
  fireEvent.click(screen.getByRole("button", { name: "设置或调整目标" }));
  await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
  expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ payload: { operation: "goal.set", arguments: { objective: "Verify the project", status: "paused" } } }));
});

it("host account management needs only a host and preserves explicit confirmation", async () => {
 const machine={id:"host",reachability:"live",maintenanceCapabilities:["codex.host"]} as Machine;
 vi.mocked(api.hostCodexOperation).mockResolvedValue({id:"host-result",type:"codex.host",state:"accepted"} as HostOperation);
 render(<CodexOperationsPanel machine={machine} onChanged={vi.fn()}/>);
 fireEvent.click(screen.getByText("Codex 工具与账号",{selector:"summary > span"}));
 expect(screen.queryByRole("option",{name:"当前会话"})).toBeNull();
 expect(screen.queryByRole("option",{name:"查看目标与预算进度"})).toBeNull();
 expect(api.hostCodexOperation).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText("操作"),{target:{value:"account.logout"}});
 expect((screen.getByRole("button",{name:"退出原生账号"}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByLabelText("确认在此宿主机执行所选操作"));
 fireEvent.click(screen.getByRole("button",{name:"退出原生账号"}));
 await waitFor(()=>expect(api.hostCodexOperation).toHaveBeenCalledWith("host",{operation:"account.logout",arguments:{confirmed:true}},expect.any(String)));
 expect(api.command).not.toHaveBeenCalled();
});


it.each(["sections.read", "plugin.catalog", "mcp.catalog"] as const)("preserves native and user row names in %s across UI languages", async operation => {
  await setLocale("en");
  try {
    vi.mocked(api.command).mockResolvedValue({ command: { id: "names" } as CommandReceipt });
    const changed = vi.fn();
    const view = render(<CodexOperationsPanel session={session} commands={[]} onChanged={changed} initialOperation={operation} />);
    fireEvent.click(screen.getByText(t("Codex 工具与账号"), { selector: "summary > span" }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    view.rerender(<CodexOperationsPanel session={session} commands={[{ id: "names", type: "codex.manage", createdAt: "now", state: "applied", codexResult: { operation, status: "available", rows: [{ name: "保存", status: "计划模式", detail: "用户原文：保存" }] } } as CommandReceipt]} onChanged={changed} initialOperation={operation} />);
    expect(view.container.querySelector("dt")?.firstChild?.textContent).toBe("保存");
    expect(view.container.querySelector("dt small")?.textContent).toBe("计划模式");
    expect(view.container.querySelector("dd")?.textContent).toBe("用户原文：保存");
    expect(screen.getByText(t("宿主机返回") + ": " + t("已读取"))).toBeTruthy();
  } finally { await setLocale("zh-CN"); }
});

it('expired host reset-card read shows a localized auth error instead of a stale waiting notice', async () => {
 const machine={id:'host',reachability:'live',maintenanceCapabilities:['codex.host']} as Machine;
 const changed=vi.fn();vi.mocked(api.hostCodexOperation).mockResolvedValue({id:'cards',state:'accepted'} as HostOperation);
 const view=render(<CodexOperationsPanel machine={machine} initialOperation="resetCards.read" onChanged={changed}/>);
 fireEvent.click(screen.getByText('Codex 工具与账号',{selector:'summary > span'}));
 fireEvent.click(screen.getByRole('button',{name:'查看重置卡'}));
 await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
 expect(screen.getByText('请求已提交，正在等待宿主机回执。')).toBeTruthy();
 view.rerender(<CodexOperationsPanel machine={machine} initialOperation="resetCards.read" onChanged={changed} hostOperations={[{id:'cards',type:'codex.host',state:'failed',error:{code:'APP_SERVER_RPC_ERROR',message:'401 Unauthorized {"code":"token_expired"}'}} as HostOperation]}/>);
 expect(screen.getByRole('alert').textContent).toBe(t('Codex 登录凭据已过期，请在此主机重新授权 ChatGPT 账号后重试。'));
 expect(screen.queryByText('请求已提交，正在等待宿主机回执。')).toBeNull();
 expect((screen.getByRole('button',{name:'查看重置卡'}) as HTMLButtonElement).disabled).toBe(false);
});
it('a completed host operation without result does not keep a waiting notice', async () => {
 const machine={id:'host',reachability:'live',maintenanceCapabilities:['codex.host']} as Machine;
 const changed=vi.fn();vi.mocked(api.hostCodexOperation).mockResolvedValue({id:'cards',state:'accepted'} as HostOperation);
 const view=render(<CodexOperationsPanel machine={machine} initialOperation="resetCards.read" onChanged={changed}/>);
 fireEvent.click(screen.getByText('Codex 工具与账号',{selector:'summary > span'}));fireEvent.click(screen.getByRole('button',{name:'查看重置卡'}));
 await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
 view.rerender(<CodexOperationsPanel machine={machine} initialOperation="resetCards.read" onChanged={changed} hostOperations={[{id:'cards',type:'codex.host',state:'succeeded'} as HostOperation]}/>);
 expect(screen.queryByText('请求已提交，正在等待宿主机回执。')).toBeNull();
});

it('provider selection carries the inspected catalog version and requires fresh confirmation', async () => {
 const machine={id:'host',reachability:'live',maintenanceCapabilities:['codex.host']} as Machine;
 const changed=vi.fn();vi.mocked(api.hostCodexOperation).mockResolvedValue({id:'providers',state:'accepted'} as HostOperation);
 const view=render(<CodexOperationsPanel machine={machine} initialOperation="providers.read" onChanged={changed}/>);
 fireEvent.click(screen.getByText('Codex 工具与账号',{selector:'summary > span'}));
 fireEvent.click(screen.getByRole('button',{name:'查看模型提供方配置'}));
 await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
 view.rerender(<CodexOperationsPanel machine={machine} initialOperation="providers.read" onChanged={changed} hostOperations={[{id:'providers',type:'codex.host',state:'succeeded',createdAt:'2026-11-23',updatedAt:'2026-11-23',result:{codexResult:{operation:'providers.read',status:'available',rows:[{name:'version',detail:'a'.repeat(64),status:''},{name:'default',detail:'openai',status:'可修改'},{name:'custom',detail:'Example gateway',status:'customGateway · 可编辑'}]}}} as HostOperation]}/>);
 fireEvent.click(screen.getByRole('button',{name:'设为默认: Example gateway'}));
 const submit=screen.getByRole('button',{name:'设置默认模型提供方'});
 expect((submit as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByLabelText('确认在此宿主机执行所选操作'));
 fireEvent.click(submit);
 await waitFor(()=>expect(api.hostCodexOperation).toHaveBeenLastCalledWith('host',{operation:'providers.default',arguments:{providerId:'custom',version:'a'.repeat(64),confirmed:true}},expect.any(String)));
});

it('queue view only offers native queue operations and reads without starting a turn', async () => {
 vi.mocked(api.command).mockResolvedValue({command:{id:'native-queue'} as CommandReceipt});
 render(<CodexOperationsPanel session={session} queueOnly initialOperation="nativeQueue.read" onChanged={vi.fn()}/>);
 const options=Array.from((screen.getByLabelText('操作') as HTMLSelectElement).options).map(o=>o.value);
 expect(options.sort()).toEqual(['nativeQueue.delete','nativeQueue.read','nativeQueue.reorder','nativeQueue.update']);
 fireEvent.click(screen.getByText('Codex 工具与账号',{selector:'summary > span'}));
 fireEvent.click(screen.getByRole('button',{name:'实验：查看原生队列'}));
 await waitFor(()=>expect(api.command).toHaveBeenCalledWith(session.id,expect.objectContaining({type:'codex.manage',payload:{operation:'nativeQueue.read',arguments:{experimental:true}}})));
});
