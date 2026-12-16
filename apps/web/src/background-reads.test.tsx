// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { useNativeOperations } from "./components/useNativeOperations";
import { allowAssetPreload } from "./lib/panel-bootstrap";
import { api } from "./lib/api";
import * as updates from "./lib/app-update";
import { useAntigravityPreferences } from "./lib/antigravity-preferences";
import { useClaudePreferences } from "./lib/claude-preferences";
import { useGrokPreferences } from "./lib/grok-preferences";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function simulateVisibility() {
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => hidden ? "hidden" : "visible");
  return (value: boolean) => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  };
}

it("coalesces hidden model refreshes and allows sending when the browser incorrectly reports offline", async () => {
  vi.useFakeTimers();
  const hide = simulateVisibility();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const settings = { settings: null, revision: 1, options: [], models: [], supported: true, observedAt: null };
  const reads = [
    vi.spyOn(api, "claudePreferences").mockResolvedValue(settings),
    vi.spyOn(api, "grokPreferences").mockResolvedValue(settings),
    vi.spyOn(api, "antigravityPreferences").mockResolvedValue(settings),
  ];
  const view = renderHook((seq: number) => {
    useClaudePreferences("one", seq);
    useAntigravityPreferences("two", seq);
    return useGrokPreferences("three", seq);
  }, { initialProps: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  hide(true);
  view.rerender(2);
  view.rerender(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(view.result.current.fresh).toBe(false);
  for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { hide(false); });
  expect(view.result.current.fresh).toBe(true);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(view.result.current.fresh).toBe(true);
  hide(true);
  hide(false);
  view.unmount();
  hide(true);
  hide(false);
  await vi.advanceTimersByTimeAsync(60_000);
  for (const read of reads) expect(read).toHaveBeenCalledTimes(2);
});

it("reuses the initial page check and never overlaps update probes after tab switches", async () => {
  vi.useFakeTimers();
  const hide = simulateVisibility();
  const check = vi.spyOn(updates, "newBuildAvailable").mockImplementation(() => new Promise(() => {}));
  render(<UpdatePrompt />);
  hide(true);
  hide(false);
  expect(check).not.toHaveBeenCalled();
  hide(true);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(check).not.toHaveBeenCalled();
  hide(false);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600_000);
  hide(true);
  hide(false);
  expect(check).toHaveBeenCalledTimes(1);
});

it("pauses native settings history when hidden and makes one fresh read when visible again", async () => {
  vi.useFakeTimers();
  const hide = simulateVisibility();
  const read = vi.spyOn(api, "hostOperations").mockResolvedValue([]);
  const view = renderHook(() => useNativeOperations("alpha", 3_000));
  await act(async () => {});
  hide(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { hide(false); });
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => { view.result.current.reload(); });
  expect(read).toHaveBeenCalledTimes(3);
});

it("avoids speculative workspace and message downloads in data saver mode", () => {
  const hide = simulateVisibility();
  vi.stubGlobal("matchMedia", () => ({matches: false}));
  try {
    vi.stubGlobal("navigator", {connection: {saveData: true}});
    expect(allowAssetPreload()).toBe(false);
    vi.stubGlobal("navigator", {connection: {saveData: false}});
    expect(allowAssetPreload()).toBe(true);
    hide(true);
    expect(allowAssetPreload()).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
