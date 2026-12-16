// @vitest-environment jsdom
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArchiveCenter, TotpSettings } from "./components/PanelArchiveSettings";
import {
  ArchiveButton,
  ArchiveProvider,
} from "./components/PanelArchives";
import { api } from "./lib/api";
import { requestPanelCode } from "./lib/panel-archives";
import { ApiError } from "./lib/types";
vi.mock("./lib/api", () => ({
  api: {
    totpStatus: vi.fn(),
    totpBegin: vi.fn(),
    totpConfirm: vi.fn(),
    archivePreview: vi.fn(),
    archiveMutation: vi.fn(),
    archives: vi.fn(),
  },
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,qr") },
}));
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.totpStatus).mockResolvedValue({
    bound: true,
    recoveryCodesRemaining: 10,
  });
  vi.mocked(api.archivePreview).mockResolvedValue({
    id: "s",
    name: "Session",
    kind: "session",
    provider: "claude",
    machine_id: "m",
    project_id: "p",
    version: "v",
    archived: false,
    parentArchived: false,
    sessionCount: 1,
  });
  vi.mocked(api.archiveMutation).mockResolvedValue({
    ok: true,
    cleanupState: "none",
  });
});
it("unbound archive explains verification and navigates only after confirmation", async () => {
  vi.mocked(api.totpStatus).mockResolvedValue({
    bound: false,
    recoveryCodesRemaining: 0,
  });
  const goBind = vi.fn();
  render(
    <ArchiveProvider goBind={goBind} onChanged={vi.fn()}>
      <ArchiveButton kind="session" id="s" />
    </ArchiveProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "归档" }));
  await screen.findByRole("dialog", { name: "先设置二次验证" });
  expect(goBind).not.toHaveBeenCalled();
  expect(api.archivePreview).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "暂不设置" }),
  );
  fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "前往设置" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "前往设置" }));
  expect(goBind).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.archiveMutation).not.toHaveBeenCalled();
});
it.each(["cancel", "escape"])(
  "unbound project %s stays on the page and restores focus",
  async (method) => {
    vi.mocked(api.totpStatus).mockResolvedValue({
      bound: false,
      recoveryCodesRemaining: 0,
    });
    const goBind = vi.fn();
    render(
      <ArchiveProvider goBind={goBind} onChanged={vi.fn()}>
        <ArchiveButton kind="project" id="p" />
      </ArchiveProvider>,
    );
    const trigger = screen.getByRole("button", { name: "归档" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", {
      name: "先设置二次验证",
    });
    if (method === "cancel")
      fireEvent.click(screen.getByRole("button", { name: "暂不设置" }));
    else fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(goBind).not.toHaveBeenCalled();
    expect(api.archiveMutation).not.toHaveBeenCalled();
  },
);
it("unbound native operations also wait for confirmation before navigation", async () => {
  vi.mocked(api.totpStatus).mockResolvedValue({
    bound: false,
    recoveryCodesRemaining: 0,
  });
  const goBind = vi.fn();
  render(
    <ArchiveProvider goBind={goBind} onChanged={vi.fn()}>
      Workbench
    </ArchiveProvider>,
  );
  let result: Promise<unknown>;
  await act(async () => {
    result = requestPanelCode().catch((error) => error);
  });
  await screen.findByRole("dialog", { name: "先设置二次验证" });
  expect(goBind).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "前往设置" }));
  expect(goBind).toHaveBeenCalledOnce();
  expect(await result!).toBeInstanceOf(Error);
});
it("a lost binding during submission shows the same prompt instead of redirecting", async () => {
  vi.mocked(api.archiveMutation).mockRejectedValueOnce(
    new ApiError("Bind first", 403, "TOTP_REQUIRED"),
  );
  const goBind = vi.fn();
  render(
    <ArchiveProvider goBind={goBind} onChanged={vi.fn()}>
      <ArchiveButton kind="session" id="s" />
    </ArchiveProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "归档" }));
  await screen.findByText("Session");
  fireEvent.change(screen.getByLabelText("6 位动态验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await screen.findByRole("dialog", { name: "先设置二次验证" });
  expect(goBind).not.toHaveBeenCalled();
});
it("all-agent archive submits the exact preview version and a six-digit code only after confirmation", async () => {
  const changed = vi.fn().mockResolvedValue(undefined);
  render(
    <ArchiveProvider goBind={vi.fn()} onChanged={changed}>
      <ArchiveButton kind="session" id="s" />
    </ArchiveProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "归档" }));
  await screen.findByText("Session");
  expect(api.archiveMutation).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("6 位动态验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  await waitFor(() =>
    expect(api.archiveMutation).toHaveBeenCalledWith(
      "session",
      "s",
      "archive",
      expect.objectContaining({
        code: "123456",
        version: "v",
        requestId: expect.any(String),
      }),
    ),
  );
  expect(changed).toHaveBeenCalledOnce();
});
it("recovery code can start replacement without an old TOTP code", async () => {
  vi.mocked(api.totpBegin).mockResolvedValue({
    id: "setup",
    secret: "ABC",
    uri: "otpauth://test",
    expiresAt: "2027-01-01",
  });
  render(<TotpSettings />);
  await screen.findByText("已绑定。归档、恢复和永久删除均需验证码。");
  fireEvent.change(screen.getByLabelText("手机丢失？使用恢复码"), {
    target: { value: "recovery" },
  });
  expect(
    screen.getByLabelText("6 位动态验证码").getAttribute("required"),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "验证并换绑" }));
  await waitFor(() =>
    expect(api.totpBegin).toHaveBeenCalledWith({
      code: "",
      recoveryCode: "recovery",
    }),
  );
  await screen.findByAltText("验证器绑定二维码");
});
it("archive center lists different providers and irreversible cleanup status", async () => {
  vi.mocked(api.archives).mockResolvedValue({
    items: [
      {
        id: "p",
        name: "Project",
        kind: "project",
        provider: "qwen",
        host: "Host",
        machineId: "m",
        archivedAt: "2026-11-06",
        deletedAt: null,
        cleanupState: "none",
      },
      {
        id: "d",
        name: "Deleted",
        kind: "project",
        provider: "grok",
        host: "Host",
        machineId: "m",
        archivedAt: null,
        deletedAt: "2026-11-06",
        cleanupState: "pending",
      },
    ],
    total: 2,
    nextOffset: null,
  });
  render(<ArchiveCenter refreshKey="1" />);
  await screen.findByText("Project");
  expect(screen.getByText("Host · qwen")).toBeTruthy();
  expect(screen.getByText("清理待重试")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "恢复" })).toHaveLength(1);
});
