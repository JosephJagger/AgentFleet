// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { HostOperation, Machine } from "../lib/types";
import { HostsView } from "./HostsView";

vi.mock("../lib/api", () => ({ api: {
  agentReleaseStatus: vi.fn().mockResolvedValue(undefined),
  managedReleases: vi.fn().mockResolvedValue({channels: []}),
  machineImages: vi.fn(async (machineId: string) => ({machineId, revision:1, usedBytes:0, quotaBytes:100, imageCount:0, fileCount:0, fileBytes:0, level:"normal", pendingImageCommands:0, canClear:false})),
  imageSessions: vi.fn().mockResolvedValue({sessions: [], nextCursor: null}),
  hostOperations: vi.fn().mockResolvedValue([]),
  readHostOperation: vi.fn(),
} }));
vi.mock("./HostCodexInventory", () => ({ HostCodexInventory: () => null }));
vi.mock("./CodexCommandGuide", () => ({ CodexCommandGuide: () => null }));

const machine = { id: "home", name: "home", os: "linux", reachability: "live", maintenanceCapabilities: ["versions.preview", "versions.clean", "provider.runtime"] } as Machine;
const view = (host = machine) => <HostsView machines={[host]} onSelect={vi.fn()} onPair={vi.fn()} onRemove={vi.fn()} onChanged={vi.fn()} renderCompatibility={() => null} />;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

it("shares a single operation list, loads attachment details on demand, and pauses idle sections", async ({onTestFinished}) => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  onTestFinished(() => hidden.mockRestore());
  const setHidden = async (value: boolean) => {
    hidden.mockReturnValue(value);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  render(view());
  await tick(0);
  expect(api.hostOperations).toHaveBeenCalledTimes(1);
  expect(api.agentReleaseStatus).toHaveBeenCalledTimes(1);
  expect(api.imageSessions).not.toHaveBeenCalled();
  expect(api.machineImages).not.toHaveBeenCalled();
  expect(api.managedReleases).not.toHaveBeenCalled();
  await setHidden(true);
  await tick(60_000);
  expect(api.hostOperations).toHaveBeenCalledTimes(1);
  expect(api.agentReleaseStatus).toHaveBeenCalledTimes(1);
  await setHidden(false);
  await setHidden(true);
  await setHidden(false);
  expect(api.hostOperations).toHaveBeenCalledTimes(2);
  expect(api.agentReleaseStatus).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("附件和版本"));
  await tick(0);
  expect(api.hostOperations).toHaveBeenCalledTimes(2);
  expect(api.machineImages).toHaveBeenCalledTimes(1);
  expect(api.imageSessions).not.toHaveBeenCalled();
  expect(api.managedReleases).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("附件存储与清理"));
  fireEvent.click(screen.getByText("智能体版本管理"));
  await tick(1);
  expect(api.imageSessions).toHaveBeenCalledTimes(1);
  expect(api.managedReleases).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("使用帮助"));
  await tick(60_000);
  expect(api.hostOperations).toHaveBeenCalledTimes(2);
  expect(api.machineImages).toHaveBeenCalledTimes(1);
  expect(api.managedReleases).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("附件和版本"));
  await tick(0);
  expect(api.hostOperations).toHaveBeenCalledTimes(3);
  expect(api.machineImages).toHaveBeenCalledTimes(2);
  expect(api.managedReleases).toHaveBeenCalledTimes(2);
  expect(api.imageSessions).toHaveBeenCalledTimes(1);
});

it("waits for slow reads, retries after failure and follows shared receipts without leaking across hosts", async () => {
  vi.useFakeTimers();
  let resolve!: (rows: HostOperation[]) => void;
  const version = {id: "v", state: "running", type: "versions.preview", createdAt: "2026-10-01", updatedAt: "2026-10-01"} as HostOperation;
  const report = {checkedAt: "2026-10-02", reclaimableBytes: 0, entries: []};
  vi.mocked(api.hostOperations)
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([{...version, state: "succeeded", result: report}]);
  const {rerender} = render(view());
  fireEvent.click(screen.getByText("附件和版本"));
  await tick(30_000);
  expect(api.hostOperations).toHaveBeenCalledTimes(1);
  await act(async () => { resolve([version]); });
  expect(screen.getByText("正在核查主机版本文件…")).toBeTruthy();
  await tick(3_000);
  expect(screen.getByText("正在核查主机版本文件…")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("offline");
  await tick(3_000);
  expect(api.hostOperations).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("offline")).toBeNull();
  expect(api.readHostOperation).not.toHaveBeenCalled();
  expect(screen.getByText("无需清理 · 在用和回退版本已保留")).toBeTruthy();
  rerender(view({...machine, id: "office"}));
  await tick(0);
  expect(screen.queryByText("无需清理 · 在用和回退版本已保留")).toBeNull();
  expect(api.hostOperations).toHaveBeenLastCalledWith("office", expect.any(AbortSignal));
});

it("only serializes an operation result when its details are opened", async () => {
  const toJSON = vi.fn(() => ({ details: "expanded" }));
  vi.mocked(api.hostOperations).mockResolvedValueOnce([{
    id: "diagnostics", state: "succeeded", type: "diagnostics.collect",
    createdAt: "2026-10-01", updatedAt: "2026-10-01", result: { toJSON },
  }]);
  render(view());
  await screen.findByText("最近 1 条");
  expect(toJSON).not.toHaveBeenCalled();
  expect(screen.queryByText("主机返回详情")).toBeNull();
  fireEvent.click(screen.getByText("操作记录"));
  fireEvent.click(await screen.findByText("主机返回详情"));
  expect(await screen.findByText(/"expanded"/)).toBeTruthy();
  expect(toJSON).toHaveBeenCalledTimes(1);
});
