// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FleetStatus } from "./components/FleetStatus";
import type { FleetSession, Machine } from "./lib/types";
const state: FleetSession["state"] = {ownership:"agentfleet_owned",threadRuntime:"idle",currentTurn:"none",waitReason:"none",reachability:"live",history:"complete",unknownFreeze:false};
function session(id:string,patch:Partial<FleetSession["state"]>={}):FleetSession {
  return {id,title:`会话 ${id}`,machineId:"host",machineName:"开发主机",projectId:"project",projectAlias:"项目",nativeThreadId:id,historyMode:"legacy",state:{...state,...patch},lastActivityAt:"2026-09-08T00:00:00Z",sessionSeq:1,projectionEpoch:1,contentEpoch:1,executionSegmentId:id,threadControlVersion:1,turnControlVersion:1,projectLeaseVersion:1,controlLeaseVersion:1,queueVersion:0};
}
const host:Machine={id:"host",name:"开发主机",hostname:"host",os:"Linux",arch:"x64",identity:"paired",reachability:"live",capacity:"busy",compatibility:"compatible",agentVersion:"0.28.0",codexVersion:"0.153.4",credentialProtectionLevel:"software_protected",projects:[]};
afterEach(cleanup);
it("列表与数量一致，包含等待回答的运行轮次，排除未接管和离线主机",()=>{
 const onSession=vi.fn(),onMachine=vi.fn();
 render(<FleetStatus machines={[host,{...host,id:"offline",reachability:"unreachable"}]} sessions={[session("running",{currentTurn:"in_progress"}),session("waiting",{currentTurn:"in_progress",waitReason:"user_input"}),session("idle"),session("external",{ownership:"claimable"})]} connected onSession={onSession} onMachine={onMachine}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看运行中的会话（2）"}));
 const dialog=screen.getByRole("dialog");
 expect(dialog.querySelectorAll(".activity-item")).toHaveLength(2);
 expect(within(dialog).getByText("等待回答")).toBeTruthy();
 fireEvent.click(within(dialog).getByRole("button",{name:/已接管\s*3/}));
 expect(dialog.querySelectorAll(".activity-item")).toHaveLength(3);
 expect(within(dialog).queryByText("会话 external")).toBeNull();
 fireEvent.click(within(dialog).getByRole("button",{name:/在线主机\s*1/}));
 expect(dialog.querySelectorAll(".activity-item")).toHaveLength(1);
 fireEvent.click(within(dialog).getByRole("button",{name:/开发主机.*Linux/}));
 expect(onMachine).toHaveBeenCalledWith("host");
 expect(onSession).not.toHaveBeenCalled();
});
it("实时变化更新打开的列表，不留下幽灵运行项；空列表可关闭并恢复键盘焦点",()=>{
 const props={machines:[host],sessions:[session("running",{currentTurn:"in_progress"})],connected:true,onSession:vi.fn(),onMachine:vi.fn()};
 const view=render(<FleetStatus {...props}/>);
 const trigger=screen.getByRole("button",{name:"查看运行中的会话（1）"});
 fireEvent.click(trigger);
 expect(document.activeElement).toBe(screen.getByRole("button",{name:"关闭快捷列表"}));
 (screen.getByRole("dialog").querySelector(".activity-item") as HTMLButtonElement).focus();
 view.rerender(<FleetStatus {...props} sessions={[session("running")]}/>);
 fireEvent.keyDown(document,{key:"Tab"});
 expect(document.activeElement).toBe(screen.getByRole("button",{name:"关闭快捷列表"}));
 expect(screen.getByText("暂无运行中的会话")).toBeTruthy();
 expect(screen.getByRole("dialog").querySelectorAll(".activity-item")).toHaveLength(0);
 fireEvent.keyDown(document,{key:"Escape"});
 expect(screen.queryByRole("dialog")).toBeNull();
 expect(document.activeElement).toBe(trigger);
 expect(document.body.style.overflow).toBe("");
});
it("键盘焦点留在列表内，退出时不触发会话操作",()=>{
 const onSession=vi.fn();
 render(<FleetStatus machines={[]} sessions={[]} connected={false} onSession={onSession} onMachine={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看已接管的会话（0）"}));
 const dialog=screen.getByRole("dialog");const buttons=within(dialog).getAllByRole("button");
 fireEvent.keyDown(document,{key:"Tab",shiftKey:true});expect(document.activeElement).toBe(buttons.at(-1));
 fireEvent.keyDown(document,{key:"Tab"});expect(document.activeElement).toBe(buttons[0]);
 fireEvent.keyDown(document,{key:"Escape"});expect(onSession).not.toHaveBeenCalled();
});
it("快捷列表只显示已经建立原生会话的接管记录",()=>{
  const pending={...session("pending"),nativeThreadId:null};
  const onSession=vi.fn();
  const view=render(<FleetStatus machines={[host]} sessions={[pending]} connected onSession={onSession} onMachine={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看已接管的会话（0）"}));
 expect(screen.getByText("暂无已接管的会话")).toBeTruthy();
 view.unmount();
});
it("已接管列表按最近结束时间倒序显示，不受通用更新时间影响，也不改变接管数量",()=>{
 const older={...session("older"),lastActivityAt:"2026-09-08T12:00:00Z",lastTurnEndedAt:"2026-09-08T08:00:00Z"};
 const newest={...session("newest"),lastActivityAt:"2026-09-08T10:00:00Z",lastTurnEndedAt:"2026-09-08T10:00:00Z"};
 const middle={...session("middle"),lastActivityAt:"2026-09-08T11:00:00Z",lastTurnEndedAt:"2026-09-08T09:00:00Z"};
 render(<FleetStatus machines={[host]} sessions={[older,newest,middle]} connected onSession={vi.fn()} onMachine={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看已接管的会话（3）"}));
 const names=Array.from(screen.getByRole("dialog").querySelectorAll(".activity-item strong"),node=>node.textContent);
 expect(names).toEqual(["会话 newest","会话 middle","会话 older"]);
 expect(screen.getByRole("button",{name:"查看已接管的会话（3）"})).toBeTruthy();
});

it("最新消息优先于上一轮结束时间，主机重连不置顶，新消息实时调整位置",()=>{
 const active={...session("active",{currentTurn:"in_progress"}),lastMessageAt:"2026-11-08T12:00:00Z",lastTurnEndedAt:"2026-11-07T08:00:00Z"};
 const idle={...session("idle"),lastMessageAt:"2026-11-08T10:00:00Z",lastTurnEndedAt:"2026-11-08T10:01:00Z",lastActivityAt:"2026-11-08T13:00:00Z"};
 const empty={...session("empty"),createdAt:"2026-11-06T00:00:00Z",lastActivityAt:"2026-11-08T14:00:00Z"};
 const props={machines:[host],sessions:[idle,empty,active],connected:true,onSession:vi.fn(),onMachine:vi.fn()};
 const view=render(<FleetStatus {...props}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看已接管的会话（3）"}));
 const names=()=>Array.from(screen.getByRole("dialog").querySelectorAll(".activity-item strong"),node=>node.textContent);
 expect(names()).toEqual(["会话 active","会话 idle","会话 empty"]);
 view.rerender(<FleetStatus {...props} sessions={[{...idle,lastMessageAt:"2026-11-08T15:00:00Z"},empty,active]}/>);
 expect(names()).toEqual(["会话 idle","会话 active","会话 empty"]);
 fireEvent.click(screen.getByRole("button",{name:/会话 idle/}));
 expect(props.onSession).toHaveBeenCalledWith("idle");
});
it("运行中的会话也按最新消息排列，不受主机或智能体分组顺序影响",()=>{
 const older={...session("older",{currentTurn:"in_progress"}),provider:"claude" as const,lastMessageAt:"2026-11-08T10:00:00Z"};
 const newer={...session("newer",{currentTurn:"in_progress"}),machineId:"other",provider:"grok" as const,lastMessageAt:"2026-11-08T11:00:00Z"};
 render(<FleetStatus machines={[host]} sessions={[older,newer]} connected onSession={vi.fn()} onMachine={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"查看运行中的会话（2）"}));
 expect(Array.from(screen.getByRole("dialog").querySelectorAll(".activity-item strong"),node=>node.textContent)).toEqual(["会话 newer","会话 older"]);
});

it("opens an unmanaged favorite and toggles its star independently of navigation",async()=>{
 const {FavoriteAction}=await import("./components/SessionFavorite");
 const change=vi.fn(async()=>{}), open=vi.fn();
 const saved={...session("saved",{ownership:"claimable"}),favoriteKind:"worktree" as const};
 render(<FavoriteAction.Provider value={change}><FleetStatus machines={[host]} sessions={[saved,session("other")]} connected onSession={open} onMachine={vi.fn()}/></FavoriteAction.Provider>);
 fireEvent.click(screen.getByRole("button",{name:"查看已收藏的会话（1）"}));
 const dialog=within(screen.getByRole("dialog"));
 expect(dialog.getByText("主会话 0/10 · 分支会话 1/10")).toBeTruthy();
 const star=dialog.getByRole("button",{name:"取消收藏 会话 saved"});
 expect(star.getAttribute("aria-pressed")).toBe("true");
 fireEvent.click(star);
 expect(change).toHaveBeenCalledWith("saved",false);
 expect(open).not.toHaveBeenCalled();
 fireEvent.click(dialog.getByRole("button",{name:/会话 saved.*开发主机/}));
 expect(open).toHaveBeenCalledWith("saved");
});
