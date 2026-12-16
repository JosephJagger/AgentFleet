// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UsageButton } from "./components/UsageButton";
import { UsageView } from "./components/UsageView";
import { api } from "./lib/api";
import type { UsageSummary } from "./lib/usage";
import { setLocale } from "./i18n";
vi.mock("./lib/api",()=>({api:{usage:vi.fn(),hostOperation:vi.fn(),refreshQuota:vi.fn()}}));
const counts={inputTokens:800,outputTokens:200,cachedInputTokens:300,reasoningOutputTokens:100,totalTokens:1000};
const data:UsageSummary={scope:"project",recorded:counts,quotaCycle:null,observedSessions:1,totalSessions:3,firstObservedAt:"2026-09-10T00:00:00Z",lastObservedAt:"2026-09-10T00:00:00Z",coverage:"observed-only",discontinuities:0,last:null,nativeTotal:null,modelContextWindow:null,topWeeklyProjects:null,topWeeklySessions:null,topProjects:[],topSessions:[{id:"s1",title:"Example task",totalTokens:1000}],accounts:[{sourceMachine:"Demo host",identityKnown:true,observedAt:new Date().toISOString(),stale:false,credits:{balance:"2350.5",hasCredits:true,unlimited:false},windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:62,remainingPercent:38,resetsAt:1900000000}]}]};
beforeEach(()=>{
 setLocale("zh-CN");
 if(!HTMLDialogElement.prototype.showModal)Object.defineProperty(HTMLDialogElement.prototype,"showModal",{configurable:true,writable:true,value:function(){}});
 if(!HTMLDialogElement.prototype.close)Object.defineProperty(HTMLDialogElement.prototype,"close",{configurable:true,writable:true,value:function(){}});
 vi.spyOn(HTMLDialogElement.prototype,"showModal").mockImplementation(function(this:HTMLDialogElement){this.setAttribute("open","");});
 vi.spyOn(HTMLDialogElement.prototype,"close").mockImplementation(function(this:HTMLDialogElement){this.removeAttribute("open");});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.resetAllMocks();});
it("separates shared remaining quota from measured project tokens and opens the consuming session",async()=>{
 vi.mocked(api.usage).mockResolvedValue(data);const select=vi.fn();render(<UsageButton scope="project" id="p1" onSession={select}/>);
 fireEvent.click(await screen.findByRole("button",{name:/总消耗/}));
 expect(await screen.findByRole("dialog",{name:"用量与剩余额度"})).toBeTruthy();
 expect(screen.getByText("2,350.5 点")).toBeTruthy();
 expect(screen.getByText("已用 62% · 剩余 38%")).toBeTruthy();expect(screen.getByText("已获取 1 / 3 个会话")).toBeTruthy();
 fireEvent.click(screen.getByRole("button",{name:"Example task"}));expect(select).toHaveBeenCalledWith("s1");
});
it("does not turn missing telemetry into zero or retain another scope's result",async()=>{
 vi.mocked(api.usage).mockResolvedValueOnce(data).mockResolvedValue({...data,recorded:null,accounts:[],topSessions:[]});
 const view=render(<UsageButton scope="project" id="p1"/>);await screen.findByRole("button",{name:/总消耗/});
 view.rerender(<UsageButton scope="session" id="s2"/>);await screen.findByRole("button",{name:/总消耗 — tokens/});
 fireEvent.click(screen.getByRole("button",{name:/总消耗 — tokens/}));expect(await screen.findByText(/未获取不代表零消耗/)).toBeTruthy();expect(screen.queryByText("已用 62% · 剩余 38%")).toBeNull();
});
it("labels stale account snapshots and English UI explicitly",async()=>{
 await setLocale("en");vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],stale:true}]});
 render(<UsageButton scope="machine" id="m1"/>);fireEvent.click(await screen.findByRole("button",{name:/Weekly quota\s*38%/}));
 expect(await screen.findByText(/Out of date/)).toBeTruthy();expect(screen.getByText("Account quota")).toBeTruthy();
});

it("resumes quota polling from the visible refresh without a second request at the old deadline", async () => {
  vi.useFakeTimers();
  try {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.mocked(api.usage).mockResolvedValue({...data, scope:"machine"});
    render(<UsageButton scope="machine" id="m1"/>);
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await tick(1000);
    hidden.mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await tick(58_900);
    expect(api.usage).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await tick(101);
    expect(api.usage).toHaveBeenCalledTimes(2);
    await tick(30_000);
    expect(api.usage).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it("reuses only the same host's recent quota and refreshes when its details open", async () => {
  vi.mocked(api.usage).mockImplementation(async (_scope, id) => ({
    ...data, scope:"machine", accounts:data.accounts.map(account => ({
      ...account, windows:account.windows.map(window => ({...window, remainingPercent:id === "a" ? 38 : 74})),
    })),
  }));
  const view = render(<UsageButton scope="machine" id="a"/>);
  await screen.findByRole("button", {name:/38%/});
  view.rerender(<UsageButton scope="machine" id="b"/>);
  await screen.findByRole("button", {name:/74%/});
  view.rerender(<UsageButton scope="machine" id="a"/>);
  const restored = await screen.findByRole("button", {name:/38%/});
  expect(api.usage).toHaveBeenCalledTimes(2);
  fireEvent.click(restored);
  await waitFor(() => expect(api.usage).toHaveBeenCalledTimes(3));
});

it("keeps quota discoverable with multiple model windows and no session token reports",async()=>{
 const account={...data.accounts[0],windows:[data.accounts[0].windows[0],{...data.accounts[0].windows[0],bucket:"model-specific",usedPercent:0,remainingPercent:100}]};
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",recorded:null,accounts:[account]});
 render(<UsageButton scope="machine" id="m1"/>);
 expect(await screen.findByRole("button",{name:/周额度\s*38%/})).toBeTruthy();
});
it("shows a temporary reset forecast only when supplied, and displays native reset cards",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",resetPrediction:{kind:"temporary-reset",signal:"announced" as const,publishedAt:"2026-09-23T12:00:00Z",evidence:"reset announced",expectedAt:"2026-09-24T12:00:00Z",observedAt:"2026-09-23T12:00:00Z",sourceUrl:"https://x.com/thsottiaux/status/123"},accounts:[{...data.accounts[0],resetCardsAvailable:2}]});
 render(<UsageButton scope="machine" id="m1"/>);
 fireEvent.click(await screen.findByRole("button",{name:/周额度\s*38%/}));
 expect(await screen.findByText(/已宣布将重置/)).toBeTruthy();
 expect(screen.getByText("可用重置卡 2 张")).toBeTruthy();
 expect(screen.getByRole("button",{name:"查看消息时间轴"})).toBeTruthy();
});
it("host card shows positive credits before a forecast, then the forecast when credits reach zero",async()=>{
 const prediction={kind:"temporary-reset" as const,signal:"announced" as const,publishedAt:"2026-09-23T12:00:00Z",evidence:"reset announced",expectedAt:"2026-09-24T12:00:00Z",observedAt:"2026-09-23T12:00:00Z",sourceUrl:"https://example.test/forecast"};
 vi.mocked(api.usage).mockResolvedValueOnce({...data,scope:"machine",resetPrediction:prediction}).mockResolvedValue({...data,scope:"machine",resetPrediction:prediction,accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}]});
 const view=render(<UsageButton scope="machine" id="m1"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 expect(within(card).getByText("2,350.5")).toBeTruthy();
 expect(within(card).queryByText("临时重置预测")).toBeNull();
 document.dispatchEvent(new Event("visibilitychange"));
 await waitFor(()=>expect(within(card).getByText("临时重置预测")).toBeTruthy());
 expect(within(card).getByText(/已宣布将重置/)).toBeTruthy();
 expect(within(card).queryByText("点数余额")).toBeNull();
 view.unmount();
});
it("host card states that no forecast is available when credits are zero or unreported",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}]});
 const view=render(<UsageButton scope="machine" id="m1"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 expect(within(card).getByText("暂无预测")).toBeTruthy();
 view.unmount();
});

it("page polling never requests host quota; host refresh requires an explicit click",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine"});
 vi.mocked(api.refreshQuota).mockResolvedValue({requested:true});
 render(<UsageButton scope="machine" id="m1"/>);
 fireEvent.click(await screen.findByRole("button",{name:/周额度\s*38%/}));expect(api.hostOperation).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"刷新额度"}));
 expect(await screen.findByText("已请求主机刷新，结果以更新时间为准。")).toBeTruthy();expect(api.refreshQuota).toHaveBeenCalledWith("m1");
});
it("opening usage refreshes host consumption without waiting for the polling interval",async()=>{
 vi.mocked(api.usage).mockResolvedValueOnce({...data,scope:"session"}).mockResolvedValue({...data,scope:"session",recorded:{...counts,totalTokens:2500}});
 render(<UsageButton scope="session" id="s1"/>);
 fireEvent.click(await screen.findByRole("button",{name:/总消耗/}));
 await waitFor(()=>expect(api.usage).toHaveBeenCalledTimes(2));
 expect(await screen.findByText("2,500")).toBeTruthy();
});
it("shows the quota reset cycle and never substitutes a rolling week for an unknown reset",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,quotaCycle:{startsAt:"2026-09-03T12:34:00Z",resetsAt:"2026-09-10T12:34:00Z",recordedTokens:42,boundaryIncomplete:true}});
 render(<UsageButton scope="session" id="cycle"/>);fireEvent.click(await screen.findByRole("button",{name:/总消耗/}));
 expect(await screen.findByText("42")).toBeTruthy();expect(screen.getByText(/跨越重置时刻/)).toBeTruthy();expect(screen.queryByText("近 7 个 UTC 日期")).toBeNull();
});

it("shows both quota windows and separate total and cycle project rankings",async()=>{
 const quotaCycle={startsAt:"2026-09-03T12:34:00Z",resetsAt:"2026-09-10T12:34:00Z",recordedTokens:20,boundaryIncomplete:false};
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",quotaCycle,accounts:[{...data.accounts[0],windows:[...data.accounts[0].windows,{bucket:"codex",window:"primary",windowMinutes:300,usedPercent:15,remainingPercent:85,resetsAt:1900000100}]}],topProjects:[{id:"old",title:"Old project",totalTokens:1000}],topWeeklyProjects:[{id:"new",title:"Active project",totalTokens:20}]});
 render(<UsageButton scope="machine" id="m1"/>);
 const button=await screen.findByRole("button",{name:/周额度\s*38%/});
 expect(button.textContent).toMatch(/5 小时额度\s*85%/);
 expect(button.textContent?.match(/下次重置/g)?.length).toBe(2);
 fireEvent.click(button);
 expect(await screen.findByText("项目累计")).toBeTruthy();
 expect(screen.getByText("项目本周")).toBeTruthy();
 expect(screen.getByText("Active project")).toBeTruthy();
});

it("shows a dedicated host usage page with weekly cache rates and opens sessions",async()=>{
 const cycle={startsAt:"2026-09-04T00:00:00Z",resetsAt:"2026-09-11T00:00:00Z",recordedTokens:70,inputTokens:56,cachedInputTokens:21,boundaryIncomplete:false};
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",quotaCycle:cycle,projects:[{id:"p1",title:"AgentFleets",totalTokens:1020,weeklyTokens:20,weeklyInputTokens:16,weeklyCachedInputTokens:6}],sessions:[{id:"s1",title:"Usage page",totalTokens:50,weeklyTokens:50,weeklyInputTokens:40,weeklyCachedInputTokens:15}]});
 const select=vi.fn();render(<UsageView machines={[{id:"m1",name:"Demo host"} as never]} selectedId="m1" onSelect={vi.fn()} onSession={select}/>);
 expect(await screen.findByRole("heading",{name:"消耗"})).toBeTruthy();
 expect(screen.getAllByText("37.5%").length).toBeGreaterThanOrEqual(2);
 expect(screen.getByText("1,020")).toBeTruthy();
 expect(screen.getByText("1,020").closest("td")?.getAttribute("data-label")).toBe("累计");
 fireEvent.click(screen.getByRole("button",{name:"Usage page"}));expect(select).toHaveBeenCalledWith("s1");
});

it("limits usage tables to ten rows and paginates projects and sessions independently",async()=>{
 const entries=Array.from({length:12},(_,index)=>({id:`entry-${index+1}`,title:`A very long usage title ${index+1} that should stay on one line`,totalTokens:index+1,weeklyTokens:index+1,weeklyInputTokens:index+1,weeklyCachedInputTokens:0}));
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",projects:entries.map(entry=>({...entry,id:`project-${entry.id}`})),sessions:entries.map(entry=>({...entry,id:`session-${entry.id}`}))});
 render(<UsageView machines={[{id:"m1",name:"Demo host"} as never]} selectedId="m1" onSelect={vi.fn()} onSession={vi.fn()}/>);
 const projectPages=await screen.findByRole("navigation",{name:"项目分页"});
 const sessionPages=screen.getByRole("navigation",{name:"会话分页"});
 expect(screen.getAllByText("A very long usage title 10 that should stay on one line")).toHaveLength(2);
 expect(screen.queryByText("A very long usage title 11 that should stay on one line")).toBeNull();
 expect(screen.getAllByTitle("A very long usage title 1 that should stay on one line")[0].classList.contains("usage-table__name")).toBe(true);
 fireEvent.click(within(sessionPages).getByRole("button",{name:"下一页"}));
 expect(screen.getByRole("button",{name:"A very long usage title 11 that should stay on one line"})).toBeTruthy();
 expect(screen.getByText("A very long usage title 1 that should stay on one line")).toBeTruthy();
 fireEvent.click(within(projectPages).getByRole("button",{name:"第 2 页"}));
 expect(screen.getAllByText("A very long usage title 11 that should stay on one line")).toHaveLength(2);
});

it("keeps mobile usage concise and permits closing after expanding details",async()=>{
 const original=window.matchMedia;
 window.matchMedia=vi.fn().mockReturnValue({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()});
 try {
  vi.mocked(api.usage).mockResolvedValue(data);
  render(<UsageButton scope="project" id="p1"/>);
  fireEvent.click(await screen.findByRole("button",{name:/总消耗/}));
  const dialog=screen.getByRole("dialog");
  expect(within(dialog).queryByText("账号额度")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button",{name:"查看明细"}));
  expect(within(dialog).getByText("账号额度")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button",{name:"收起明细"}));
  expect(within(dialog).queryByText("账号额度")).toBeNull();
  expect(within(dialog).getByRole("button",{name:"查看明细"}).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(within(dialog).getAllByRole("button",{name:"关闭用量"}).at(-1)!);
  await waitFor(()=>expect(dialog.hasAttribute("open")).toBe(false));
 } finally {window.matchMedia=original;}
});
it("keeps exact accessible totals and incomplete coverage visible in a compact mobile summary",async()=>{
 const original=window.matchMedia;
 window.matchMedia=vi.fn().mockReturnValue({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()});
 try {
  vi.mocked(api.usage).mockResolvedValue({...data,recorded:{...counts,totalTokens:1234567},discontinuities:1,quotaCycle:{startsAt:"2026-09-03T12:34:00Z",resetsAt:"2026-09-10T12:34:00Z",recordedTokens:23456,boundaryIncomplete:true}});
  render(<UsageButton scope="project" id="compact"/>);
  const trigger=await screen.findByRole("button",{name:/总消耗 1,234,567 tokens · 本周消耗 23,456 tokens/});
  expect(trigger.title).toContain("总消耗 1,234,567 tokens");
  expect(trigger.textContent?.match(/tokens/g)).toHaveLength(1);
  expect(trigger.textContent).not.toContain("周命中");
  fireEvent.click(trigger);
  const modal=within(screen.getByRole("dialog",{name:"用量与剩余额度"}));
  expect(modal.getByText("1,234,567")).toBeTruthy();
  expect(modal.getByText("已获取 1 / 3 个会话")).toBeTruthy();
  for (const status of modal.getAllByRole("status")) expect(status.closest("details")).toBeNull();
  expect(modal.getByText("跨越重置时刻且无法精确拆分的用量未计入本轮。").closest("details")).toBeNull();
  expect(modal.getByText("检测到计数不连续，缺失区间未估算。").closest("details")).toBeNull();
 } finally {window.matchMedia=original;}
});
it("clicking the forecast card opens the Chinese timeline without changing native reset dates",async()=>{
 const resetAt=data.accounts[0].windows[0].resetsAt;
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}],resetRadar:{state:"ready",checkedAt:new Date().toISOString(),nextCheckAt:null,timeline:[{id:"42",publishedAt:new Date().toISOString(),summary:"介绍 Codex 最新功能",signal:"none",sourceUrl:"https://x.com/thsottiaux/status/42"}]}});
 render(<UsageButton scope="machine" id="m1"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 fireEvent.click(within(card).getByRole("button",{name:/临时重置预测/}));
 expect(within(card).getAllByRole("button")).toHaveLength(2);
 expect(screen.queryByRole("dialog",{name:"用量与剩余额度"})).toBeNull();
 const timeline=screen.getByRole("dialog",{name:"重置消息时间轴"});
 expect(within(timeline).getByText("介绍 Codex 最新功能")).toBeTruthy();
 expect(within(timeline).getByRole("link",{name:"查看原帖"}).getAttribute("href")).toBe("https://x.com/thsottiaux/status/42");
 expect(data.accounts[0].windows[0].resetsAt).toBe(resetAt);
});
it("Claude shows native subscription limits without Codex credits or reset forecasts",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,provider:"claude",scope:"machine",accounts:[{sourceMachine:"DEMO-03",identityKnown:false,subscriptionType:"pro",observedAt:new Date().toISOString(),stale:false,credits:null,windows:[{bucket:"claude",window:"seven_day",windowMinutes:10080,usedPercent:1,remainingPercent:99,resetsAt:1900000000},{bucket:"claude",window:"five_hour",windowMinutes:300,usedPercent:5,remainingPercent:95,resetsAt:1900000000}]}]});
 render(<UsageButton scope="machine" id="m1" provider="claude"/>);
 const card=await screen.findByRole("button",{name:/周额度\s*99%/});
 expect(within(card).getByText("95%")).toBeTruthy();expect(screen.queryByText("临时重置预测")).toBeNull();
 fireEvent.click(card);
 expect(screen.getByText("PRO · 由宿主机 Claude Code 原生查询")).toBeTruthy();
 expect(screen.queryByText("点数余额")).toBeNull();expect(screen.queryByText(/额度暂未接入/)).toBeNull();
});

it("timeline paginates cached history five at a time and resets on reopen without extra API calls",async()=>{
 const timeline=Array.from({length:12},(_,i)=>({id:String(i),publishedAt:new Date(Date.now()-(i+1)*86_400_000/2).toISOString(),summary:`历史帖子内容 ${i}`,signal:"none",sourceUrl:`https://x.com/thsottiaux/status/${i}`}));
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}],resetRadar:{state:"ready",checkedAt:new Date().toISOString(),nextCheckAt:null,timeline}});
 render(<UsageButton scope="machine" id="m1"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;fireEvent.click(within(card).getByRole("button",{name:/临时重置预测/}));
 const dialog=screen.getByRole("dialog",{name:"重置消息时间轴"}),view=within(dialog);const calls=vi.mocked(api.usage).mock.calls.length;
 expect(view.getByText("最近 7 天 · 最新在上")).toBeTruthy();expect(view.getAllByRole("link",{name:"查看原帖"})).toHaveLength(5);
 expect(view.getByRole("button",{name:"上一页"}).hasAttribute("disabled")).toBe(true);
 fireEvent.click(view.getByRole("button",{name:"下一页"}));expect(view.getByText("历史帖子内容 5")).toBeTruthy();expect(view.queryByText("历史帖子内容 0")).toBeNull();
 fireEvent.click(view.getByRole("button",{name:"下一页"}));expect(view.getAllByRole("link",{name:"查看原帖"})).toHaveLength(2);expect(view.getByRole("button",{name:"下一页"}).hasAttribute("disabled")).toBe(true);
 expect(api.usage).toHaveBeenCalledTimes(calls);
 fireEvent.click(view.getByRole("button",{name:"关闭用量"}));fireEvent.click(within(card).getByRole("button",{name:/临时重置预测/}));expect(view.getByText("历史帖子内容 0")).toBeTruthy();expect(view.getByText("第 1 / 3 页")).toBeTruthy();
});

it("conditional predictions remain visible with their condition in the timeline",async()=>{
 const now=new Date().toISOString();
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}],resetPrediction:{kind:"temporary-reset",signal:"conditional",condition:"当天没有重大更新时重置",expectedAt:null,publishedAt:now,observedAt:now,evidence:"either update or reset",sourceUrl:"https://x.com/thsottiaux/status/42"},resetRadar:{state:"ready",checkedAt:now,nextCheckAt:null,timeline:[{id:"42",publishedAt:now,summary:"未来每日更新或重置",condition:"当天没有重大更新时重置",signal:"conditional",sourceUrl:"https://x.com/thsottiaux/status/42"}]}});
 render(<UsageButton scope="machine" id="m1"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 expect(within(card).getByText("有条件额度重置")).toBeTruthy();
 fireEvent.click(within(card).getByRole("button",{name:/临时重置预测/}));
 expect(within(screen.getByRole("dialog",{name:"重置消息时间轴"})).getByText("条件：当天没有重大更新时重置")).toBeTruthy();
});

it("shows delayed refresh while retaining the last analyzed timeline",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine",accounts:[{...data.accounts[0],credits:{balance:"0",hasCredits:false,unlimited:false}}],resetRadar:{state:"error",checkedAt:"2026-10-10T00:36:00Z",nextCheckAt:null,timeline:[{id:"42",publishedAt:"2026-10-09T00:00:00Z",summary:"已保存的重置公告",signal:"announced",sourceUrl:"https://example.test/post"}]}});
 render(<UsageButton scope="machine" id="m1"/>);
 fireEvent.click(await screen.findByText("更新暂时延迟",{selector:"strong"}));
 const dialog=screen.getByRole("dialog",{name:"重置消息时间轴"});
 expect(within(dialog).getByText("已保存的重置公告")).toBeTruthy();
 expect(within(dialog).getByText(/更新于/)).toBeTruthy();
 expect(screen.queryByText("信号检查失败")).toBeNull();
});
it("compact session-header quota uses its host and opens the independent reset timeline",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:"machine"});
 const view=render(<UsageButton scope="machine" id="host-a" compactQuota/>);
 expect(await screen.findByText("38%")).toBeTruthy();
 expect(api.usage).toHaveBeenCalledWith("machine","host-a",expect.any(AbortSignal),"codex",false,true);
 fireEvent.click(screen.getByRole("button",{name:/临时重置预测/}));
 expect(screen.getByRole("dialog",{name:"重置消息时间轴"})).toBeTruthy();
 view.rerender(<UsageButton scope="machine" id="host-b" provider="claude" compactQuota/>);
 await waitFor(()=>expect(api.usage).toHaveBeenCalledWith("machine","host-b",expect.any(AbortSignal),"claude",false,true));
 expect(screen.queryByRole("button",{name:/临时重置预测/})).toBeNull();
 expect(screen.queryByText("38%")).toBeNull();
});

it("shows Grok native quota and tokens without Codex authentication or refresh actions",async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,provider:'grok',scope:'machine',accounts:[{...data.accounts[0],identityKnown:false,credits:null,windows:[{...data.accounts[0].windows[0],bucket:'grok',usedPercent:4,remainingPercent:96}]}]});
 render(<UsageButton scope="machine" id="grok-host" provider="grok"/>);
 fireEvent.click(await screen.findByRole('button',{name:/周额度\s*96%/}));
 expect(await screen.findByText('已用 4% · 剩余 96%')).toBeTruthy();
 expect(screen.getByText('由宿主机 Grok 原生查询，后台定期刷新。')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'刷新额度'})).toBeNull();
 expect(screen.queryByText(/Codex 认证/)).toBeNull();
 expect(screen.queryByText('点数余额')).toBeNull();
});

it("project family usage requests the aggregate explicitly and switching to a worktree restores individual scope", async () => {
 vi.mocked(api.usage).mockResolvedValue(data);
 const view=render(<UsageButton scope="project" id="main" includeWorktrees/>);
 await waitFor(()=>expect(api.usage).toHaveBeenCalledWith("project","main",expect.any(AbortSignal),"codex",true,true));
 view.rerender(<UsageButton scope="project" id="lane"/>);
 await waitFor(()=>expect(api.usage).toHaveBeenLastCalledWith("project","lane",expect.any(AbortSignal),"codex",false,true));
});

it("keeps Claude quota cards and timestamp on host refresh failure, then clears the warning on recovery",async()=>{
 const snapshot={...data,scope:"machine" as const,accounts:[{...data.accounts[0],credits:null,windows:[{...data.accounts[0].windows[0],bucket:"claude"}]}]};
 vi.mocked(api.usage).mockResolvedValueOnce(snapshot).mockResolvedValue({...snapshot,accounts:[{...snapshot.accounts[0],refreshFailed:true,stale:true}]});
 render(<UsageButton scope="machine" id="claude-host" provider="claude"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 const timestamp=within(card).getByText(/更新于/).textContent;
 document.dispatchEvent(new Event("visibilitychange"));
 await waitFor(()=>expect(within(card).getByText("额度更新失败，显示上次数据")).toBeTruthy());
 expect(within(card).getByText(/更新于/).textContent).toBe(timestamp);
 expect(within(card).getByText("38%")).toBeTruthy();
 vi.mocked(api.usage).mockResolvedValue(snapshot);
 document.dispatchEvent(new Event("visibilitychange"));
 await waitFor(()=>expect(within(card).queryByText("额度更新失败，显示上次数据")).toBeNull());
});

it("keeps existing cards on HTTP failure but removes them on a successful empty account response",async()=>{
 vi.mocked(api.usage).mockResolvedValueOnce({...data,scope:"machine"}).mockRejectedValue(new Error("offline"));
 render(<UsageButton scope="machine" id="m-http"/>);
 const card=(await screen.findByRole("button",{name:/周额度\s*38%/})).closest<HTMLElement>(".usage-trigger--machine-rich")!;
 document.dispatchEvent(new Event("visibilitychange"));
 await waitFor(()=>expect(within(card).getByText("额度更新失败，显示上次数据")).toBeTruthy());
 expect(within(card).getByText("38%")).toBeTruthy();
 vi.mocked(api.usage).mockResolvedValue({...data,accounts:[]});
 document.dispatchEvent(new Event("visibilitychange"));
 await waitFor(()=>expect(screen.queryByText("38%")).toBeNull());
 expect(screen.queryByText("额度更新失败，显示上次数据")).toBeNull();
});

it('shows separate Antigravity weekly and five-hour quota cards without aggregating groups',async()=>{
 const windows=['antigravity-gemini','antigravity-3p'].flatMap((bucket,i)=>[{bucket,window:'weekly',windowMinutes:10080,remainingPercent:i?100:98.5,usedPercent:i?0:1.5,resetsAt:1900000000},{bucket,window:'5h',windowMinutes:300,remainingPercent:i?0:94.4,usedPercent:i?100:5.6,resetsAt:1900000000}]);
 vi.mocked(api.usage).mockResolvedValue({...data,scope:'machine',accounts:[{sourceMachine:'DEMO-01',identityKnown:false,observedAt:new Date().toISOString(),stale:false,windows}]});
 const view=render(<UsageButton scope="machine" id="m" provider="antigravity"/>);
 expect(await screen.findByText('Gemini · 周额度')).toBeTruthy();expect(screen.getByText('Gemini · 5 小时额度')).toBeTruthy();expect(screen.getByText('Claude / GPT · 周额度')).toBeTruthy();expect(screen.getByText('Claude / GPT · 5 小时额度')).toBeTruthy();expect(screen.getByText('0%')).toBeTruthy();expect(screen.getByText('98.5%')).toBeTruthy();
 view.rerender(<UsageButton scope="machine" id="m" provider="antigravity" compactQuota/>);
 expect(screen.getAllByText('周额度')).toHaveLength(2);expect(screen.getAllByText('5 小时额度')).toHaveLength(2);expect(screen.getByText('98.5%')).toBeTruthy();expect(screen.getByText('0%')).toBeTruthy();
});


it.each(['antigravity','devin','qwen','kimi','codebuddy'] as const)('empty %s quota never requests Codex authentication',async provider=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:'machine',recorded:null,accounts:[]});
 render(<UsageButton scope="machine" id="empty-quota" provider={provider}/>);
 fireEvent.click(await screen.findByRole('button',{name:'用量未上报'}));
 expect(await screen.findByText(/当前主机尚未上报 .* 账号额度/)).toBeTruthy();
 expect(screen.queryByText(/Codex 认证/)).toBeNull();
 expect(api.usage).toHaveBeenCalledWith('machine','empty-quota',expect.anything(),provider);
});

it('allows manual Antigravity host quota refresh and uses the 15-minute stale threshold',async()=>{
 const observed5m=new Date(Date.now()-300_000).toISOString();
 const windows=[{bucket:'antigravity-gemini',window:'weekly',windowMinutes:10080,remainingPercent:92,usedPercent:8,resetsAt:null}];
 vi.mocked(api.usage).mockResolvedValue({...data,scope:'machine',accounts:[{sourceMachine:'DEMO-01',identityKnown:false,observedAt:observed5m,stale:false,windows}]});
 vi.mocked(api.refreshQuota).mockResolvedValue({requested:true});
 render(<UsageButton scope="machine" id="m-agy" provider="antigravity"/>);
 fireEvent.click(await screen.findByText('Gemini · 周额度'));
 const dialog=await screen.findByRole('dialog',{name:'用量与剩余额度'});
 expect(within(dialog).queryByText(/数据已过期/)).toBeNull();
 expect(within(dialog).getByText('重置时间未上报')).toBeTruthy();
 fireEvent.click(within(dialog).getByRole('button',{name:'刷新额度'}));
 expect(api.refreshQuota).toHaveBeenCalledWith('m-agy');
});

it('requests host quota refresh for Antigravity in UsageView',async()=>{
 vi.mocked(api.usage).mockResolvedValue({...data,scope:'machine',accounts:[]});
 vi.mocked(api.refreshQuota).mockResolvedValue({requested:true});
 render(<UsageView machines={[{id:'m-view',name:'DEMO-01'} as never]} selectedId="m-view" onSelect={vi.fn()} onSession={vi.fn()}/>);
 fireEvent.change(await screen.findByRole('combobox',{name:'用量智能体'}),{target:{value:'antigravity'}});
 await waitFor(()=>expect(api.usage).toHaveBeenCalledWith('machine','m-view',expect.any(AbortSignal),'antigravity'));
 fireEvent.click(screen.getByRole('button',{name:'刷新'}));
 await waitFor(()=>expect(api.refreshQuota).toHaveBeenCalledWith('m-view'));
});

it("does not load a batched card's breakdown until its dialog is opened",async()=>{
  const summary={...data,topSessions:[],accounts:[]};
  vi.mocked(api.usage).mockResolvedValue(data);
  render(<UsageButton scope="project" id="batched" summary={{data:summary}}/>);
  expect(api.usage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:/总消耗/}));
  expect(await screen.findByText("Example task")).toBeTruthy();
  expect(api.usage).toHaveBeenCalledTimes(1);
  expect(api.usage).toHaveBeenCalledWith("project","batched",expect.any(AbortSignal),"codex");
  fireEvent.click(screen.getByRole("button",{name:"关闭用量"}));
  expect(api.usage).toHaveBeenCalledTimes(1);
});
