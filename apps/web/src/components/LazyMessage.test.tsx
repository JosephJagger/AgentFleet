// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownMessage } from "./LazyMessage";

vi.mock("./MarkdownMessage", () => ({
  MarkdownMessage: ({ body }: { body: string }) => <p>{body}</p>,
}));

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("shows the first fragment, groups bursts without starvation, and never replays a stale prefix", async () => {
  const { container, rerender } = render(<MarkdownMessage body="a" streaming />);
  await act(async () => { await import("./MarkdownMessage"); });
  expect(container.textContent).toBe("a");
  vi.useFakeTimers();
  rerender(<MarkdownMessage body="ab" streaming />);
  act(() => vi.advanceTimersByTime(60));
  rerender(<MarkdownMessage body="abc" streaming />);
  expect(container.textContent).toBe("a");
  act(() => vi.advanceTimersByTime(20));
  expect(container.textContent).toBe("abc");
  rerender(<MarkdownMessage body="abcd" streaming />);
  rerender(<MarkdownMessage body="replacement" streaming />);
  expect(container.textContent).toBe("replacement");
  rerender(<MarkdownMessage body="replacement part" streaming />);
  rerender(<MarkdownMessage body="replacement final" />);
  expect(container.textContent).toBe("replacement final");
  act(() => vi.advanceTimersByTime(200));
  expect(container.textContent).toBe("replacement final");
});
