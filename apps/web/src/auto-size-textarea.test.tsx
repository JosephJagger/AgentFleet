// @vitest-environment jsdom
import { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoSizeTextarea } from "./lib/auto-size-textarea";

function Input({ value, context = "A", hidden = false }: { value: string; context?: string; hidden?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoSizeTextarea(ref, value, `${context}:${hidden}`);
  return hidden ? null : <textarea aria-label="draft" ref={ref} value={value} readOnly />;
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("随内容增高、超过上限后滚动，清空或切换草稿时缩回", () => {
  vi.spyOn(HTMLTextAreaElement.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) { return 20 + this.value.length * 5; });
  const { rerender } = render(<Input value="" />);
  const input = screen.getByLabelText("draft") as HTMLTextAreaElement;
  expect(input.style.height).toBe("40px");
  rerender(<Input value="some longer content" />);
  expect(parseFloat(input.style.height)).toBeGreaterThan(40);
  rerender(<Input value={"x".repeat(100)} />);
  expect(input.style.height).toBe("180px");
  expect(input.style.overflowY).toBe("auto");
  rerender(<Input value="" context="B" />);
  expect(input.style.height).toBe("40px");
  expect(input.style.overflowY).toBe("hidden");
});
it("加载结束和窗口变化后重新计算，不丢失输入节点", () => {
  vi.spyOn(HTMLTextAreaElement.prototype, "clientWidth", "get").mockReturnValue(300);
  let height = 60;
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => height);
  const { rerender } = render(<Input value="restored draft" hidden />);
  rerender(<Input value="restored draft" />);
  const input = screen.getByLabelText("draft") as HTMLTextAreaElement;
  expect(input.style.height).toBe("60px");
  height = 120; fireEvent.resize(window);
  expect(input.style.height).toBe("120px");
  expect(screen.getByLabelText("draft")).toBe(input);
});
it("键盘压缩已有草稿时露出末尾光标，不强制滚动正在编辑的中段", () => {
  let notify!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  try {
    let height = 126;
    vi.spyOn(HTMLTextAreaElement.prototype, "clientWidth", "get").mockReturnValue(360);
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(126);
    render(<Input value={"第一行\n第二行\n第三行\n最后一行"} />);
    const input = screen.getByLabelText("draft") as HTMLTextAreaElement;
    Object.defineProperty(input, "clientHeight", { get: () => height });
    notify();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.style.maxHeight = "72px";
    height = 72;
    notify();
    expect(input.style.overflowY).toBe("auto");
    expect(input.scrollTop).toBe(54);
    input.setSelectionRange(2, 4);
    input.scrollTop = 8;
    input.style.maxHeight = "56px";
    height = 56;
    notify();
    expect(input.scrollTop).toBe(8);
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("从不把真实输入框塌成 0px，高度未变化时不重复写入", () => {
  vi.spyOn(HTMLTextAreaElement.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) { return 20 + this.value.length * 5; });
  const written: string[] = [];
  let target: CSSStyleDeclaration | undefined;
  const descriptor = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, "height")!;
  Object.defineProperty(CSSStyleDeclaration.prototype, "height", { configurable: true, get: descriptor.get, set(this: CSSStyleDeclaration, v: string) { if (this === target) written.push(v); descriptor.set!.call(this, v); } });
  try {
    const { rerender } = render(<Input value="ab" />);
    const input = screen.getByLabelText("draft") as HTMLTextAreaElement;
    target = input.style;
    rerender(<Input value="ab" context="same-line" />);
    rerender(<Input value="abc" />);
    expect(written).toEqual([]);
    expect(input.style.height).toBe("40px");
    rerender(<Input value={"x".repeat(20)} />);
    expect(written).toEqual(["120px"]);
    expect(written.some(value => value.startsWith("0"))).toBe(false);
  } finally {
    Object.defineProperty(CSSStyleDeclaration.prototype, "height", descriptor);
  }
});
