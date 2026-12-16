// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, type ConclusionPage } from "../lib/api";
import { ApiError } from "../lib/types";
import { ConclusionTimeline } from "./ConclusionTimeline";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("opens the session's conclusions, appends older replies on demand, and clears inaccessible content", async () => {
  const first: ConclusionPage = {
    title: "Demo",
    provider: "claude",
    backfilling: false,
    next: "3",
    items: [{ id: "3", at: "2026-11-19T10:05:00Z", body: "**Latest result**" }],
  };
  const read = vi
    .spyOn(api, "conclusions")
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({
      ...first,
      next: null,
      items: [{ id: "1", at: "2026-11-17T10:05:00Z", body: "Earlier result" }],
    })
    .mockRejectedValueOnce(
      new ApiError("Archived", 409, "PANEL_RESOURCE_ARCHIVED"),
    );
  const onReturn = vi.fn();
  render(<ConclusionTimeline sessionId="abc" onReturn={onReturn} />);
  expect(await screen.findByText("Latest result")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "更早的结论" }));
  await screen.findByText("Earlier result");
  expect(read).toHaveBeenLastCalledWith("abc", "3", expect.any(AbortSignal));
  const entries = within(screen.getByRole("list")).getAllByRole("article");
  expect(entries.map((entry) => entry.querySelector("time")?.dateTime)).toEqual(
    [first.items[0]!.at, "2026-11-17T10:05:00Z"],
  );
  expect(screen.queryByRole("button", { name: "更早的结论" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Archived");
  expect(screen.queryByText("Latest result")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回会话" }));
  expect(onReturn).toHaveBeenCalledOnce();
});
