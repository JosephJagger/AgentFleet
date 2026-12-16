// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setTheme } from "../lib/theme";
import { WorldClocks } from "./WorldClocks";

afterEach(() => {
  cleanup();
  setTheme("eyecare");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("downloads flags and shared weather only for layouts showing the clocks", async () => {
  vi.useFakeTimers();
  const media = Object.assign(new EventTarget(), { matches: false });
  const request = vi.fn(async () => ({ ok: true, json: async () => ({ updatedAt: new Date().toISOString(), cities: {} }) }));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("matchMedia", (query: string) => query === "(min-width: 1200px)" ? media : { matches: true });
  const { container } = render(<><WorldClocks side="left"/><WorldClocks side="right"/></>);
  const flags = () => container.querySelectorAll("img");
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(31_000);
  expect(flags()).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
  act(() => { setTheme("buzhoushan"); media.matches = true; media.dispatchEvent(new Event("change")); });
  await tick(31_000);
  expect(flags()).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
  act(() => { setTheme("eyecare"); });
  expect(flags()).toHaveLength(9);
  expect(new Set(Array.from(flags(), image => image.src)).size).toBe(8);
  await tick(31_000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/api/world-weather", { credentials: "same-origin" });
  act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
  await tick(31 * 60_000);
  expect(flags()).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(1);
});
