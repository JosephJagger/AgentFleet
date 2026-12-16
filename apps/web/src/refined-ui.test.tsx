// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { COPY_FEEDBACK_MS, useCopyFeedback } from "./lib/copy-feedback";
import { INK_MAX_DELAY_MS, INK_STAGGER_MS, rehypeInk, type InkState } from "./lib/ink-reveal";
import { MarkdownMessage } from "./components/MarkdownMessage";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

const text = (value: string) => ({ type: "text", value });
const el = (tagName: string, ...children: object[]) => ({ type: "element", tagName, properties: {}, children });
const root = (...children: object[]) => ({ type: "root", children });
const run = (state: InkState, tree: object) => { rehypeInk(state)(tree as never); return tree as { children: { type: string; value?: string; properties?: { style?: string }; children?: { value: string }[] }[] }; };

it("copy confirmation clears itself after 2.5 seconds", () => {
  expect(COPY_FEEDBACK_MS).toBe(2500);
  const { result } = renderHook(() => useCopyFeedback());
  act(() => result.current[1]("body"));
  expect(result.current[0]).toBe("body");
  act(() => vi.advanceTimersByTime(2499));
  expect(result.current[0]).toBe("body");
  act(() => vi.advanceTimersByTime(1));
  expect(result.current[0]).toBeUndefined();
});

it("a second copy restarts the 2.5 second window", () => {
  const { result } = renderHook(() => useCopyFeedback());
  act(() => result.current[1]("a"));
  act(() => vi.advanceTimersByTime(2000));
  act(() => result.current[1]("a"));
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current[0]).toBe("a");
  act(() => vi.advanceTimersByTime(500));
  expect(result.current[0]).toBeUndefined();
});

it("ink reveal wraps only characters after the baseline and staggers them by tens of milliseconds", () => {
  const state: InkState = { baseline: 3, chunkStart: 3, total: 0 };
  const tree = run(state, root(el("p", text("abcde"))));
  const p = (tree as unknown as { children: typeof tree.children }).children;
  expect(p[0].type).toBe("element");
  const kids = (p[0] as unknown as { children: typeof tree.children }).children;
  expect(kids[0]).toEqual({ type: "text", value: "abc" });
  expect(kids.slice(1).map(k => k.children?.[0].value)).toEqual(["d", "e"]);
  expect(kids[1].properties?.style).toBe("--ink-delay:0ms");
  expect(kids[2].properties?.style).toBe(`--ink-delay:${INK_STAGGER_MS}ms`);
  expect(INK_STAGGER_MS).toBeGreaterThanOrEqual(10);
  expect(INK_STAGGER_MS).toBeLessThan(100);
  expect(state.total).toBe(5);
});

it("ink reveal caps delays, never touches code and counts without wrapping when idle", () => {
  const long = "x".repeat(60);
  const state: InkState = { baseline: 0, chunkStart: 0, total: 0 };
  const tree = run(state, root(el("div", el("p", text(long)), el("pre", el("code", text("const a = 1"))))));
  const div = tree.children[0] as unknown as { children: { children: unknown[] }[] };
  const spans = div.children[0].children as { properties: { style: string } }[];
  expect(spans.at(-1)!.properties.style).toBe(`--ink-delay:${INK_MAX_DELAY_MS}ms`);
  const code = (div.children[1] as unknown as { children: { children: { type: string }[] }[] }).children[0];
  expect(code.children[0].type).toBe("text");
  expect(state.total).toBe(60);
  const idle: InkState = { baseline: Infinity, chunkStart: Infinity, total: 0 };
  const plain = run(idle, root(el("p", text("hello"))));
  expect((plain.children[0] as unknown as { children: unknown[] }).children).toHaveLength(1);
  expect(idle.total).toBe(5);
});

it("streamed growth animates only the new characters; history and settled messages stay plain", () => {
  const { container, rerender } = render(<MarkdownMessage body="Hello" />);
  expect(container.querySelectorAll(".ink-char")).toHaveLength(0);
  rerender(<MarkdownMessage body="Hello world" />);
  const fresh = [...container.querySelectorAll(".ink-char")].map(n => n.textContent).join("");
  expect(fresh).toBe(" world");
  const first = container.querySelector(".ink-char");
  rerender(<MarkdownMessage body="Hello world!" />);
  expect(container.querySelector(".ink-char")).toBe(first);
  expect(container.querySelectorAll(".ink-char")).toHaveLength(7);
  act(() => vi.advanceTimersByTime(2000));
  expect(container.querySelectorAll(".ink-char")).toHaveLength(0);
  expect(container.textContent).toContain("Hello world!");
});

it("bounds animated characters across paragraphs without losing prose", () => {
  const { container, rerender } = render(<MarkdownMessage body="abc" />);
  const text = "这一段".repeat(40);
  rerender(<MarkdownMessage body={"abc" + text + "\n\n" + text} />);
  expect(container.querySelectorAll(".ink-char")).toHaveLength(64);
  expect([...container.querySelectorAll("p")].map(node => node.textContent)).toEqual(["abc" + text, text]);
});
