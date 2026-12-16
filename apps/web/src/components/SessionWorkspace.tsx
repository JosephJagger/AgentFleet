import { displayName } from "../lib/display-name";
import { SubagentsPanel } from "./SubagentsPanel";
import { WorkspaceHistory } from "./WorkspaceHistory";
import { WorkspaceTerminal } from "./WorkspaceTerminal";
import { createPortal } from "react-dom";
import { SessionConfiguration } from "./SessionConfiguration";
import { useEffect, useState } from "react";
import { FileText, Terminal, History, Plug, FolderOpen } from "lucide-react";
import { SettingsSections } from "./SettingsSections";
import { ProjectFilesPanel } from "./ProjectFilesPanel";
import { CodexOperationsPanel } from "./CodexOperationsPanel";
import { t, systemText } from "../i18n";
import { api } from "../lib/api";
import type { FleetSession, CommandReceipt, WorktreeDiff } from "../lib/types";

export type WorkspaceShortcut = { action: "subagents" | "diff"; nonce: number };

function WorkspaceDiff({ projectId }: { projectId: string }) {
  const [diff, setDiff] = useState<WorktreeDiff>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api.worktreeDiff(projectId, controller.signal).then(result => {
      if (!controller.signal.aborted) setDiff(result);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    });
    return () => controller.abort();
  }, [projectId]);

  if (error) return <p role="alert">{systemText(error)}</p>;
  if (!diff) return <p role="status">{t("正在读取…")}</p>;
  return <div className="worktree-diff">
    <p>{diff.branch} · {diff.base}</p>
    <pre>{diff.stat || t("没有已提交的差异")}</pre>
    {diff.status.length > 0 && <pre>{diff.status.join("\n")}</pre>}
    {diff.patch && <details open><summary>{t("完整补丁")}{diff.truncated ? ` (${t("已截断")})` : ""}</summary><pre className="worktree-diff__patch">{diff.patch}</pre></details>}
  </div>;
}

export function SessionWorkspace(props: { session: FleetSession; commands: CommandReceipt[]; onChanged: () => void; shortcut?: WorkspaceShortcut; worktree?: boolean }) {
  const [tab, setTab] = useState<"files" | "terminal" | "history" | "tools">("files");
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [activeShortcut, setActiveShortcut] = useState<WorkspaceShortcut>();
  const [terminalPreset, setTerminalPreset] = useState<number>();
  const { shortcut, worktree } = props;
  useEffect(() => {
    if (!shortcut) return;
    if (shortcut.action === "diff" && !worktree) {
      setTerminalPreset(shortcut.nonce);
      setTab("terminal");
    } else if (shortcut.action === "subagents") {
      setTab("history");
    }
    setActiveShortcut(shortcut);
    setOpened(true);
    setOpen(true);
  }, [shortcut, worktree]);
  const showingDiff = activeShortcut?.action === "diff" && worktree;
  return <><button type="button" className="button button--quiet session-config-trigger" aria-label={t("项目工具")} title={t("项目工具")} aria-haspopup="dialog" onClick={() => { setActiveShortcut(undefined); setOpened(true); setOpen(true); }}><FolderOpen size={18}/><span className="buzhou-full-label">{t("项目工具")}</span><span className="buzhou-focus-label" aria-hidden="true">{t("工具")}</span></button>
    {opened && createPortal(<SessionConfiguration request={open ? {section:"all",nonce:0} : undefined} heading={t(showingDiff ? "查看当前工作树差异" : "项目工具")} closeLabel={t("关闭项目工具")} title={displayName(`${props.session.projectAlias ?? ""} · ${props.session.machineName ?? ""}`)} onClose={() => { setOpen(false); setActiveShortcut(undefined); }}>
    {open && showingDiff && <WorkspaceDiff key={activeShortcut.nonce} projectId={props.session.projectId}/>}
    <div hidden={showingDiff}><p className="project-tools-description">{t("手动查看项目文件、执行命令，或查看会话历史与子代理。日常对话直接使用消息框即可。")}</p><div className="project-tools-panel">
    <SettingsSections label={t("项目工作区分类")} value={tab} onChange={value => { setTab(value); setActiveShortcut(undefined); }} items={[
      { id: "files", label: t("文件"), icon: <FileText size={17}/> }, { id: "terminal", label: t("命令"), icon: <Terminal size={17}/> }, { id: "history", label: t("历史"), icon: <History size={17}/> }, { id: "tools", label: t("集成"), icon: <Plug size={17}/> },
    ]}/>
    <div hidden={tab !== "files"}><ProjectFilesPanel {...props}/></div>
    <div hidden={tab !== "terminal"}><WorkspaceTerminal {...props} diffPreset={terminalPreset}/></div>
    {tab === "history" && <><SubagentsPanel {...props} shortcut={activeShortcut?.action === "subagents" ? activeShortcut.nonce : undefined}/><WorkspaceHistory {...props}/><CodexOperationsPanel {...props} title="会话与目标" initialOperation="goal.read" groups={["session", "experimental"]}/></>}
    {tab === "tools" && <CodexOperationsPanel {...props} title="项目集成" initialOperation="mcp.catalog" groups={["integrations"]}/>}
  </div></div></SessionConfiguration>, document.body)}</>;
}
