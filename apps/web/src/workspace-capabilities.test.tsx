// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectFilesPanel } from "./components/ProjectFilesPanel";
import { SessionWorkspace } from "./components/SessionWorkspace";
import { api } from "./lib/api";
import type { CommandReceipt, FleetSession } from "./lib/types";
vi.mock("./lib/api", () => ({ api: { command: vi.fn(), worktreeDiff: vi.fn() } }));
const session = { id: "s", nativeThreadId: "t", executionSegmentId: "e", threadControlVersion: 1, projectLeaseVersion: 1, actions: { manage: { allowed: true } } } as FleetSession;
afterEach(cleanup);
beforeEach(() => {
 HTMLDialogElement.prototype.showModal = function() { this.setAttribute("open", ""); };
 HTMLDialogElement.prototype.close = function() { this.removeAttribute("open"); }; vi.clearAllMocks(); vi.mocked(api.command).mockResolvedValue({ command: { id: "read" } as CommandReceipt }); });
it("refreshing an identical file receipt preserves unsaved edits", async () => {
 const props = { session, commands: [] as CommandReceipt[], onChanged: vi.fn() };
 const view = render(<ProjectFilesPanel {...props}/>);
 fireEvent.change(screen.getByLabelText("项目内文件路径"), { target: { value: "test.txt" } });
 fireEvent.click(screen.getByRole("button", { name: "读取文件" }));
 await waitFor(() => expect(api.command).toHaveBeenCalledOnce());
 const receipt = { id: "read", state: "succeeded", codexResult: { operation: "files.read", status: "available", rows: [{ name: "revision", detail: "a".repeat(64), status: "" }, { name: "content:0", detail: "old", status: "" }] } } as CommandReceipt;
 view.rerender(<ProjectFilesPanel {...props} commands={[receipt]}/>);
 await waitFor(() => expect((screen.getByLabelText("文件内容") as HTMLTextAreaElement).value).toBe("old"));
 fireEvent.change(screen.getByLabelText("文件内容"), { target: { value: "draft" } });
 view.rerender(<ProjectFilesPanel {...props} commands={[structuredClone(receipt)]}/>);
 expect((screen.getByLabelText("文件内容") as HTMLTextAreaElement).value).toBe("draft");
});
it("workspace separates files, commands and integrations from session configuration", () => {
 render(<SessionWorkspace session={session} commands={[]} onChanged={vi.fn()}/>);
 expect(screen.queryByRole("dialog")).toBeNull();
 fireEvent.click(screen.getByRole("button", {name:"项目工具"}));
 expect(screen.getByRole("dialog", {name:"项目工具"})).toBeTruthy();
 expect(screen.getByRole("button", { name: "文件" })).toBeTruthy();
 fireEvent.click(screen.getByRole("button", { name: "集成" }));
 fireEvent.click(screen.getByText("项目集成", { selector: "summary > span" }));
 expect(screen.queryByRole("option", { name: "退出原生账号" })).toBeNull();
 expect(screen.getByRole("option", { name: "查看 MCP 工具与资源" })).toBeTruthy();
});

it("工作树差异只发起一次只读请求，并支持在下次打开时刷新", async () => {
 vi.mocked(api.worktreeDiff).mockResolvedValue({ branch: "feature", base: "main", stat: "file.txt", status: [" M file.txt"], patch: "+new", truncated: false });
 const props = { session: { ...session, projectId: "lane" }, commands: [], onChanged: vi.fn(), worktree: true };
 const view = render(<SessionWorkspace {...props} />);
 expect(api.worktreeDiff).not.toHaveBeenCalled();
 view.rerender(<SessionWorkspace {...props} shortcut={{ action: "diff", nonce: 1 }} />);
 expect(await screen.findByText("+new")).toBeTruthy();
 expect(api.worktreeDiff).toHaveBeenCalledOnce();
 expect(api.worktreeDiff).toHaveBeenCalledWith("lane", expect.any(AbortSignal));
 expect(api.command).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button", { name: "关闭项目工具" }));
 view.rerender(<SessionWorkspace {...props} shortcut={{ action: "diff", nonce: 2 }} />);
 await waitFor(() => expect(api.worktreeDiff).toHaveBeenCalledTimes(2));
});

it("主目录差异预填只读 Git 命令，并保留运行确认", () => {
 render(<SessionWorkspace session={session} commands={[]} onChanged={vi.fn()} shortcut={{ action: "diff", nonce: 1 }} />);
 expect((screen.getByLabelText("要执行的命令") as HTMLTextAreaElement).value).toBe("git --no-pager diff --no-color --no-ext-diff --no-textconv HEAD --");
 expect((screen.getByRole("button", { name: "运行命令" }) as HTMLButtonElement).disabled).toBe(true);
 expect(api.command).not.toHaveBeenCalled();
 expect(api.worktreeDiff).not.toHaveBeenCalled();
});

it("子代理命令打开进度并只读查询一次", async () => {
 const props = { session, commands: [], onChanged: vi.fn() };
 const shortcut = { action: "subagents", nonce: 1 } as const;
 const view = render(<SessionWorkspace {...props} shortcut={shortcut} />);
 expect(screen.getByText("子代理进度").closest("details")?.open).toBe(true);
 expect(api.command).toHaveBeenCalledOnce();
 expect(api.command).toHaveBeenCalledWith("s", expect.objectContaining({ type: "codex.manage", payload: { operation: "subagents.read", arguments: {} } }));
 await waitFor(() => expect(props.onChanged).toHaveBeenCalledOnce());
 fireEvent.click(screen.getByRole("button", { name: "命令" }));
 fireEvent.click(screen.getByRole("button", { name: "历史" }));
 expect(api.command).toHaveBeenCalledOnce();
});
