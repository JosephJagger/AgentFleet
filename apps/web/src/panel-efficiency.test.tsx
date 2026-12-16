// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Timeline } from "./App";
import { RuntimeReleasePanel } from "./components/RuntimeReleasePanel";
import { api } from "./lib/api";
import type { TimelineEvent } from "./lib/types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("suspends panel reads in hidden tabs and coalesces overdue and in-flight refreshes", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const read = vi.spyOn(api, "runtimeRelease").mockRejectedValue(new Error("offline"));
  const visibility = (value: boolean) => {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const view = render(<RuntimeReleasePanel />);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(read).not.toHaveBeenCalled();
  await act(async () => { visibility(false); visibility(false); });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { visibility(true); visibility(false); });
  expect(read).toHaveBeenCalledTimes(1);
  visibility(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(read).toHaveBeenCalledTimes(1);
  read.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => { visibility(false); visibility(false); await vi.advanceTimersByTimeAsync(60_000); });
  expect(read).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(read.mock.calls[1][0]?.aborted).toBe(true);
});

it("keeps scroll anchors, measures rows on exit, and uses full bodies for a search target", () => {
  const disconnect = vi.fn();
  let notify: (target: Element, visible: boolean) => void;
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      notify = (target, isIntersecting) => callback([{ target, isIntersecting, boundingClientRect: new DOMRect(0,0,300,212) }]);
    }
    observe = observe;
    unobserve = vi.fn();
    disconnect = disconnect;
  });
  const events: TimelineEvent[] = Array.from({length: 48}, (_, index) => ({
    id: "e"+index, type: "item.completed", occurredAt: "", sessionSeq: index, actor: "agent", body: "body "+index,
  }));
  const tree = (targetEventId?: string) => <div className="timeline-scroll"><Timeline sessionId="one" events={events} deferOlder targetEventId={targetEventId} /></div>;
  const view = render(tree());
  const rows = view.container.querySelectorAll("article");
  expect(rows.length).toBe(48);
  expect(observe).toHaveBeenCalledTimes(8);
  expect(view.container.querySelectorAll("[data-windowed]").length).toBe(8);
  act(() => notify(rows[0], true));
  expect(rows[0].querySelector(".message-markdown")).toBeTruthy();
  act(() => notify(rows[0], false));
  expect(rows[0].style.height).toBe("212px");
  expect(rows[0].querySelector(".message-markdown")).toBeNull();
  view.rerender(tree("e0"));
  expect(view.container.querySelector("[data-search-hit]")).toBe(rows[0]);
  expect(view.container.querySelector("[data-windowed]")).toBeNull();
  expect(disconnect).toHaveBeenCalledOnce();
});
