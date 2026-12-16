// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { HostOperation, Machine, Project } from "../lib/types";
import { unavailableCapabilities } from "../lib/provider-catalog";
import { CreateProjectDialog } from "./CreateProjectDialog";

const codexProject = {id:"codex-project", machineId:"host", pathHint:"/work/shared", alias:"shared", provider:"codex"} as Project;
const machine = {
  id:"host", name:"Host", reachability:"live", identity:"paired", compatibility:"compatible",
  maintenanceCapabilities:["project.add"],
  projects:[codexProject, {...codexProject, id:"agy-project", alias:"secondary", provider:"antigravity"}],
  discovery:{projectRegistrationProviders:["codex", "antigravity"], state:"ready"},
  agentRuntimes:{antigravity:{installed:true, state:"login_required", capabilities:unavailableCapabilities()}},
} as Machine;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const success = (providers: string[]): HostOperation => ({id:"op", type:"project.add", state:"succeeded", createdAt:"", updatedAt:"", result:{
  projects: providers.map(provider => ({provider, projectId:provider, visible:true})),
}});

it("submits once and receives the registered projects on a single waiting read", async () => {
  const request = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ operation: { operationId: "op", type: "project.add", state: "accepted", waitMs: 5_000 } }))
    .mockResolvedValueOnce(Response.json({ operation: { ...success(["codex", "antigravity"]), operationId: "op" } }));
  const registered = vi.fn(async () => {});
  render(<CreateProjectDialog machines={[machine]} selectedMachineId="host" onClose={() => {}} onRegistered={registered} />);
  fireEvent.change(screen.getByLabelText("新项目文件夹"), {target:{value:"new-project"}});
  fireEvent.click(screen.getByRole("button", {name:"创建并添加到 2 个 Agent"}));
  await waitFor(() => expect(registered).toHaveBeenCalledTimes(1));
  expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/projects", "/api/operations/op?waitMs=5000"]);
});

it("defaults to all detected agents, counts shared directories once, and submits the selected set in one request", async () => {
  const create = vi.spyOn(api, "createProject").mockResolvedValue(success(["codex", "antigravity"]));
  const registered = vi.fn(async () => {});
  render(<CreateProjectDialog machines={[machine]} selectedMachineId="host" onClose={() => {}} onRegistered={registered} />);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("/work（与shared同级）")).toBeTruthy();
  expect((dialog.getByRole("checkbox", {name:"Codex"}) as HTMLInputElement).checked).toBe(true);
  expect((dialog.getByRole("checkbox", {name:/Antigravity/}) as HTMLInputElement).checked).toBe(true);
  fireEvent.change(dialog.getByLabelText("新项目文件夹"), {target:{value:"new-project"}});
  fireEvent.click(dialog.getByRole("button", {name:"创建并添加到 2 个 Agent"}));
  await waitFor(() => expect(registered).toHaveBeenCalledWith("new-project", 0, true));
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith("host", "/work/new-project", "new-project", true, ["codex", "antigravity"], expect.any(String));
});

it("syncs a newly activated agent into the existing directory using the latest host status", async () => {
  const create = vi.spyOn(api, "createProject").mockResolvedValue(success(["antigravity"]));
  const registered = vi.fn(async () => {});
  const before: Machine = {...machine, projects:[codexProject], discovery:{
    ...machine.discovery!, projectRegistrationProviders:["codex"],
  }};
  const after: Machine = {...before, discovery:{...machine.discovery!, projectRegistrationProviders:["codex", "antigravity", "grok"]},
    agentRuntimes:{...machine.agentRuntimes, antigravity:{
      ...machine.agentRuntimes!.antigravity!, state:"ready", capabilities:{...unavailableCapabilities(), create:true},
    }, grok:{installed:true, version:null, state:"login_required", checkedAt:"", capabilities:unavailableCapabilities()}}};
  const dialog = (host: Machine) => <CreateProjectDialog machines={[host]} source={codexProject} onClose={() => {}} onRegistered={registered} />;
  const { rerender } = render(dialog(before));
  expect(screen.getByRole("dialog", {name:"配置项目"})).toBeTruthy();
  expect((screen.getByRole("button", {name:"同步已激活 Agent"}) as HTMLButtonElement).disabled).toBe(true);

  rerender(dialog(after));
  expect((screen.getByRole("checkbox", {name:/Codex/}) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("checkbox", {name:/Antigravity/}) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("checkbox", {name:/Grok Build/}) as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText(/登录后可新建会话/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"同步已激活 Agent"}));
  await waitFor(() => expect(registered).toHaveBeenCalled());
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith("host", "/work/shared", "shared", false, ["antigravity"], expect.any(String));
});

it("allows explicit registration before the selected agent has signed in", async () => {
  const create = vi.spyOn(api, "createProject").mockResolvedValue(success(["antigravity"]));
  const registered = vi.fn(async () => {});
  render(<CreateProjectDialog machines={[{...machine, projects:[codexProject]}]} source={codexProject} onClose={() => {}} onRegistered={registered} />);
  fireEvent.click(screen.getByRole("checkbox", {name:/Antigravity/}));
  fireEvent.click(screen.getByRole("button", {name:"同步到 1 个 Agent"}));
  await waitFor(() => expect(registered).toHaveBeenCalled());
  expect(create).toHaveBeenCalledWith("host", "/work/shared", "shared", false, ["antigravity"], expect.any(String));
});

it("keeps the submitted host and draft visible through registry reconciliation", async () => {
  let complete!: (operation: HostOperation) => void;
  const pending = new Promise<HostOperation>(resolve => { complete = resolve; });
  const create = vi.spyOn(api, "createProject").mockReturnValue(pending);
  const registered = vi.fn(async () => {});
  const close = vi.fn();
  const other = {...machine, id:"other", name:"Other"};
  const dialog = (machines: Machine[]) => <CreateProjectDialog machines={machines} selectedMachineId="host" onClose={close} onRegistered={registered} />;
  const { rerender } = render(dialog([other, machine]));
  const host = screen.getByRole("combobox", {name:"主机"}) as HTMLSelectElement;
  fireEvent.change(screen.getByLabelText("新项目文件夹"), {target:{value:"during-sync"}});
  fireEvent.click(screen.getByRole("button", {name:"创建并添加到 2 个 Agent"}));
  expect(host.value).toBe("host");
  expect(host.disabled).toBe(true);
  rerender(dialog([other, {...machine, reachability:"reconciling"}]));
  expect(host.value).toBe("host");
  expect(host.selectedOptions[0]?.textContent).toBe("Host");
  expect((screen.getByLabelText("新项目文件夹") as HTMLInputElement).value).toBe("during-sync");
  rerender(dialog([other]));
  expect(host.value).toBe("host");
  expect(screen.getByRole("button", {name:"正在登记项目"})).toBeTruthy();
  complete(success(["codex", "antigravity"]));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith("host", "/work/during-sync", "during-sync", true, ["codex", "antigravity"], expect.any(String));
});
