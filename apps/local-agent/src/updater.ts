import { createHash } from "node:crypto";
import { recordUpdateProgress } from "./installation.js";
import { retryUpdateDownload } from "./update-network.js";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentError } from "./errors.js";
import type { StateStore } from "./store.js";
import { prepareUpdateTransaction, readUpdateTransaction, restoreUpdateTransaction, writeUpdateTransaction } from "./supervisor.js";
import { parseManagedRuntimeTarget, prepareManagedRuntime } from "./managed-runtime-update.js";
import { codexNetworkEnvironment } from "./system-proxy.js";

const MAX_MANIFEST_BYTES = 64 * 1_024;
const MAX_INSTALLER_BYTES = 512 * 1_024;
const UPDATE_TIMEOUT_MS = 10 * 60_000;

type FetchLike = typeof fetch;

export type UpdateCheckResult = "current" | "busy" | "staged" | "deferred";

export function windowsUpdateRestartScript(): string {
  return "$ErrorActionPreference='SilentlyContinue'; for($i=0;$i -lt 24;$i++){ Start-Sleep -Seconds 5; $task=Get-ScheduledTask -TaskName 'AgentFleet-Background' -ErrorAction SilentlyContinue; if($task -and $task.State -ne 'Running'){ Start-ScheduledTask -TaskName 'AgentFleet-Background'; exit 0 } }; exit 1";
}

export function scheduleWindowsUpdateRestart(): void {
  if (process.platform !== "win32") return;
  const encoded = Buffer.from(windowsUpdateRestartScript(), "utf16le").toString("base64");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
    detached: true, windowsHide: true, stdio: "ignore",
  });
  child.unref();
}

export function compareReleaseVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    if (!/^\d+\.\d+\.\d+$/.test(value)) {
      throw new AgentError("UPDATE_VERSION_INVALID", `invalid AgentFleet release version: ${value}`);
    }
    return value.split(".").map((part) => Number.parseInt(part, 10));
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** An externally activated agent can leave a drain newer than the retained
 * runtime transaction. Installed versions prove completion independently. */
export async function clearCompletedAgentUpdateDrain(store: StateStore, currentVersion: string): Promise<void> {
  const drain = store.snapshot().maintenanceDrain;
  const match = /^agent-update-(\d+\.\d+\.\d+)$/.exec(drain?.operationId ?? "");
  if (match && compareReleaseVersions(match[1]!, currentVersion) <= 0) await store.setMaintenanceDrain(undefined);
}

async function fetchBoundedText(
  fetchImpl: FetchLike,
  url: string,
  maximumBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  const response = await retryUpdateDownload(() => fetchImpl(url, {
    signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    redirect: "error",
    headers: { accept: "application/json, text/plain;q=0.9" },
  }), signal);
  if (!response.ok) throw new AgentError("UPDATE_DOWNLOAD_FAILED", `update download returned HTTP ${response.status}`);
  const contents = await response.text();
  if (Buffer.byteLength(contents, "utf8") > maximumBytes) {
    throw new AgentError("UPDATE_DOWNLOAD_INVALID", "update response exceeded its size limit");
  }
  return contents;
}

function releaseVersionFromManifest(contents: string): string {
  let value: unknown;
  try {
    value = JSON.parse(contents) as unknown;
  } catch {
    throw new AgentError("UPDATE_MANIFEST_INVALID", "release manifest is not valid JSON");
  }
  if (
    typeof value !== "object" || value === null ||
    (value as { schemaVersion?: unknown }).schemaVersion !== 1 ||
    typeof (value as { version?: unknown }).version !== "string"
  ) {
    throw new AgentError("UPDATE_MANIFEST_INVALID", "release manifest has an unsupported shape");
  }
  const version = (value as { version: string }).version;
  compareReleaseVersions(version, version);
  return version;
}

export function retryableUpdateFailure(code: string, message: string): boolean {
  if (/SHA-256|checksum|digest|schema|version mismatch|unsafe/i.test(message)) return false;
  return code === "UPDATE_INSTALL_TIMEOUT" || /ECONNRESET|ETIMEDOUT|curl: \((?:6|7|18|28|35|56)\)|HTTP (?:429|5\d\d)|connection reset|timed out/i.test(message);
}

export function eligibleForAgentRollout(manifest: string, machineId?: string, platform = `${process.platform}-${process.arch}`, now = Date.now()): boolean {
  const value = JSON.parse(manifest).rollout;
  if (value === undefined) return true; // Older manifests mean a full release.
  if (!value || !Number.isInteger(value.percentage) || value.percentage < 0 || value.percentage > 100 || typeof value.seed !== "string" || !value.seed || value.seed.length > 100) throw new AgentError("UPDATE_ROLLOUT_INVALID", "发布批次配置无效，已保留原版本。");
  if (value.platforms !== undefined && (!Array.isArray(value.platforms) || value.platforms.some((item: unknown) => typeof item !== "string"))) throw new AgentError("UPDATE_ROLLOUT_INVALID", "发布平台配置无效");
  if (value.notBefore !== undefined && (typeof value.notBefore !== "string" || !Number.isFinite(Date.parse(value.notBefore)))) throw new AgentError("UPDATE_ROLLOUT_INVALID", "发布时间无效");
  if (value.notBefore && now < Date.parse(value.notBefore)) return false;
  if (value.platforms && !value.platforms.includes(platform)) return false;
  if (value.percentage === 100) return true;
  if (!machineId) return false;
  const bucket = createHash("sha256").update(`${value.seed}:${machineId}`).digest().readUInt32BE(0) % 100;
  return bucket < value.percentage;
}

export async function stageAgentUpdate(options: {
  installer: string;
  controlPlaneUrl: string;
  dataDir: string;
  signal?: AbortSignal;
  prepareOnly?: boolean;
  expectedVersion?: string;
}): Promise<void> {
  if (process.platform === "win32") {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "agentfleet-update-"));
    const installerPath = join(temporaryDirectory, "install.ps1");
    try {
      await writeFile(installerPath, options.installer, { encoding: "utf8", mode: 0o600 });
      await runInstaller("powershell.exe", [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
        "-File", installerPath, "-Mode", options.prepareOnly ? "Prepare" : "Stage", "-Url", options.controlPlaneUrl,
      ], undefined, options.signal, await codexNetworkEnvironment({ ...process.env, ...(options.expectedVersion ? { AGENTFLEET_EXPECTED_VERSION: options.expectedVersion } : {}) }));
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
    return;
  }
  await runInstaller("/bin/sh", [
    "-s", "--", options.prepareOnly ? "--prepare-only" : "--stage-only", "--url", options.controlPlaneUrl, "--data-dir", options.dataDir,
  ], options.installer, options.signal, { ...process.env, ...(options.expectedVersion ? { AGENTFLEET_EXPECTED_VERSION: options.expectedVersion } : {}) });
}

async function runInstaller(
  executable: string,
  args: string[],
  stdin: string | undefined,
  signal?: AbortSignal,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (signal?.aborted) throw signal.reason;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      env: environment,
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const terminate = (kind: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, kind);
        else if (child.pid) { const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); killer.on("error", () => child.kill()); }
      } catch { /* Installer already exited. */ }
    };
    let output = "";
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-64 * 1_024);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.stdin?.on("error", () => undefined);
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; terminate("SIGKILL"); }, UPDATE_TIMEOUT_MS);
    timeout.unref();
    const abort = () => terminate("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (code, closeSignal) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) {
        reject(signal.reason);
      } else if (code === 0) {
        resolve();
      } else {
        reject(new AgentError(
          timedOut ? "UPDATE_INSTALL_TIMEOUT" : "UPDATE_INSTALL_FAILED",
          `AgentFleet update installer failed (${closeSignal ?? `exit ${code ?? "unknown"}`}): ${output.trim().slice(-2_000)}`,
        ));
      }
    });
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
}

export interface AgentAutoUpdaterOptions {
  currentVersion: string;
  machineId?: string;
  controlPlaneUrl: string;
  dataDir: string;
  canUpdate(): boolean;
  onStaged(version: string): void;
  logger: { info(message: string): void; warn(message: string): void };
  initialDelayMs?: number;
  intervalMs?: number;
  fetchImpl?: FetchLike;
  stageUpdate?: typeof stageAgentUpdate;
  prepareUpdate?: typeof stageAgentUpdate;
  store?: StateStore;
  onPhase?: (phase: string, version: string) => void;
  onRuntimePhase?: (phase: string, version: string) => void;
  onRuntimeError?: (message: string) => void;
  runtimeSource?: "managed" | "host";
  currentRuntimeVersion?: string;
  needsRuntimeRepair?: () => boolean;
  /** Forward Codex runtime upgrades wait for an explicit user confirmation (rollbacks and repairs do not). */
  confirmRuntimeUpgrade?: boolean;
  prepareRuntime?: typeof prepareManagedRuntime;
  onError?: (message: string) => void;
}

export class AgentAutoUpdater {
  private readonly options: AgentAutoUpdaterOptions;
  private readonly fetchImpl: FetchLike;
  private readonly stageUpdate: typeof stageAgentUpdate;
  private timer: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private stopped = false;
  private hintedRevision = "";
  private wakePending = false;
  private lastWakeAt = 0;
  private staged = false;
  private preparedVersion: string | undefined;
  private targetVersion = "";
  private checkingRuntime = false;
  private pendingRuntimeVersion: string | undefined;
  private checkActive: Promise<UpdateCheckResult> | undefined;

  constructor(options: AgentAutoUpdaterOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.stageUpdate = options.stageUpdate ?? stageAgentUpdate;
  }

  start(): void {
    if (this.stopped || this.timer || this.active) return;
    this.schedule(this.options.initialDelayMs ?? 30_000);
  }

  /** A hint only schedules a verified read; it never authorizes an installation. */
  notifyRelease(revision: string): void {
    if (this.stopped || this.staged || this.hintedRevision === revision) return;
    this.hintedRevision = revision;
    this.wakePending = true;
    if (!this.active && !this.checkActive) this.scheduleHint();
  }

  private scheduleHint(): void {
    this.wakePending = false;
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(0, this.lastWakeAt + 30_000 - Date.now()) + Math.floor(Math.random() * 3_000);
    this.lastWakeAt = Date.now() + delay;
    this.schedule(delay);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort(new AgentError("UPDATE_STOPPED", "automatic updater stopped"));
    await this.active?.catch(() => undefined);
  }

  /** Approve exactly the upgrade that was offered; a stale or different version is refused. */
  async confirmRuntime(version: string): Promise<void> {
    if (!this.options.store) throw new AgentError("UPDATE_SERVICE_REQUIRED", "automatic updates require an installed AgentFleet service");
    if (!/^\d+\.\d+\.\d+$/.test(version) || this.pendingRuntimeVersion !== version) throw new AgentError("RUNTIME_CONFIRM_STALE", "待确认的版本已变化，请刷新后重新查看");
    await this.options.store.update((state) => { state.confirmedRuntimeVersion = version; });
    // Apply promptly instead of waiting for the next poll; failures are reported through the usual callbacks.
    void this.checkNow().catch(() => undefined);
  }

  async checkNow(signal?: AbortSignal): Promise<UpdateCheckResult> {
    if (this.staged) return "staged";
    if (this.checkActive) return this.checkActive;
    this.checkActive = this.performCheck(signal).catch(async (error) => {
      const message = error instanceof Error ? error.message.slice(0, 500) : "更新失败";
      if (!this.checkingRuntime && this.options.store) await recordUpdateProgress(this.options.dataDir, "failed", this.targetVersion, message).catch(() => undefined);
      if (this.checkingRuntime) this.options.onRuntimeError?.(message); else this.options.onError?.(message);
      const drain = this.options.store?.snapshot().maintenanceDrain;
      if (drain?.operationId.startsWith("agent-update-") || drain?.operationId.startsWith("runtime-update-")) await this.options.store?.setMaintenanceDrain(undefined);
      throw error;
    }).finally(() => { this.checkActive = undefined; if (this.wakePending && !this.active && !this.stopped && !this.staged) this.scheduleHint(); });
    return this.checkActive;
  }

  private async phase(phase: string, version: string): Promise<void> {
    this.targetVersion = version;
    if (this.options.store) await recordUpdateProgress(this.options.dataDir, phase, version);
    this.options.onPhase?.(phase, version);
  }

  private async performCheck(signal?: AbortSignal): Promise<UpdateCheckResult> {
    let agent: UpdateCheckResult;
    try { agent = await this.performAgentCheck(signal); }
    catch (error) {
      // A failed Agent check must not hide the Codex target. Preparation is safe,
      // but never perform another activation while an Agent failure is unresolved.
      const transaction = this.options.store ? await readUpdateTransaction(this.options.dataDir) : undefined;
      if (!transaction || ["succeeded", "rolled_back", "failed"].includes(transaction.phase)) {
        try { await this.performRuntimeCheck(signal, true); }
        catch (runtimeError) { this.options.onRuntimeError?.(runtimeError instanceof Error ? runtimeError.message : "运行时准备失败"); }
      }
      this.checkingRuntime = false;
      throw error;
    }
    if (agent === "staged") return agent;
    const runtime = await this.performRuntimeCheck(signal, agent === "busy");
    return runtime === "current" ? agent : runtime;
  }

  private async performAgentCheck(signal?: AbortSignal): Promise<UpdateCheckResult> {
    this.checkingRuntime = false;
    if (this.options.store) await clearCompletedAgentUpdateDrain(this.options.store, this.options.currentVersion);
    if (this.options.store) {
      const drain = this.options.store.snapshot().maintenanceDrain;
      const tx = await readUpdateTransaction(this.options.dataDir);
      if (drain && /^(agent|runtime)-update-/.test(drain.operationId) && (!tx || ["succeeded", "rolled_back", "failed"].includes(tx.phase))) await this.options.store.finishUpdateAdmission(drain.operationId);
    }
    const baseUrl = this.options.controlPlaneUrl.replace(/\/$/, "");
    const manifest = await fetchBoundedText(
      this.fetchImpl,
      `${baseUrl}/downloads/manifest.json`,
      MAX_MANIFEST_BYTES,
      signal,
    );
    const availableVersion = releaseVersionFromManifest(manifest);
    if (compareReleaseVersions(availableVersion, this.options.currentVersion) <= 0) return "current";
    if (!eligibleForAgentRollout(manifest, this.options.machineId)) {
      await this.phase("rollout_wait", availableVersion);
      return "deferred";
    }
    const failed = this.options.store ? await readUpdateTransaction(this.options.dataDir) : undefined;
    if (failed && ["rolled_back", "failed"].includes(failed.phase) && failed.targetVersion === availableVersion && (!failed.retryable || (failed.attempts ?? 1) >= 3)) {
      throw new AgentError("UPDATE_ROLLOUT_PAUSED", "此版本此前在本机升级失败，已保留原运行版本并暂停重复安装；请使用主机安装命令修复，或等待修正版");
    }
    if (failed?.targetVersion === availableVersion && failed.retryable && Date.now() - Date.parse(failed.updatedAt ?? failed.startedAt) < 60_000) {
      throw new AgentError("UPDATE_RETRY_PENDING", "上次更新因临时错误中断，稍后可重试；原版本仍保留。");
    }
    const installerPath = process.platform === "darwin" ? "/install-macos" : process.platform === "win32" ? "/install.ps1" : "/install";
    const prepare = this.options.prepareUpdate ?? (this.options.stageUpdate ? undefined : stageAgentUpdate);
    let preparedInstaller: string | undefined;
    if (prepare && this.preparedVersion !== availableVersion) {
      await this.phase("downloading", availableVersion);
      preparedInstaller = await fetchBoundedText(this.fetchImpl, `${baseUrl}${installerPath}`, MAX_INSTALLER_BYTES, signal);
      await prepare({ installer: preparedInstaller, controlPlaneUrl: baseUrl, dataDir: this.options.dataDir, prepareOnly: true, expectedVersion: availableVersion, ...(signal ? { signal } : {}) });
      this.preparedVersion = availableVersion;
      await this.phase("prepared", availableVersion);
    }
    const state = this.options.store?.snapshot();
    if (state && Object.values(state.commandJournal).some(command => command.state === "unknown" && !state.recoveryDisposals?.[command.commandId])) {
      throw new AgentError("UPDATE_RECOVERY_REQUIRED", "主机有结果待核验的操作，升级未开始。请先点击「一键恢复连接」，再检查更新；不会重发原任务。");
    }
    await this.phase("waiting_for_idle", availableVersion);
    if (!this.options.canUpdate()) return "busy";
    const installer = preparedInstaller ?? await fetchBoundedText(
      this.fetchImpl,
      `${baseUrl}${installerPath}`,
      MAX_INSTALLER_BYTES,
      signal,
    );
    if (process.platform === "win32" ? !installer.startsWith("param(") : !installer.startsWith("#!/bin/sh\n")) {
      throw new AgentError("UPDATE_INSTALLER_INVALID", "downloaded installer is not an AgentFleet platform installer");
    }
    if (!this.options.canUpdate()) return "busy";
    const admission = `agent-update-${availableVersion}`;
    if (this.options.store && !await this.options.store.tryBeginUpdate(admission)) return "busy";
    if (!this.options.canUpdate()) {
      await this.options.store?.finishUpdateAdmission(admission);
      return "busy";
    }
    const transaction = this.options.store ? { ...await prepareUpdateTransaction(this.options.dataDir, availableVersion), attempts: failed?.targetVersion === availableVersion ? (failed.attempts ?? 1) + 1 : 1 } : undefined;
    if (transaction) await writeUpdateTransaction(this.options.dataDir, transaction);
    try {
      await this.phase("installing", availableVersion);
      await this.stageUpdate({
        installer,
        controlPlaneUrl: baseUrl,
        dataDir: this.options.dataDir,
        expectedVersion: availableVersion,
        ...(signal === undefined ? {} : { signal }),
      });
      if (transaction) await writeUpdateTransaction(this.options.dataDir, { ...transaction, phase: "staged" });
      await this.phase("restarting", availableVersion);
    } catch (error) {
      if (transaction) {
        const message = error instanceof Error ? error.message : String(error);
        const code = error instanceof AgentError ? error.code : "UPDATE_INSTALL_FAILED";
        const retryable = retryableUpdateFailure(code, message);
        await restoreUpdateTransaction(this.options.dataDir, { ...transaction, failureCode: code, retryable }, message);
      }
      await this.options.store?.setMaintenanceDrain(undefined);
      throw error;
    }
    this.staged = true;
    this.options.onStaged(availableVersion);
    return "staged";
  }

  private async performRuntimeCheck(signal?: AbortSignal, prepareOnly = false): Promise<UpdateCheckResult> {
    this.checkingRuntime = true;
    if (this.options.runtimeSource !== "managed" || !this.options.currentRuntimeVersion || !this.options.store) return "current";
    const response = await retryUpdateDownload(() => this.fetchImpl(`${this.options.controlPlaneUrl.replace(/\/$/, "")}/api/runtime-release/target`, { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]) }), signal);
    if (response.status === 404) return "current";
    if (!response.ok) throw new AgentError("RUNTIME_TARGET_UNAVAILABLE", `托管目标检查失败 HTTP ${response.status}`);
    const contents = await response.text(); if (contents.length > MAX_MANIFEST_BYTES) throw new AgentError("RUNTIME_TARGET_INVALID", "托管目标信息超限");
    const target = parseManagedRuntimeTarget(JSON.parse(contents).target);
    if (!target || (target.version === this.options.currentRuntimeVersion && !this.options.needsRuntimeRepair?.()) || (!target.rollback && compareReleaseVersions(target.version, this.options.currentRuntimeVersion) < 0)) {
      this.options.onRuntimePhase?.("current", this.options.currentRuntimeVersion);
      return "current";
    }
    const failed = await readUpdateTransaction(this.options.dataDir);
    if (failed && ["rolled_back", "failed"].includes(failed.phase) && failed.targetRuntimeRevision === target.revision) throw new AgentError("RUNTIME_ROLLOUT_PAUSED", "这个托管版本在本机更新失败并已回退，等待新的验证目标");
    if (this.options.confirmRuntimeUpgrade && !target.rollback && !this.options.needsRuntimeRepair?.() && this.options.store.snapshot().confirmedRuntimeVersion !== target.version) {
      // Nothing is downloaded or switched until the user approves this exact version.
      this.pendingRuntimeVersion = target.version;
      this.options.onRuntimePhase?.("awaiting_confirmation", target.version);
      return "current";
    }
    this.pendingRuntimeVersion = undefined;
    this.options.onRuntimePhase?.("preparing", target.version);
    const activate = await (this.options.prepareRuntime ?? prepareManagedRuntime)({ dataDir: this.options.dataDir, controlPlaneUrl: this.options.controlPlaneUrl, target, onPhase: phase => this.options.onRuntimePhase?.(phase, target.version), ...(signal ? { signal } : {}) });
    if (signal?.aborted) throw signal.reason;
    this.options.onRuntimePhase?.("waiting_for_idle", target.version);
    if (prepareOnly || !this.options.canUpdate()) return "busy";
    // A prepared target may have been withdrawn while downloading. Never activate it blindly.
    const refreshed = await retryUpdateDownload(() => this.fetchImpl(`${this.options.controlPlaneUrl.replace(/\/$/, "")}/api/runtime-release/target`, { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]) }), signal);
    if (!refreshed.ok) throw new AgentError("RUNTIME_TARGET_UNAVAILABLE", `托管目标检查失败 HTTP ${refreshed.status}`);
    const latestText = await refreshed.text();
    if (latestText.length > MAX_MANIFEST_BYTES) throw new AgentError("RUNTIME_TARGET_INVALID", "托管目标信息超限");
    const latest = parseManagedRuntimeTarget(JSON.parse(latestText).target);
    if (JSON.stringify(latest) !== JSON.stringify(target)) return "deferred";
    const admission = `runtime-update-${target.revision}`;
    if (!this.options.canUpdate() || !await this.options.store.tryBeginUpdate(admission)) return "busy";
    if (!this.options.canUpdate()) {
      await this.options.store.finishUpdateAdmission(admission);
      return "busy";
    }
    this.options.onRuntimePhase?.("activating", target.version);
    const transaction = { ...await prepareUpdateTransaction(this.options.dataDir, this.options.currentVersion), targetRuntimeVersion: target.version, targetRuntimeRevision: target.revision };
    try {
      await writeUpdateTransaction(this.options.dataDir, transaction);
      await activate();
      await writeUpdateTransaction(this.options.dataDir, { ...transaction, phase: "staged" });
    } catch (error) {
      await restoreUpdateTransaction(this.options.dataDir, transaction, error instanceof Error ? error.message : "托管切换失败");
      // A failed attempt consumes the approval; a later retry must be confirmed again.
      await this.options.store.update((state) => { delete state.confirmedRuntimeVersion; }).catch(() => undefined);
      throw error;
    }
    if (this.options.store.snapshot().confirmedRuntimeVersion) await this.options.store.update((state) => { delete state.confirmedRuntimeVersion; });
    this.staged = true;
    this.options.onStaged(this.options.currentVersion);
    return "staged";
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.controller = new AbortController();
      this.active = this.runCheck(this.controller.signal).finally(() => {
        this.active = undefined;
        this.controller = undefined;
      });
    }, delayMs);
    this.timer.unref();
  }

  private async runCheck(signal: AbortSignal): Promise<void> {
    let result: UpdateCheckResult = "current";
    try {
      result = await this.checkNow(signal);
      if (result === "staged") return;
    } catch (error) {
      if (!signal.aborted) {
        this.options.logger.warn(`automatic update check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (this.stopped || signal.aborted) return;
    if (this.wakePending) { this.scheduleHint(); return; }
    this.schedule(result === "busy" ? 60_000 : this.options.intervalMs ?? (this.options.runtimeSource === "managed" ? 15 * 60_000 : 6 * 60 * 60_000));
  }
}
