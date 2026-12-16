import type {CursorSettings} from "./cursor-settings.js";
import { randomUUID } from "node:crypto";
import { CodexAppServer, type AppServerCallbacks, type AppServerClient, type ThreadStartResult } from "./app-server.js";
import { AgentError } from "./errors.js";
import type { ApprovalRecord, ManagedThread, ProjectRecord } from "./types.js";
import type { CodexSettings } from "./codex-settings.js";
import type { GrokSettings } from "./acp-updates.js";
import type { InputAnswers } from "./user-input.js";
import type { TurnExtras } from "./attachments.js";

type Writer = { client: AppServerClient; token: string; threadId?: string; live: boolean; sharedDaemon?: boolean; verified?: boolean };
type Factory = (callbacks: AppServerCallbacks, epoch: string, options?: {daemonThreadId?:string}) => AppServerClient;

/** One read-only catalog connection and disposable, isolated session writers.
 * The public epoch fences the facade; writer tokens additionally fence delayed
 * callbacks and overlapping native approval request IDs from child processes.
 */
export class SessionAppServer implements AppServerClient {
  readonly appServerEpoch = randomUUID();
  private readonly catalog: AppServerClient;
  private readonly writers = new Map<string, Writer>();
  private readonly allWriters = new Set<Writer>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  private readonly approvals = new Map<string, { writer: Writer; original: ApprovalRecord }>();
  private stopped = false;
  private quotaTimer: ReturnType<typeof setTimeout> | undefined;
  private quotaRead: Promise<void> | undefined;
  private quotaAttempt = 0;
  private modelTimer: ReturnType<typeof setTimeout> | undefined;
  private modelRead: Promise<void> | undefined;
  private modelAttempt = 0;

  private queueModelRetry() {
    const catalog = this.catalog.getCodexCatalog?.();
    if (this.stopped || this.modelTimer || this.modelAttempt >= 3 || !catalog || (!catalog.error && catalog.models.length)) return;
    const wait = [5_000, 30_000, 120_000][this.modelAttempt++]!;
    this.modelTimer = setTimeout(() => {
      this.modelTimer = undefined;
      void this.refreshCodexCatalog(true).catch(() => undefined);
    }, wait);
    this.modelTimer.unref();
  }

  constructor(private readonly callbacks: AppServerCallbacks, private readonly factory: Factory = (cb, epoch, options) => new CodexAppServer(cb, epoch, process.env, options)) {
    this.catalog = factory({ ...callbacks,
      onQuotaChanged: () => this.queueQuotaRefresh(),
      findManagedThread: () => undefined,
      onEvent: async () => undefined, onVolatile: () => undefined,
      onApproval: async () => { throw new AgentError("THREAD_READ_ONLY", "Catalog cannot approve execution"); },
      onApprovalResolved: async () => undefined,
      onExit: async (epoch, detail) => {
        if (this.stopped) return;
        await this.stop();
        await callbacks.onExit(epoch, detail);
      },
    }, this.appServerEpoch);
  }

  async start() { await this.catalog.start(); this.queueModelRetry(); void this.refreshQuota(); }
  async stop() {
    this.stopped = true;
    if (this.modelTimer) clearTimeout(this.modelTimer);
    this.modelTimer = undefined;
    if (this.quotaTimer) clearTimeout(this.quotaTimer);
    this.quotaTimer = undefined;
    for (const writer of this.allWriters) writer.live = false;
    await Promise.all([this.catalog.stop(), ...[...this.allWriters].map(w => w.client.stop())]);
    this.writers.clear(); this.allWriters.clear(); this.approvals.clear();
  }
  // Events schedule a bounded trailing refresh. No timer runs when usage is idle.
  private queueQuotaRefresh() {
    if (this.stopped || this.quotaTimer) return;
    this.quotaTimer = setTimeout(() => {
      this.quotaTimer = undefined;
      const pending = this.quotaRead;
      void (async () => { await pending; if (!this.stopped) await this.refreshQuota(); })();
    }, Math.max(250, this.quotaAttempt + 5_000 - Date.now()));
    this.quotaTimer.unref();
  }
  async refreshQuota() {
    if (this.stopped) return;
    if (this.quotaRead) return this.quotaRead;
    this.quotaAttempt = Date.now();
    this.quotaRead = Promise.resolve().then(() => this.catalog.refreshQuota?.()).catch(() => undefined).finally(() => { this.quotaRead = undefined; });
    return this.quotaRead;
  }
  getQuotaSnapshot() { return this.catalog.getQuotaSnapshot?.(); }
  readAccountVoice() {
    if (!this.catalog.readAccountVoice) throw new AgentError("VOICE_ACCOUNT_UNSUPPORTED", "此连接服务不支持读取账号音色");
    return this.catalog.readAccountVoice();
  }
  async refreshCodexCatalog(modelsOnly = false) {
    if (this.stopped) return;
    if (this.modelRead) return this.modelRead;
    if (this.modelTimer) clearTimeout(this.modelTimer);
    this.modelTimer = undefined;
    this.modelRead = Promise.resolve().then(() => this.catalog.refreshCodexCatalog?.(modelsOnly)).finally(() => {
      this.modelRead = undefined;
      if (this.stopped) return;
      const catalog = this.catalog.getCodexCatalog?.();
      if (catalog && !catalog.error && catalog.models.length) {
        this.modelAttempt = 0;
        this.callbacks.onModelsChanged?.(this.appServerEpoch);
      }
      this.queueModelRetry();
    });
    return this.modelRead;
  }
  getCodexCatalog() { return this.catalog.getCodexCatalog!(); }
  readPluginSkill(reference: { name: string; path: string }) { return this.catalog.readPluginSkill!(reference); }
  listThreads() { return this.catalog.listThreads(); }
  listThreadPage(cursor: string | null, options?: { useStateDbOnly: boolean }) { return this.catalog.listThreadPage!(cursor, options); }
  readConversation(id:string,cursor:string|null) {
    if(!this.catalog.readConversation)throw new AgentError('HISTORY_UNSUPPORTED','Native conversation reading is unavailable');
    return this.catalog.readConversation(id,cursor);
  }
  readTurnOutcome(id: string, turnId: string) { return this.catalog.readTurnOutcome!(id, turnId); }
  readNativeSubagents(id: string, project: ProjectRecord, cwd: string, childId?: string, cursor?: string | null) {
    // Existing writers know their live children; otherwise the passive catalog
    // reads saved records. Inspection never creates or resumes an execution writer.
    const client = this.writers.get(id)?.client ?? this.catalog;
    if (!client.readNativeSubagents) throw new AgentError("SUBAGENTS_UNSUPPORTED", "当前运行版本不支持读取原生分工");
    return client.readNativeSubagents(id, project, cwd, childId, cursor);
  }
  readThread(id: string, metadataOnly?: boolean) { return (this.writers.get(id)?.client ?? this.catalog).readThread(id, metadataOnly); }
  readHistoryPage(id: string, cursor: string | null, pageSize?: number) {
    const client = this.writers.get(id)?.client ?? this.catalog;
    if (!client.readHistoryPage) throw new AgentError("HISTORY_PAGING_UNAVAILABLE", "Native history pagination is unavailable");
    return client.readHistoryPage(id,cursor,pageSize);
  }
  manageHostCodex(value: unknown, mutationId: string) {
    return this.serial("host-management", async () => {
      if (!this.catalog.manageHostCodex) throw new AgentError("AGENT_CAPABILITY_UNAVAILABLE", "Host management is unavailable");
      return this.catalog.manageHostCodex(value, mutationId);
    });
  }
  manageCodex(thread: ManagedThread, value: unknown, mutationId: string) {
    const request = value as { operation?: string };
    return this.serial(thread.nativeThreadId, async () => {
      const needsWriter = ["mcp.catalog", "mcp.resource", "mcp.call"].includes(request.operation ?? "") || request.operation?.startsWith("goal.") || request.operation === "memory.mode" || request.operation?.startsWith("nativeQueue.") && request.operation !== "nativeQueue.read";
      let temporary: Writer | undefined;
      let client = this.catalog;
      if (request.operation === "turn.settings") client = this.writer(thread.nativeThreadId).client;
      else if (needsWriter) {
        let writer = this.writers.get(thread.nativeThreadId);
        if (!writer) {
          const project = this.callbacks.findProject(thread.projectId);
          if (!project) throw new AgentError("CODEX_TARGET_CHANGED", "Session project is unavailable");
          temporary = writer = await this.newWriter(thread.nativeThreadId);
          try {
            const resumed = await writer.client.resumeThread(thread.nativeThreadId, project, thread.sessionCwd, thread.permissionProfile, true);
            if (resumed.nativeThreadId !== thread.nativeThreadId || !resumed.policyVerified) throw new AgentError("CODEX_TARGET_CHANGED", "Restored session policy could not be verified");
            writer.verified = true;
          } catch (error) { await this.release(writer).catch(() => undefined); throw error; }
        }
        client = writer.client;
      }
      try {
        if (!client.manageCodex) throw new AgentError("AGENT_CAPABILITY_UNAVAILABLE", "Codex operation is unavailable");
        const result = await client.manageCodex(thread, value, mutationId);
        // A confirmed native mutation remains confirmed even if writer cleanup fails.
        if (temporary) await this.release(temporary).catch(() => { process.stderr.write("warning: Codex operation confirmed; session writer release remains pending\n"); });
        return result;
      } catch (error) { if (temporary) await this.release(temporary).catch(() => undefined); throw error; }
    });
  }
  inspectEnvironment(cwd: string, id?: string) { return (id ? this.writers.get(id)?.client ?? this.catalog : this.catalog).inspectEnvironment!(cwd, id); }

  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.lanes.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.lanes.set(id, next);
    void next.finally(() => { if (this.lanes.get(id) === next) this.lanes.delete(id); }).catch(() => undefined);
    return next;
  }

  private async newWriter(threadId?: string, sharedDaemon=false): Promise<Writer> {
    if (this.stopped) throw new AgentError("APP_SERVER_UNAVAILABLE", "Session service is stopping");
    // Bound private processes, including pending startups and failed handoffs.
    if (this.allWriters.size >= 16) throw new AgentError("PROJECT_BUSY", "Too many active session writers; finish or release an existing session first");
    const writer = { token: randomUUID(), live: true, sharedDaemon, ...(threadId ? { threadId } : {}) } as Writer;
    const current = () => writer.live && !this.stopped;
    const scope = (id: string | number) => `${writer.token}:${JSON.stringify(id)}`;
    writer.client = this.factory({
      findManagedThread: id => {
        const thread = current() && id === writer.threadId ? this.callbacks.findManagedThread(id) : undefined;
        return thread && writer.verified ? { ...thread, appServerEpoch: this.appServerEpoch, policyVerified: true } : thread;
      },
      findProject: id => this.callbacks.findProject(id),
      onEvent: async (event, epoch) => { if (current() && event.nativeThreadId === writer.threadId) await this.callbacks.onEvent(event, epoch); },
      onVolatile: (event, epoch) => { if (current() && event.nativeThreadId === writer.threadId) this.callbacks.onVolatile(event, epoch); },
      onQuotaChanged: () => { if (current()) this.queueQuotaRefresh(); },
      onCatalogChanged: epoch => { if (current()) this.callbacks.onCatalogChanged?.(epoch); },
      onApproval: async approval => {
        if (!current() || approval.nativeThreadId !== writer.threadId) throw new AgentError("APPROVAL_PRECONDITION_FAILED", "Stale writer approval");
        this.approvals.set(approval.approvalId, { writer, original: approval });
        await this.callbacks.onApproval({ ...approval, nativeRequestId: scope(approval.nativeRequestId) });
      },
      onApprovalResolved: async (id, epoch, resolution) => { if (current()) await this.callbacks.onApprovalResolved(scope(id), epoch, resolution); },
      onWriterReleased: () => this.forget(writer),
      onExit: async (epoch, detail) => {
        if (!current()) return;
        this.forget(writer);
        if (writer.threadId) await this.callbacks.onThreadExit?.(writer.threadId, epoch, detail);
      },
    }, this.appServerEpoch, sharedDaemon && threadId ? {daemonThreadId:threadId} : undefined);
    this.allWriters.add(writer);
    if (threadId) this.writers.set(threadId, writer);
    try { await writer.client.start(); return writer; }
    catch (error) { this.forget(writer); await writer.client.stop(); throw error; }
  }

  private forget(writer: Writer) {
    writer.live = false;
    if (writer.threadId && this.writers.get(writer.threadId) === writer) this.writers.delete(writer.threadId);
    this.allWriters.delete(writer);
    for (const [id, entry] of this.approvals) if (entry.writer === writer) this.approvals.delete(id);
  }
  private writer(id: string) {
    const writer = this.writers.get(id);
    if (!writer?.live) throw new AgentError("THREAD_READ_ONLY", "会话执行连接已释放，请重新发送以恢复连接");
    return writer;
  }
  private async release(writer: Writer) {
    if (!writer.client.releaseWriter) throw new AgentError("THREAD_RELEASE_PENDING", "Runtime cannot confirm writer release");
    await writer.client.releaseWriter();
    this.forget(writer);
  }

  async releaseIdleWriters(): Promise<void> {
    // Native release verifies all loaded work is idle and waits for actual exit.
    // Never use stop(), which can terminate a live task.
    for (const writer of [...this.allWriters]) {
      await this.serial(writer.threadId ?? writer.token, () => this.release(writer));
    }
  }

  async createThread(project: ProjectRecord, profile?: import("./permissions.js").PermissionProfile, name?: string): Promise<ThreadStartResult> {
    const writer = await this.newWriter();
    try {
      const result = await writer.client.createThread(project, profile, name);
      writer.threadId = result.nativeThreadId;
      this.writers.set(result.nativeThreadId, writer);
      return result;
    } catch (error) { await this.release(writer).catch(() => undefined); throw error; }
  }
  needsThreadResume(id: string): boolean {
    const writer = this.writers.get(id);
    return !writer || writer.client.needsThreadResume?.(id) === true;
  }

  resumeThread(id: string, project: ProjectRecord, cwd?: string, profile?: import("./permissions.js").PermissionProfile) {
    return this.serial(id, async () => {
      const previous = this.writers.get(id);
      // EOF has already been sent. Wait for confirmed exit before acquiring a new writer.
      if (previous?.client.needsThreadResume?.(id)) await this.release(previous);
      let writer = this.writers.get(id) ?? await this.newWriter(id);
      const resume = async () => {
        const result = await writer.client.resumeThread(id, project, cwd, profile);
        // A rejected shared policy must not keep a native session subscribed.
        // Retain active/unknown work if release cannot prove the target idle.
        if (writer.sharedDaemon && result.policyVerified !== true) await this.release(writer);
        return result;
      };
      try {
        try { return await resume(); }
        catch (error) {
          // Only an explicit pre-prompt writer refusal permits another transport.
          // A timeout may have taken effect and must never trigger a retry.
          if (!(error instanceof AgentError) || error.code !== "THREAD_WRITER_BUSY") throw error;
          await this.release(writer);
          writer = await this.newWriter(id, true);
          return await resume();
        }
      }
      catch (error) { await this.release(writer).catch(() => undefined); throw error; }
    });
  }
  startVoice(thread: ManagedThread, sdp: string, voice?: string, preferences?:string) {
    return this.serial(thread.nativeThreadId, async () => {
      if (this.writers.has(thread.nativeThreadId)) throw new AgentError("VOICE_BUSY", "Session writer is still occupied");
      const project=this.callbacks.findProject(thread.projectId);
      if(!project) throw new AgentError("VOICE_TARGET_CHANGED", "Project unavailable");
      const writer=await this.newWriter(thread.nativeThreadId);
      try {
        const restored=await writer.client.resumeThread(thread.nativeThreadId,project,thread.sessionCwd,thread.permissionProfile,true,true);
        if(restored.nativeThreadId!==thread.nativeThreadId || !restored.policyVerified) throw new AgentError("VOICE_POLICY_UNVERIFIED", "Native session permissions could not be verified");
        writer.verified=true;
        if(!writer.client.startVoice) throw new AgentError("VOICE_UNAVAILABLE", "Native realtime voice unavailable");
        const pid=writer.client.getProcessId?.();
        if(!pid) throw new AgentError("VOICE_PROCESS_UNVERIFIED", "Cannot verify native voice writer identity");
        await this.callbacks.onVoiceWriter?.(thread.nativeThreadId,pid,restored.observedSettings);
        await writer.client.startVoice(thread,sdp,voice,preferences);
      } catch(error) {
        // A timeout may still have started native voice. Confirm its closure first.
        if(writer.client.stopVoice) {
          await writer.client.stopVoice(thread.nativeThreadId);
          if(!this.callbacks.findManagedThread(thread.nativeThreadId)?.activeTurnId) await this.release(writer);
        }
        throw error;
      }
    });
  }
  updateVoicePreferences(id:string,preferences:string,requestId:string) {
    return this.serial(id,async()=>{
      const writer=this.writers.get(id);if(!writer)throw new AgentError("VOICE_FENCED","Voice writer ended");
      if(!writer.client.updateVoicePreferences)throw new AgentError('VOICE_UNAVAILABLE','Preference updates unsupported');
      await writer.client.updateVoicePreferences(id,preferences,requestId);
    });
  }
  stopVoice(id: string) {
    return this.serial(id, async () => {
      const writer=this.writers.get(id);
      if(!writer) return;
      if(!writer.client.stopVoice) throw new AgentError("VOICE_UNAVAILABLE", "Native realtime voice unavailable");
      await writer.client.stopVoice(id);
      if(!this.callbacks.findManagedThread(id)?.activeTurnId) await this.release(writer);
    });
  }
  unsubscribeThread(id: string) {
    return this.serial(id, async () => {
      const writer = this.writers.get(id);
      if (writer) await this.release(writer);
      // No writer in this facade means it never acquired, or confirmed exit.
      // It makes no assertion about another CLI/desktop process's ownership.
    });
  }
  startTurn(thread: ManagedThread, project: ProjectRecord, prompt: string, messageId?: string, settings?: CodexSettings | GrokSettings | CursorSettings, images?: string[], extras?: TurnExtras) {
    return this.serial(thread.nativeThreadId, async () => {
      const current = this.callbacks.findManagedThread(thread.nativeThreadId);
      if (current?.activeTurnId) throw new AgentError("THREAD_BUSY", "A native task started before the message could be sent; append to it or retry");
      const writer = this.writer(thread.nativeThreadId);
      return writer.client.startTurn(thread, project, prompt, messageId, settings, images, extras);
    });
  }
  startNativeTurn(thread: ManagedThread, action: "compact" | "review", target?: Record<string, unknown>) {
    return this.serial(thread.nativeThreadId, () => this.writer(thread.nativeThreadId).client.startNativeTurn!(thread, action, target));
  }
  steerTurn(thread: ManagedThread, turnId: string, prompt: string, messageId?: string, images?: string[], extras?: TurnExtras) { return this.writer(thread.nativeThreadId).client.steerTurn(thread, turnId, prompt, messageId, images, extras); }
  interruptTurn(id: string, turnId: string) { return this.writer(id).client.interruptTurn(id, turnId); }
  async stopBackgroundTerminals(thread: ManagedThread, project: ProjectRecord) {
    await this.writer(thread.nativeThreadId).client.stopBackgroundTerminals!(thread, project);
  }
  previewDeletion(thread:ManagedThread,project:ProjectRecord) {
    if(!this.catalog.previewDeletion)throw new AgentError("DELETE_UNAVAILABLE","Runtime does not support deletion preview");
    return this.catalog.previewDeletion(thread,project);
  }
  deleteThread(thread:ManagedThread,project:ProjectRecord,preview:import("./native-deletion.js").DeletionPreview) {
    return this.serial(thread.nativeThreadId,async()=>{
      const writer=this.writers.get(thread.nativeThreadId)??await this.newWriter(thread.nativeThreadId);
      try {
        if(!writer.client.deleteThread)throw new AgentError("DELETE_UNAVAILABLE","Runtime does not support deletion");
        await writer.client.deleteThread(thread,project,preview);
      } catch (error) {
        await this.release(writer).catch(() => undefined);
        throw error;
      }
      // Once native deletion is confirmed, cleanup failure must not erase its receipt.
      try { await this.release(writer); }
      catch {
        try { await writer.client.stop(); this.forget(writer); } catch { /* Keep tracking an unconfirmed process. */ }
        process.stderr.write("warning: native deletion confirmed; writer release needed fallback cleanup\n");
      }
    });
  }
  threadAction(thread: ManagedThread, project: ProjectRecord, action: "rename" | "archive" | "unarchive" | "fork", name?: string, expectedTitle?: string, range?: { beforeTurnId?: string; lastTurnId?: string }, targetProject?: ProjectRecord) {
    return this.serial(thread.nativeThreadId, async () => {
      const writer = this.writers.get(thread.nativeThreadId) ?? await this.newWriter(thread.nativeThreadId);
      let result: Record<string, unknown>;
      try { result = await writer.client.threadAction!(thread, project, action, name, expectedTitle, range, targetProject); }
      catch (error) { await this.release(writer).catch(() => undefined); throw error; }
      try { await this.release(writer); return { ...result, writerReleased: true }; }
      catch { return { ...result, writerReleased: false }; }
    });
  }
  private approval(approval: ApprovalRecord) {
    const entry = this.approvals.get(approval.approvalId);
    if (!entry?.writer.live || entry.original.actionHash !== approval.actionHash) throw new AgentError("APPROVAL_PRECONDITION_FAILED", "Approval belongs to a released writer");
    return entry;
  }
  async respondApproval(approval: ApprovalRecord, decision: "accept" | "decline" | "cancel") {
    const entry = this.approval(approval);
    await entry.writer.client.respondApproval(entry.original, decision);
    this.approvals.delete(approval.approvalId);
  }
  async respondInput(approval: ApprovalRecord, answers: InputAnswers) {
    const entry = this.approval(approval);
    await entry.writer.client.respondInput!(entry.original, answers);
    this.approvals.delete(approval.approvalId);
  }
}
