import { isProviderId } from "./provider-catalog.js";
import { parseProviderRuntimeRequest } from "./provider-runtime-policy.js";
import { manageVersions, automaticVersionCleanup } from "./version-cleanup.js";
import { AGENT_VERSION } from "./constants.js";
import { AgentError, publicError } from "./errors.js";
import type { AgentRuntime } from "./runtime.js";
import type { StateStore } from "./store.js";
import type { MaintenanceOperation, MaintenanceType } from "./types.js";
import type { AgentAutoUpdater } from "./updater.js";
import { readUpdateTransaction, workerHealthDiagnostics } from "./supervisor.js";
import { collectServiceDiagnostics } from "./service-diagnostics.js";
import { delay } from "./util.js";

const TYPES: readonly MaintenanceType[] = ["directory.changes","provider.runtime","connection.repair", "catalog.refresh", "agent.update", "runtime.reconnect", "diagnostics.collect", "session.reconcile", "commands.reconcile", "images.preview", "images.clean", "project.add", "codex.host", "versions.preview", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"];

export class AgentMaintenance {
  private readonly active = new Set<string>();
  constructor(private readonly options: {
    store: StateStore; runtime: AgentRuntime; updater?: AgentAutoUpdater;
    report(result: Record<string, unknown>): void; signal: AbortSignal;
  }) {}

  async automaticVersionCleanup(): Promise<void> {
    if (!this.options.store.canSafelyRestart() || this.active.size || this.options.store.snapshot().maintenanceDrain) return;
    await automaticVersionCleanup({ dataDir: this.options.store.dataDir, referenceText: JSON.stringify(this.options.store.snapshot()) });
  }

  private report(operation: MaintenanceOperation): void {
    if(operation.operationType === "directory.changes" && operation.expiresAt && Date.parse(operation.expiresAt)<=Date.now())return;
    this.options.report({ operationId: operation.operationId, state: operation.state,
      ...(operation.result ? { result: operation.result } : {}), ...(operation.error ? { error: operation.error } : {}) });
  }

  private async reconcileUpdate(operation: MaintenanceOperation): Promise<boolean> {
    if (operation.state !== "running" || operation.operationType !== "agent.update") return false;
    const transaction = await readUpdateTransaction(this.options.store.dataDir);
    if (!transaction || transaction.startedAt < operation.createdAt) return false;
    if (["preparing", "staged", "verifying"].includes(transaction.phase)) {
      this.report({ ...operation, result: { phase: transaction.phase,
        health: await workerHealthDiagnostics(this.options.store.dataDir),
        readiness: this.options.runtime.getDiscoveryStatus?.(),
        targetVersion: transaction.targetVersion, targetRuntimeVersion: transaction.targetRuntimeVersion,
      } });
      return true;
    }
    const succeeded = transaction.phase === "succeeded" && transaction.targetVersion === AGENT_VERSION;
    const completed: MaintenanceOperation = { ...operation, state: succeeded ? "succeeded" : "failed", updatedAt: new Date().toISOString(),
      result: { version: AGENT_VERSION, phase: transaction.phase },
      ...(succeeded ? {} : { error: { code: "UPDATE_ROLLED_BACK", message: transaction.error ?? "the update was rolled back" } }) };
    await this.options.store.recordMaintenance(completed);
    if (this.options.store.snapshot().maintenanceDrain?.operationId === operation.operationId) await this.options.store.setMaintenanceDrain(undefined);
    this.report(completed);
    return true;
  }

  async replay(): Promise<void> {
    for (const operation of Object.values(this.options.store.snapshot().maintenanceOperations)) {
      if(operation.operationType === "directory.changes" && operation.expiresAt && Date.parse(operation.expiresAt)<=Date.now()) {
        if(operation.result){const cleared={...operation};delete cleared.result;await this.options.store.recordMaintenance(cleared);}
        continue;
      }
      if (operation.state === "running" && ["directory.changes", "provider.runtime", "images.preview", "images.clean", "codex.host", "versions.preview", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"].includes(operation.operationType) && !this.active.has(operation.operationId) && (["provider.runtime", "images.clean", "codex.host", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"].includes(operation.operationType) || operation.expiresAt && Date.parse(operation.expiresAt) <= Date.now())) {
        const stopped: MaintenanceOperation = { ...operation, state: "failed", updatedAt: new Date().toISOString(), error: { code: operation.operationType.startsWith("worktree.") ? "WORKTREE_OUTCOME_UNCONFIRMED" : ["codex.host","provider.runtime"].includes(operation.operationType) ? "OPERATION_UNCONFIRMED" : operation.operationType.startsWith("versions.") ? "VERSION_CLEANUP_UNCONFIRMED" : "IMAGE_CLEANUP_UNCONFIRMED", message: "操作已中断或过期，请先核验实际结果；不会自动重试" } };
        await this.options.store.recordMaintenance(stopped);
        if (this.options.store.snapshot().maintenanceDrain?.operationId === operation.operationId) await this.options.store.setMaintenanceDrain(undefined);
        this.report(stopped); continue;
      }
      if (!await this.reconcileUpdate(operation)) {
        this.report(operation);
        if (operation.state === "running" && !this.active.has(operation.operationId)) {
          void this.handle({ operationId: operation.operationId, operationType: operation.operationType, expiresAt: operation.expiresAt, recoveryTarget: operation.recoveryTarget, commands: operation.commands }).catch(() => undefined);
        }
      }
    }
  }

  async handle(offer: Record<string, unknown>): Promise<void> {
    if (typeof offer.operationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(offer.operationId) ||
      typeof offer.operationType !== "string" || !TYPES.includes(offer.operationType as MaintenanceType)) {
      throw new AgentError("MAINTENANCE_INVALID", "host operation is not in the maintenance allowlist");
    }
    const operationId = offer.operationId;
    const operationType = offer.operationType as MaintenanceType;
    const previous = this.options.store.snapshot().maintenanceOperations[operationId];
    const expiresAt = typeof offer.expiresAt === "string" ? offer.expiresAt : previous?.expiresAt;
    if (expiresAt && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())) {
      throw new AgentError("OPERATION_EXPIRED", "host operation has expired and will not be executed");
    }
    if (previous && previous.operationType !== operationType) throw new AgentError("MAINTENANCE_CONFLICT", "operation id already identifies a different action");
    if (previous?.state === "succeeded" || previous?.state === "failed" || this.active.has(operationId)) {
      if (previous) this.report(previous);
      return;
    }
    if (previous && ["provider.runtime", "images.clean", "codex.host", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"].includes(operationType)) {
      const stopped: MaintenanceOperation = { ...previous, state: "failed", error: { code: operationType.startsWith("worktree.") ? "WORKTREE_OUTCOME_UNCONFIRMED" : ["codex.host","provider.runtime"].includes(operationType) ? "OPERATION_UNCONFIRMED" : operationType === "versions.clean" ? "VERSION_CLEANUP_UNCONFIRMED" : "IMAGE_CLEANUP_UNCONFIRMED", message: "操作曾启动但未收到完整回执，请先核验实际结果；不会自动重试" }, updatedAt: new Date().toISOString() };
      await this.options.store.recordMaintenance(stopped);
      if (this.options.store.snapshot().maintenanceDrain?.operationId === operationId) await this.options.store.setMaintenanceDrain(undefined);
      this.report(stopped); return;
    }
    if (previous && await this.reconcileUpdate(previous)) return;
    this.active.add(operationId);
    const timestamp = new Date().toISOString();
    let operation: MaintenanceOperation = { operationId, operationType, state: "running", createdAt: previous?.createdAt ?? timestamp, updatedAt: timestamp, ...(expiresAt ? { expiresAt } : {}) };
    const progress = async (result: Record<string, unknown>) => {
      operation = { ...operation, result, updatedAt: new Date().toISOString() };
      await this.options.store.recordMaintenance(operation);
      this.report(operation);
    };
    if (["catalog.refresh", "directory.changes", "provider.runtime", "connection.repair", "session.reconcile", "images.preview", "images.clean", "project.add", "codex.host", "worktree.create", "worktree.merge", "worktree.remove"].includes(operationType)) operation.recoveryTarget = previous?.recoveryTarget ?? (offer.recoveryTarget as Record<string, unknown>);
    if (operationType === "commands.reconcile" && Array.isArray(offer.commands) && offer.commands.length <= 20 && offer.commands.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id))) operation.commands = offer.commands;
    const versionsMayClean = operationType !== "versions.clean" || this.options.store.canSafelyRestart();
    let staged = false;
    try {
      await progress({ phase: "running" });
      let result: Record<string, unknown>;
      if (operationType === "provider.runtime") {
        const providerRequest = parseProviderRuntimeRequest(operation.recoveryTarget);
        if (providerRequest.action === "confirm") {
          // The user approved one specific, already validated Codex upgrade; the updater verifies it is still the pending one.
          if (!this.options.updater) throw new AgentError("UPDATE_SERVICE_REQUIRED", "automatic updates require an installed AgentFleet service");
          await this.options.updater.confirmRuntime(providerRequest.version);
          result = await this.options.runtime.providerInventory();
        } else result = await this.options.runtime.manageProviderRuntime(operation.recoveryTarget, operationId,{signal:this.options.signal,expiresAt:operation.expiresAt!,progress});
      } else if (operationType === "versions.preview" || operationType === "versions.clean") {
        if (operationType === "versions.clean" && (!versionsMayClean || this.options.store.snapshot().maintenanceDrain)) throw new AgentError("VERSION_HOST_BUSY", "请在任务或通话结束后清理版本");
        if (operationType === "versions.clean") await this.options.store.setMaintenanceDrain(operationId);
        result = { ...await manageVersions({ dataDir: this.options.store.dataDir, referenceText: JSON.stringify(this.options.store.snapshot()) }, operationType === "versions.clean") };
      } else if (operationType === "codex.host") {
        result = await this.options.runtime.manageHostCodex(operation.recoveryTarget, operationId);
      } else if (operationType === "connection.repair") {
        const target=operation.recoveryTarget;
        if(!target) throw new AgentError("RECOVERY_TARGET_INVALID","缺少主机恢复目标");
        const commands=Array.isArray(target.commands)&&target.commands.length<=20&&target.commands.every(id=>typeof id==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(id))?target.commands as string[]:[];
        const superseded=Array.isArray(target.supersededMaintenanceOperationIds)&&target.supersededMaintenanceOperationIds.length<=50&&target.supersededMaintenanceOperationIds.every(id=>typeof id==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(id))?target.supersededMaintenanceOperationIds as string[]:[];
        const drain=this.options.store.snapshot().maintenanceDrain;
        if(drain&&drain.operationId!==operationId){
          const owner=this.options.store.snapshot().maintenanceOperations[drain.operationId];
          const ownerExpired=owner?.expiresAt!==undefined&&Number.isFinite(Date.parse(owner.expiresAt))&&Date.parse(owner.expiresAt)<=Date.now();
          if(!superseded.includes(drain.operationId)||owner?.state==="running"&&!ownerExpired)throw new AgentError("MAINTENANCE_BUSY","another maintenance operation is draining the agent");
          await this.options.store.setMaintenanceDrain(undefined);
        }
        await this.options.store.setMaintenanceDrain(operationId);
        for(const commandId of commands)await this.options.store.recoverLateTerminalTurn(commandId);
        result={...await this.options.runtime.repairConnection(target),reconciledCommands:commands.length};
      } else if (operationType === "directory.changes") {
        result = await this.options.runtime.previewDirectoryChanges(operation.recoveryTarget);
      } else if (operationType === "worktree.create" || operationType === "worktree.merge" || operationType === "worktree.remove") {
        result = await this.options.runtime.manageWorktree(operationType, operation.recoveryTarget);
      } else if (operationType === "project.add") {
        const target = operation.recoveryTarget;
        if (!target || typeof target.path !== "string" || typeof target.alias !== "string" || typeof target.createDirectory !== "boolean") {
          throw new AgentError("PROJECT_TARGET_INVALID", "project path, alias, and directory option are required");
        }
        if (target.providers !== undefined) {
          const providers = target.providers;
          if (!Array.isArray(providers) || !providers.length || !providers.every(isProviderId) || new Set(providers).size !== providers.length) {
            throw new AgentError("PROJECT_TARGET_INVALID", "请选择有效且不重复的智能体");
          }
          const { projects, discoveryReady } = await this.options.runtime.addProjectProviders(target.path, target.alias, target.createDirectory, providers);
          result = {
            projects: projects.map(project => ({ projectExternalId: project.id, provider: project.provider ?? "codex", alias: project.alias })),
            canonicalRoot: projects[0]!.root,
            discoveryReady,
          };
        } else {
          const project = await this.options.runtime.addProject(target.path, target.alias, target.createDirectory, isProviderId(target.provider) ? target.provider : "codex");
          result = { projectExternalId: project.id, alias: project.alias, canonicalRoot: project.root };
        }
      } else if (operationType === "images.preview" || operationType === "images.clean") {
        if (!operation.recoveryTarget) throw new AgentError("IMAGE_SCOPE_INVALID", "缺少会话清理目标");
        result = await this.options.runtime.manageSessionImages(operation.recoveryTarget, operationType === "images.clean");
      } else if (operationType === "session.reconcile") {
        if (!operation.recoveryTarget || typeof operation.recoveryTarget !== "object" || Array.isArray(operation.recoveryTarget)) throw new AgentError("RECOVERY_TARGET_INVALID", "缺少会话核验目标");
        result = await this.options.runtime.recoverFrozenSession(operation.recoveryTarget);
      } else if (operationType === "commands.reconcile") {
        // Reconcile durable journal evidence only. Never pass these IDs into
        // command execution. A late terminal turn may complete an invocation
        // whose synchronous turn/start response timed out.
        const requests = offer.commands ?? previous?.commands;
        if (!Array.isArray(requests) || requests.length > 20 || requests.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
          throw new AgentError("RECOVERY_REQUEST_INVALID", "请重新发起主机回执核验");
        }
        for (const commandId of requests) {
          await this.options.store.recoverClaudeResumePreflight(commandId);
          await this.options.store.recoverLateTerminalTurn(commandId);
        }
        const state = this.options.store.snapshot();
        const commands = requests.map(commandId => {
          const journal = state.commandJournal[commandId];
          if (!journal) return { commandId, state: "missing" };
          const inbox = state.inbox[journal.canonicalAttemptId];
          if (!inbox || inbox.commandId !== commandId || inbox.envelopeHash !== journal.envelopeHash || inbox.state !== journal.state) return { commandId, state: "conflict" };
          const response = journal.response && typeof journal.response === "object" ? journal.response as Record<string, unknown> : {};
          const safeResponse = Object.fromEntries(["nativeThreadId", "nativeTurnId", "status", "claimed", "released", "writerReleased", "hostThreadPreserved", "title", "archived", "forkedNativeThreadId"]
            .filter(key => ["string", "number", "boolean"].includes(typeof response[key]) && String(response[key]).length <= 1000).map(key => [key, response[key]]));
          if (Array.isArray(response.deletedNativeThreadIds) && response.deletedNativeThreadIds.length <= 50 && response.deletedNativeThreadIds.every(id=>typeof id==="string"&&id.length<=256)) safeResponse.deletedNativeThreadIds=response.deletedNativeThreadIds;
          const thread = typeof response.nativeThreadId === "string" ? state.managedThreads[response.nativeThreadId] : undefined;
          const terminal = thread && thread.lastTurnId === response.nativeTurnId && thread.activeTurnId !== response.nativeTurnId && ["completed", "failed", "interrupted"].includes(thread.lastTurnStatus ?? "") ? thread.lastTurnStatus : undefined;
          return { commandId, attemptId: journal.canonicalAttemptId, state: journal.state, commandType: journal.commandType,
            response: safeResponse, ...(journal.error ? { error: { code: journal.error.code.slice(0,100), message: journal.error.message.slice(0,1000) } } : {}),
            ...(terminal ? { terminalStatus: terminal } : {}) };
        });
        result = { commands, readOnly: true };
      } else if (operationType === "diagnostics.collect") {
        await this.options.runtime.refreshDiagnostics();
        const state = this.options.store.snapshot();
        result = { serviceDiagnostics: await collectServiceDiagnostics(this.options.store.dataDir), agentVersion: AGENT_VERSION, support: this.options.runtime.support,
          discovery: this.options.runtime.getDiscoveryStatus(), outboxDepth: state.outbox.length,
          pendingApprovals: Object.values(state.approvals).filter((entry) => entry.state === "pending").length,
          canRestart: this.options.store.canSafelyRestart() };
      } else if (operationType === "catalog.refresh" && operation.recoveryTarget?.modelsOnly === true) {
        const provider=operation.recoveryTarget.provider;
        if(provider!==undefined && provider!=="cursor" && provider!=="antigravity")throw new AgentError("INVALID_OPERATION_TARGET","Unknown model catalog");
        result = await this.options.runtime.refreshModels(provider);
      } else if (operationType === "catalog.refresh") {
        const deadline = Date.now() + 120_000;
        let refreshModels = true;
        do {
          result = await this.options.runtime.refreshCatalog(refreshModels);
          refreshModels = false;
          if (result.state === "ready") break;
          await progress(result);
          if (Date.now() > deadline) throw new AgentError("CATALOG_REFRESH_TIMEOUT", "catalog is still scanning; inspect the host discovery progress");
          await delay(250, this.options.signal);
        } while (!this.options.signal.aborted);
      } else if (operationType === "runtime.reconnect") {
        await this.options.store.setMaintenanceDrain(operationId);
        await this.options.runtime.reconnectRuntime();
        result = { reconnected: true, discovery: this.options.runtime.getDiscoveryStatus() };
      } else {
        if (!this.options.updater) throw new AgentError("UPDATE_SERVICE_REQUIRED", "automatic updates require an installed AgentFleet service");
        while (true) {
          if (expiresAt && Date.parse(expiresAt) <= Date.now()) throw new AgentError("OPERATION_EXPIRED", "update expired while waiting for idle");
          await progress({ phase: this.options.store.canSafelyRestart() ? "installing" : "waiting_for_idle" });
          const outcome = await this.options.updater.checkNow(this.options.signal);
          if (outcome === "staged") {
            staged = true;
            await progress({ phase: "restarting" });
            return;
          }
          if (outcome === "deferred") { result = { version: AGENT_VERSION, phase: "rollout_wait", message: "新版正在分批发布，本机尚未进入本次批次，当前版本继续运行。" }; break; }
          if (outcome === "current") { result = { version: AGENT_VERSION, phase: "current" }; break; }
          await delay(5_000, this.options.signal);
        }
      }
      operation = { ...operation, state: "succeeded", result: result!, updatedAt: new Date().toISOString() };
      await this.options.store.recordMaintenance(operation);
      this.report(operation);
    } catch (error) {
      if (!this.options.signal.aborted) {
        operation = { ...operation, state: "failed", error: publicError(error), updatedAt: new Date().toISOString() };
        await this.options.store.recordMaintenance(operation);
        this.report(operation);
      }
    } finally {
      this.active.delete(operationId);
      if (!staged && this.options.store.snapshot().maintenanceDrain?.operationId === operationId) await this.options.store.setMaintenanceDrain(undefined);
    }
  }
}
