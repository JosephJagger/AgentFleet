// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsView } from "./components/SettingsView";
import { api } from "./lib/api";
import type { ClientSessionInfo, Dashboard, Page, Project } from "./lib/types";
vi.mock("./lib/api", () => ({ api: { directoryReminderSettings: vi.fn().mockResolvedValue({disabled:[]}), projectImagePolicy: vi.fn().mockResolvedValue({loading:"on-demand"}), saveProjectImagePolicy: vi.fn().mockResolvedValue({loading:"automatic"}), totpStatus: vi.fn().mockResolvedValue({bound:false,recoveryCodesRemaining:0}), takeoverPolicy: vi.fn(), projects: vi.fn(), clientSessions: vi.fn(), revokeClientSession: vi.fn(), updateProjectContentPolicy: vi.fn() } }));
vi.mock("./components/CodexConfiguration", () => ({ CodexConfiguration: () => <div>Codex defaults</div> }));
afterEach(cleanup);
beforeEach(() => { vi.clearAllMocks(); vi.mocked(api.takeoverPolicy).mockResolvedValue({idleDays:14,revision:0}); vi.mocked(api.clientSessions).mockResolvedValue({ sessions: [] }); });
const project = (id: string, machineId = "a"): Project => ({ id, machineId, alias: id, pathHint: `/work/${id}`, syncContent: true, retentionDays: 7 });
const dashboard = { user:{id:"settings-user",email:"test@example.test",displayName:"Test",clientSessionId:"browser"}, machines: [{ id: "a", name: "Host A", identity: "paired" }, { id: "b", name: "Host B", identity: "paired" }], serverTime: "one" } as Dashboard;
const onUpdated = vi.fn().mockResolvedValue(undefined), onToast = vi.fn();

it("paginates browser sessions and returns to the previous page after revoking the last row", async () => {
 vi.mocked(api.projects).mockResolvedValue({items:[],nextCursor:null});
 vi.mocked(api.clientSessions).mockResolvedValue({sessions:Array.from({length:4},(_,i)=>({id:String(i),current:i===0,createdAt:"2026-09-14T00:00:00Z",lastSeenAt:"2026-09-14T00:00:00Z"} as ClientSessionInfo))});
 vi.mocked(api.revokeClientSession).mockResolvedValue({} as never);
 render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast}/>);
 fireEvent.click(screen.getByRole("button",{name:/登录安全/}));
 await screen.findByText("当前浏览器");
 const pager=within(screen.getByRole("navigation",{name:"浏览器登录分页"}));
 expect(screen.queryByText("其他浏览器 4")).toBeNull();
 fireEvent.click(pager.getByRole("button",{name:"下一页"}));
 fireEvent.click(await screen.findByRole("button",{name:"退出浏览器 4"}));
 await waitFor(()=>expect(api.revokeClientSession).toHaveBeenCalledWith("3"));
 await screen.findByText("当前浏览器");
 expect(screen.queryByRole("navigation",{name:"浏览器登录分页"})).toBeNull();
});

it("loads all project pages and saves only the selected project after explicit submission", async () => {
 vi.mocked(api.projects).mockResolvedValueOnce({ items: [project("first")], nextCursor: "next" }).mockResolvedValueOnce({ items: [project("second")], nextCursor: null });
 vi.mocked(api.updateProjectContentPolicy).mockResolvedValue({ project: {} });
 render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast} />);
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 await screen.findByRole("option", { name: "second · /work/second" });
 fireEvent.change(screen.getByLabelText("历史设置项目"), { target: { value: "second" } });
 fireEvent.change(screen.getByLabelText("历史保存时长"), { target: { value: "30" } });
 expect(api.updateProjectContentPolicy).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
 await waitFor(() => expect(api.updateProjectContentPolicy).toHaveBeenCalledWith("second", true, 30));
 expect(api.updateProjectContentPolicy).toHaveBeenCalledTimes(1);
 await waitFor(() => expect((screen.getByRole("button", { name: "保存设置" }) as HTMLButtonElement).disabled).toBe(true));
});

it("late project responses from another host cannot replace the selected host or its policy", async () => {
 let resolveOld!: (value: Page<Project>) => void;
 vi.mocked(api.projects).mockImplementation(options => options.machineId === "a" ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve({ items: [project("new-host", "b")], nextCursor: null }));
 render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast} />);
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 fireEvent.change(screen.getByLabelText("历史设置主机"), { target: { value: "b" } });
 await screen.findByRole("option", { name: "new-host · /work/new-host" });
 await act(async () => resolveOld({ items: [project("stale")], nextCursor: null }));
 expect((screen.getByLabelText("历史设置项目") as HTMLSelectElement).value).toBe("new-host");
 expect(screen.queryByRole("option", { name: "stale · /work/stale" })).toBeNull();
 expect(api.updateProjectContentPolicy).not.toHaveBeenCalled();
});

it("dashboard heartbeats preserve unsaved policy choices and do not reload project settings", async () => {
 vi.mocked(api.projects).mockResolvedValue({ items: [project("first")], nextCursor: null });
 const view = render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast} />);
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 await screen.findByLabelText("历史保存时长");
 fireEvent.change(screen.getByLabelText("历史保存时长"), { target: { value: "14" } });
 fireEvent.click(screen.getByRole("button",{name:/界面外观/}));
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 view.rerender(<SettingsView dashboard={{ ...dashboard, serverTime: "two" }} onUpdated={onUpdated} onToast={onToast} />);
 expect((screen.getByLabelText("历史保存时长") as HTMLSelectElement).value).toBe("14");
 expect(api.projects).toHaveBeenCalledTimes(1); expect(api.updateProjectContentPolicy).not.toHaveBeenCalled();
});

it("keeps a mobile category selection and draft when the desktop directory takes over", async () => {
 const layout=Object.assign(new EventTarget(), {matches:true});
 vi.stubGlobal("matchMedia", () => layout);
 try {
  vi.mocked(api.projects).mockResolvedValue({items:[project("first")],nextCursor:null});
  render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast} />);
  const picker=screen.getByRole("combobox",{name:"设置分类"});
  fireEvent.change(picker,{target:{value:"history"}});
  fireEvent.change(await screen.findByLabelText("历史保存时长"),{target:{value:"14"}});
  fireEvent.change(picker,{target:{value:"appearance"}});
  fireEvent.change(picker,{target:{value:"history"}});
  act(()=>{layout.matches=false;layout.dispatchEvent(new Event("change"));});
  expect(screen.queryByRole("combobox",{name:"设置分类"})).toBeNull();
  expect(screen.getByRole("button",{name:"云端历史",pressed:true})).toBeTruthy();
  expect((screen.getByLabelText("历史保存时长") as HTMLSelectElement).value).toBe("14");
  expect(api.updateProjectContentPolicy).not.toHaveBeenCalled();
 } finally { vi.unstubAllGlobals(); }
});

it("browser logout targets the chosen login and leaves the current login visible", async () => {
 vi.mocked(api.projects).mockResolvedValue({ items: [], nextCursor: null });
 vi.mocked(api.clientSessions).mockResolvedValue({ sessions: [{ id: "current", current: true }, { id: "other", current: false }] as ClientSessionInfo[] });
 vi.mocked(api.revokeClientSession).mockResolvedValue({});
 render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast} />);
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 fireEvent.click(screen.getByRole("button",{name:/登录安全/}));
 fireEvent.click(await screen.findByRole("button", { name: "退出浏览器 2" }));
 await waitFor(() => expect(api.revokeClientSession).toHaveBeenCalledWith("other"));
 await waitFor(() => expect(screen.queryByRole("button", { name: "退出浏览器 2" })).toBeNull());
 expect(screen.getByText("当前浏览器")).toBeTruthy();
});

it("persists image loading only for the selected project without changing retention",async()=>{
 vi.mocked(api.projects).mockResolvedValue({items:[project("images-project")],nextCursor:null});
 render(<SettingsView dashboard={dashboard} onUpdated={onUpdated} onToast={onToast}/>);
 fireEvent.click(screen.getByRole("button",{name:/云端历史/}));
 const choice=await screen.findByLabelText("会话图片");
 await waitFor(()=>expect((choice as HTMLSelectElement).disabled).toBe(false));
 fireEvent.change(choice,{target:{value:"automatic"}});
 expect(api.saveProjectImagePolicy).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"保存图片设置"}));
 await waitFor(()=>expect(api.saveProjectImagePolicy).toHaveBeenCalledWith("images-project","automatic"));
 expect(api.updateProjectContentPolicy).not.toHaveBeenCalled();
});
