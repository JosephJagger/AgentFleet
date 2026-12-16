import { voiceErrorCode } from "./voice-errors.js";
import { sshAccess } from "./ssh-access.js";
import { HEARTBEAT_INTERVAL_MS, MAX_WS_FRAME_BYTES } from "./constants.js";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { AgentError, errorMessage } from "./errors.js";
import type { MachineIdentity } from "./identity.js";
import type { AgentRuntime } from "./runtime.js";
import type { StateStore } from "./store.js";
import { selectDurableStreams, type ReconciliationStreamWatermark } from "./stream-selection.js";
import type { PairingCredential } from "./types.js";
import { obtainConnectionTicket } from "./ticket.js";
import { delay, isRecord } from "./util.js";
import { renewCredential, shouldRenewCredential } from "./credentials.js";
import { streamGeneratedImage } from "./generated-image-stream.js";
import { streamProjectFile } from "./project-files.js";

// The WHATWG client (Node's global WebSocket) accepts only 1000 or
// application codes 3000–4999. Server-only 1008/1009/1011 throw synchronously.
function closeRelaySocket(socket: WebSocket, code: number, reason: string): void {
  if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) return;
  try { socket.close(code, reason); }
  catch {
    // Never turn transport error handling into an unhandled rejection/crash.
    try { socket.close(); } catch { /* transport already unusable */ }
  }
}

function openSocket(url: string, signal: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket(url);
    const deadline = setTimeout(() => {
      cleanup();
      closeRelaySocket(socket, 4011, "relay handshake timed out");
      reject(new AgentError("WEBSOCKET_TIMEOUT", "relay handshake timed out"));
    }, 20_000);
    const abort = () => {
      cleanup();
      closeRelaySocket(socket, 1000, "agent stopping");
      reject(signal.reason);
    };
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onError = () => {
      cleanup();
      reject(new AgentError("WEBSOCKET_FAILED", "failed to establish outbound relay connection"));
    };
    const cleanup = () => {
      clearTimeout(deadline);
      socket.removeEventListener("close", onError);
      signal.removeEventListener("abort", abort);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
    };
    signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("close", onError, { once: true });
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });
  });
}

function waitForClose(socket: WebSocket, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      if (signal.reason instanceof AgentError && signal.reason.code === "RELAY_STALLED") {
        closeRelaySocket(socket, 4011, "relay synchronization stalled");
      } else {
        closeRelaySocket(socket, 1000, "agent stopping");
      }
      finish();
    };
    if (socket.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("close", finish, { once: true });
  });
}

export interface RelayLogger {
  info(message: string): void;
  warn(message: string): void;
}

interface PendingReconciliation {
  reconciliationId: string | undefined;
  reconciliationStreams: ReconciliationStreamWatermark[];
  completeSent: boolean;
}

const REGISTRY_HELLO_COALESCE_MS = 500;

export function captureReconciliationStreams(store: StateStore): ReconciliationStreamWatermark[] {
  const state = store.snapshot();
  if (!state.activeProducerEpoch) {
    throw new AgentError("CURRENT_PRODUCER_STREAM_MISSING", "the active producer epoch is not initialized");
  }
  return selectDurableStreams(state, state.activeProducerEpoch).reconciliationStreams;
}

export class RelayConnection {
  isReady(): boolean { return this.socket?.readyState === WebSocket.OPEN && this.reconciliationReady; }
  private attachedRuntime?: AgentRuntime;
  private get runtime(): AgentRuntime {
    if (!this.attachedRuntime) throw new AgentError("RUNTIME_INITIALIZING", "runtime is still initializing");
    return this.attachedRuntime;
  }
  private readonly store: StateStore;
  private readonly identity: MachineIdentity;
  private readonly pairing: PairingCredential;
  private readonly requestedUrl: string;
  private readonly logger: RelayLogger;
  private socket: WebSocket | undefined;
  private generation: number | undefined;
  private flushing = false;
  private flushAgain = false;
  private helloAcknowledged = false;
  private reconciliationReady = false;
  private initialSyncComplete = false;
  private helloCycleActive = false;
  private helloAgain = false;
  private helloFollowupTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingReconciliation: PendingReconciliation | undefined;
  private inboundTail: Promise<void> = Promise.resolve();
  private readonly pendingCommands: Array<{ directory: string | undefined; run: () => Promise<void> }> = [];
  private readonly runningDirectories = new Set<string | undefined>();
  private pendingEventAcks = new Set<string>();
  private acknowledgementTask: Promise<void> | undefined;
  private sentEvents = new Set<string>();
  private projectMappings = new Map<string, string>();
  private readonly onMaintenance: ((offer: Record<string, unknown>) => Promise<void>) | undefined;
  private readonly onUpdateHint: ((revision: string) => void) | undefined;
  private readonly onReady: (() => void) | undefined;
  private renewing = false;
  private readonly fileTransfers = new Map<string, AbortController>();
  private readonly fileChunkAcks = new Map<string, {sequence:number; resolve:()=>void}>();

  constructor(options: {
    runtime?: AgentRuntime;
    store: StateStore;
    identity: MachineIdentity;
    pairing: PairingCredential;
    requestedUrl: string;
    logger: RelayLogger;
    onMaintenance?: (offer: Record<string, unknown>) => Promise<void>;
    onReady?: () => void;
    onUpdateHint?: (revision: string) => void;
  }) {
    this.store = options.store;
    this.identity = options.identity;
    this.pairing = options.pairing;
    this.requestedUrl = options.requestedUrl;
    this.logger = options.logger;
    this.onMaintenance = options.onMaintenance;
    this.onReady = options.onReady;
    this.onUpdateHint = options.onUpdateHint;
    if (options.runtime) this.attachRuntime(options.runtime);
  }

  // Authentication can run during environment checks. Only the initialized
  // runtime may publish a catalog and participate in command reconciliation.
  attachRuntime(runtime: AgentRuntime): void {
    if (this.attachedRuntime) throw new Error("runtime already attached");
    this.attachedRuntime = runtime;
    runtime.setCallbacks({
      onOutboxChanged: () => void this.flushOutbox(),
      onVolatile: (event) => this.sendVolatile(event),
      onCommandAck: (ack) => this.send(ack),
      onRegistryChanged: () => this.requestRegistryHello(),
    });
    if (this.socket?.readyState === WebSocket.OPEN) this.startReconciliation();
  }

  private startReconciliation(): void {
    this.runtime.setTransportGeneration(this.generation);
    sshAccess.relay.attach(frame => this.send(frame));
    this.beginHelloCycle();
  }

  async run(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        await this.connectOnce(signal);
        attempt = 0;
      } catch (error) {
        if (signal.aborted) break;
        this.logger.warn(`relay disconnected: ${errorMessage(error)}`);
        attempt += 1;
      } finally {
        for (const transfer of this.fileTransfers.values()) transfer.abort();
        this.fileTransfers.clear();
        if (this.helloFollowupTimer) clearTimeout(this.helloFollowupTimer);
        this.helloFollowupTimer = undefined;
        this.socket = undefined;
        this.generation = undefined;
        this.helloAcknowledged = false;
        this.reconciliationReady = false;
        this.helloCycleActive = false;
        this.helloAgain = false;
        this.pendingReconciliation = undefined;
        this.pendingCommands.length = 0;
        this.projectMappings.clear();
        this.attachedRuntime?.setTransportGeneration(undefined);
      }
      if (!signal.aborted) {
        const ceiling = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
        const backoff = Math.round(ceiling * (0.5 + Math.random() * 0.5));
        await delay(backoff, signal).catch(() => undefined);
      }
    }
  }

  private async connectOnce(signal: AbortSignal): Promise<void> {
    await this.refreshCredential(signal);
    const transportGeneration = await this.store.reserveTransportGeneration();
    const ticket = await obtainConnectionTicket({
      pairing: this.store.pairingCredential() ?? this.pairing,
      identity: this.identity,
      requestedUrl: this.requestedUrl,
      transportGeneration,
      signal,
    });
    const socket = await openSocket(ticket.wsUrl, signal);
    this.socket = socket;
    this.initialSyncComplete = false;
    this.sentEvents.clear();
    this.generation = ticket.transportGeneration;
    this.inboundTail = Promise.resolve();
    if (signal.aborted) { closeRelaySocket(socket, 1000, "agent stopping"); return; }
    let lastResponse = performance.now();
    socket.addEventListener("message", (event) => {
      lastResponse = performance.now();
      this.enqueueInbound(event, socket);
    });
    socket.addEventListener("error", () => closeRelaySocket(socket, 4011, "relay transport error"));
    socket.addEventListener("close", event => {
      if(this.socket===socket){this.attachedRuntime?.setTransportGeneration(undefined);sshAccess.relay.transportLost();}
      this.logger.info(`relay closed (generation ${ticket.transportGeneration}, code ${event.code}, clean ${event.wasClean})`);
    });
    if (this.attachedRuntime) this.startReconciliation();
    const stalled = new AbortController();
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      // During cold start there are no normal heartbeats yet. A lost TCP
      // path must not leave us waiting indefinitely for the first hello ack.
      if (!this.reconciliationReady) {
        if (this.initialSyncComplete) return;
        if (performance.now() - lastResponse >= 3 * HEARTBEAT_INTERVAL_MS) {
          this.logger.warn("relay synchronization stalled, reconnecting");
          stalled.abort(new AgentError("RELAY_STALLED", "relay synchronization stalled"));
        } else {
          this.send({ type: "ping" });
        }
        return;
      }
      this.send(this.runtime.heartbeatPayload());
      void this.refreshCredential(signal);
    }, HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();
    this.logger.info(`machine ${this.pairing.machineId} connected (generation ${ticket.transportGeneration})`);
    try {
      await waitForClose(socket, AbortSignal.any([signal, stalled.signal]));
    } finally {
      clearInterval(heartbeat);
      await this.attachedRuntime?.closeAllVoice();
    }
  }

  // Share a lane across providers for the same physical directory. Unknown
  // targets and host-wide operations are barriers in both directions.
  private drainCommands(): void {
    while (this.runningDirectories.size < 2 && !this.runningDirectories.has(undefined)) {
      const index = this.pendingCommands.findIndex(entry =>
        entry.directory === undefined || !this.runningDirectories.has(entry.directory));
      if (index < 0) return;
      const entry = this.pendingCommands[index]!;
      if (entry.directory === undefined && (index !== 0 || this.runningDirectories.size)) return;
      this.pendingCommands.splice(index, 1);
      this.runningDirectories.add(entry.directory);
      void entry.run().finally(() => {
        this.runningDirectories.delete(entry.directory);
        this.drainCommands();
      });
    }
  }

  private enqueueInbound(event: MessageEvent, sourceSocket: WebSocket): void {
    this.inboundTail = this.inboundTail
      .catch(() => undefined)
      .then(async () => {
        if (this.socket !== sourceSocket) return;
        await this.handleMessage(event);
      })
      .catch((error) => {
        this.logger.warn(`relay frame handling failed: ${errorMessage(error)}`);
        if (this.socket === sourceSocket) closeRelaySocket(sourceSocket, 4011, "relay frame handling failed");
      });
  }

  private requestRegistryHello(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.reconciliationReady = false;
    if (this.helloCycleActive || this.helloFollowupTimer) {
      this.helloAgain = true;
      return;
    }
    this.beginHelloCycle();
  }

  private scheduleFollowupHello(): void {
    if (this.helloFollowupTimer) return;
    this.helloFollowupTimer = setTimeout(() => {
      this.helloFollowupTimer = undefined;
      if (!this.helloAgain || this.helloCycleActive || this.socket?.readyState !== WebSocket.OPEN) return;
      this.helloAgain = false;
      this.beginHelloCycle();
    }, REGISTRY_HELLO_COALESCE_MS);
    this.helloFollowupTimer.unref();
  }

  private beginHelloCycle(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    let reconciliationStreams: ReconciliationStreamWatermark[];
    try {
      reconciliationStreams = captureReconciliationStreams(this.store);
    } catch (error) {
      this.logger.warn(`cannot start reconciliation: ${errorMessage(error)}`);
      closeRelaySocket(this.socket, 4011, "reconciliation stream set is unsafe");
      return;
    }
    this.helloCycleActive = true;
    this.helloAcknowledged = false;
    this.reconciliationReady = false;
    this.pendingReconciliation = {
      reconciliationId: undefined,
      reconciliationStreams,
      completeSent: false,
    };
    this.projectMappings.clear();
    this.send({ ...this.runtime.helloPayload(), reconciliationStreams });
  }

  private async maybeCompleteReconciliation(): Promise<void> {
    const pending = this.pendingReconciliation;
    if (!this.helloAcknowledged || !pending?.reconciliationId || pending.completeSent) return;
    if (!this.store.streamsAcknowledged(pending.reconciliationStreams)) return;
    if (this.send({
      type: "reconciliation.complete",
      reconciliationId: pending.reconciliationId,
      reconciliationStreams: pending.reconciliationStreams,
    })) {
      pending.completeSent = true;
    }
  }

  private async handleMessage(event: MessageEvent): Promise<void> {
    if (typeof event.data !== "string") {
      this.protocolError("binary frames are not accepted");
      return;
    }
    if (Buffer.byteLength(event.data, "utf8") > MAX_WS_FRAME_BYTES) {
      if (this.socket) closeRelaySocket(this.socket, 4009, "frame too large");
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(event.data) as unknown;
    } catch {
      this.protocolError("invalid JSON frame");
      return;
    }
    if (!isRecord(value) || typeof value.type !== "string") {
      this.protocolError("frame must have a type");
      return;
    }
    if (!this.attachedRuntime && !["welcome", "ping", "pong", "error"].includes(value.type)) return;
    switch (value.type) {
      case "subagents.read": {
        const source = this.socket;
        if (!this.reconciliationReady) {
          this.send({ type: "subagents.result", requestId: value.requestId, error: { code: "SUBAGENTS_HOST_OFFLINE", message: "Host is synchronizing" } });
          return;
        }
        void this.runtime.readNativeSubagents(value).then(result => {
          if (this.socket === source) this.send({ type: "subagents.result", requestId: value.requestId, result });
        }).catch(error => {
          if (this.socket === source) this.send({ type: "subagents.result", requestId: value.requestId, error: { code: error instanceof AgentError ? error.code : "SUBAGENTS_READ_FAILED", message: "Native subagent read failed" } });
        });
        return;
      }
      case "voice.account.read": {
        const source = this.socket;
        if (typeof value.requestId !== "string" || value.requestId.length > 256) return;
        const reply = (body: Record<string, unknown>) => {
          if (this.socket === source) this.send({ type: "voice.account.result", requestId: value.requestId, ...body });
        };
        if (!this.reconciliationReady) {
          reply({ error: { code: "VOICE_ACCOUNT_HOST_OFFLINE", message: "主机离线或正在同步" } });
          return;
        }
        void this.runtime.readAccountVoice().then(result => reply({ result })).catch(() => {
          reply({ error: { code: "VOICE_ACCOUNT_UNAVAILABLE", message: "无法读取账号音色，请检查宿主机的 ChatGPT 登录状态后重试" } });
        });
        return;
      }
      case "worktree.read": {
        const source = this.socket;
        if (typeof value.requestId !== "string" || value.requestId.length > 256) { this.protocolError("worktree request is malformed"); return; }
        const reply = (body: Record<string, unknown>) => { if (this.socket === source) this.send({ type: "worktree.result", requestId: value.requestId, ...body }); };
        void this.runtime.readWorktrees(value).then(result => reply({ result }))
          .catch(error => reply({ error: { code: error instanceof AgentError && error.code.startsWith("WORKTREE_") ? error.code : "WORKTREE_FAILED", message: error instanceof AgentError ? error.message : "读取工作树失败" } }));
        return;
      }
      case "ssh.request": {
        const source = this.socket;
        const reply = (body: Record<string, unknown>) => { if (this.socket === source) this.send({ type: "ssh.result", requestId: value.requestId, ...body }); };
        if (typeof value.requestId !== "string" || value.requestId.length > 256) { this.protocolError("ssh request is malformed"); return; }
        void sshAccess.handle(value).then(result => reply({ result }))
          .catch(error => reply({ error: { code: error instanceof AgentError && error.code.startsWith("SSH_") ? error.code : "SSH_HOST_FAILED", message: error instanceof AgentError ? error.message : "主机执行 SSH 操作失败" } }));
        return;
      }
      case "relay.open": case "relay.opened": case "relay.error": case "relay.data": case "relay.ack": case "relay.resume": case "relay.close": {
        // Byte streams for SSH through the panel. The manager validates everything it is given and never executes anything.
        sshAccess.relay.handleFrame(value);
        return;
      }
      case "session.history.read": {
        if(!this.reconciliationReady)return;
        const source=this.socket;
        void this.runtime.readSessionConversation(value).then(result=>{if(this.socket===source)this.send({type:'session.history.result',requestId:value.requestId,result});}).catch(error=>{if(this.socket===source)this.send({type:'session.history.result',requestId:value.requestId,error:{code:error instanceof AgentError?error.code:'HISTORY_READ_FAILED',message:'Native history read failed'}});});
        return;
      }

      case "voice.control": {
        if(!this.reconciliationReady) return;
        const source=this.socket;
        void (value.kind==="panel"?this.runtime.handlePanelVoice(value):this.runtime.handleVoice(value)).catch(error=>{
          if(value.action==="preferences")return; // Failed settings updates must never end audio.
          if(value.kind==='panel'&&value.action==='report'){
            if(this.socket===source)this.send({type:'voice.event',voiceId:value.voiceId,event:'report_unavailable',requestId:value.reportId,producerEpoch:this.runtime.producerEpoch,appServerEpoch:this.runtime.getAppServerEpoch()});
            return; // Report acceptance may be unknown; never end or retry the audio call.
          }
          if(this.socket===source) this.send({type:"voice.event",voiceId:value.voiceId,event:"error",message:error instanceof AgentError && ["VOICE_FENCED","VOICE_TARGET_CHANGED","VOICE_UNAVAILABLE","VOICE_BUSY","VOICE_POLICY_UNVERIFIED","VOICE_PROCESS_UNVERIFIED","POLICY_NOT_PROVEN"].includes(error.code) ? (error.code === "POLICY_NOT_PROVEN" ? "VOICE_POLICY_NOT_PROVEN" : error.code) : voiceErrorCode(errorMessage(error)),producerEpoch:this.runtime.producerEpoch,appServerEpoch:this.runtime.getAppServerEpoch()});
        });
        return;
      }

      case "welcome":
        if (typeof value.transportGeneration === "number" && value.transportGeneration !== this.generation) {
          if (this.socket) closeRelaySocket(this.socket, 4008, "transport generation mismatch");
        }
        return;
      case "hello.ack": {
        if (!this.helloCycleActive || !this.pendingReconciliation) {
          this.protocolError("unexpected hello acknowledgement");
          return;
        }
        if (typeof value.reconciliationId !== "string" || value.reconciliationId.length === 0 || value.reconciliationId.length > 256) {
          this.protocolError("hello acknowledgement is missing reconciliationId");
          return;
        }
        if (
          this.pendingReconciliation.reconciliationId !== undefined &&
          this.pendingReconciliation.reconciliationId !== value.reconciliationId
        ) {
          this.protocolError("hello acknowledgement changed reconciliationId");
          return;
        }
        const pending = this.pendingReconciliation;
        pending.reconciliationId = value.reconciliationId;
        this.projectMappings.clear();
        if (isRecord(value.projects)) {
          for (const [externalId, serverId] of Object.entries(value.projects)) {
            if (typeof serverId === "string") this.projectMappings.set(externalId, serverId);
          }
        }
        const policies = new Map<string, { syncContent: boolean; retentionDays: number }>();
        const epochs = new Map<string, number>();
        if (isRecord(value.projectContentPolicies)) {
          for (const [externalId, policyValue] of Object.entries(value.projectContentPolicies)) {
            if (!isRecord(policyValue) || typeof policyValue.syncContent !== "boolean" || !Number.isSafeInteger(policyValue.retentionDays)) continue;
            policies.set(externalId, { syncContent: policyValue.syncContent, retentionDays: Number(policyValue.retentionDays) });
          }
        }
        if (isRecord(value.sessionContentEpochs)) {
          for (const [logicalSessionId, contentEpoch] of Object.entries(value.sessionContentEpochs)) {
            if (Number.isSafeInteger(contentEpoch) && Number(contentEpoch) >= 1) {
              epochs.set(logicalSessionId, Number(contentEpoch));
            }
          }
        }
        if (policies.size || epochs.size) await this.runtime.applyContentBindings(policies, epochs);
        if (this.pendingReconciliation !== pending) return;
        this.helloAcknowledged = true;
        await this.flushOutbox();
        await this.maybeCompleteReconciliation();
        return;
      }
      case "content.epoch":
        if (typeof value.logicalSessionId !== "string" || !Number.isSafeInteger(value.contentEpoch)) {
          this.protocolError("content epoch frame is malformed");
          return;
        }
        await this.runtime.advanceContentEpoch(value.logicalSessionId, Number(value.contentEpoch));
        return;
      case "project.policy":
        if (typeof value.projectExternalId !== "string" || typeof value.syncContent !== "boolean" || !Number.isSafeInteger(value.retentionDays)) {
          this.protocolError("project policy frame is malformed");
          return;
        }
        await this.runtime.setProjectContentPolicy(value.projectExternalId, value.syncContent, Number(value.retentionDays));
        return;
      case "heartbeat.ack":
        if (this.reconciliationReady && typeof value.updateRevision === "string" && /^[a-f0-9]{64}$/.test(value.updateRevision)) this.onUpdateHint?.(value.updateRevision);
        return;
      case "maintenance.ack":
      case "command.ack.confirmed":
      case "pong":
        return;
      case "reconciliation.ack": {
        const pending = this.pendingReconciliation;
        if (
          !pending?.completeSent ||
          typeof value.reconciliationId !== "string" ||
          value.reconciliationId !== pending.reconciliationId
        ) {
          this.protocolError("reconciliation acknowledgement is missing, premature, or stale");
          return;
        }
        this.helloCycleActive = false;
        this.pendingReconciliation = undefined;
        if (this.helloAgain) {
          // Registry writes often arrive in a short burst while a hello is in
          // flight. Keep command admission frozen and collapse that burst into
          // one authoritative follow-up snapshot.
          this.scheduleFollowupHello();
        } else {
          this.reconciliationReady = true;
          this.initialSyncComplete = true;
          sshAccess.relay.transportReady();
          for(const event of this.pendingVoiceEvents.values()) if(event.producerEpoch===this.runtime.producerEpoch && event.appServerEpoch===this.runtime.getAppServerEpoch()) this.send(event);
          this.pendingVoiceEvents.clear();
          this.onReady?.();
        }
        return;
      }
      case "ping":
        this.send({ type: "ping" });
        return;
      case "event.ack": {
        if (typeof value.eventId !== "string") {
          this.protocolError("outbox ack is malformed");
          return;
        }
        this.pendingEventAcks.add(value.eventId);
        this.scheduleAcknowledgements();
        return;
      }
      case "event.nack":
        this.logger.warn(`event rejected by control plane: ${typeof value.message === "string" ? value.message : "unspecified"}`);
        return;
      case "command.offer": {
        const generation = this.generation;
        if (generation === undefined) return;
        if (typeof value.dispatchAttemptId !== "string" || !isRecord(value.command)) {
          this.protocolError("command offer is malformed");
          return;
        }
        if (
          !Number.isSafeInteger(value.transportGeneration) ||
          typeof value.producerEpoch !== "string" ||
          typeof value.appServerEpoch !== "string"
        ) {
          this.invalidateOffer(value.dispatchAttemptId, "DISPATCH_BINDING_MISSING", "command offer is missing its immutable dispatch binding");
          return;
        }
        const appServerEpoch = this.runtime.getAppServerEpoch();
        if (
          value.transportGeneration !== generation ||
          value.producerEpoch !== this.runtime.producerEpoch ||
          appServerEpoch === undefined ||
          value.appServerEpoch !== appServerEpoch
        ) {
          this.invalidateOffer(value.dispatchAttemptId, "DISPATCH_TARGET_FENCED", "command offer targets a stale transport, producer, or App Server epoch");
          return;
        }
        if (!this.reconciliationReady) {
          this.invalidateOffer(value.dispatchAttemptId, "RECONCILIATION_INCOMPLETE", "command delivery is frozen until reconciliation is acknowledged");
          return;
        }
        let command: Record<string, unknown>;
        try {
          command = this.bindCommand(value.command, value.dispatchAttemptId, {
            transportGeneration: value.transportGeneration as number,
            appServerEpoch: value.appServerEpoch,
          });
        } catch (error) {
          this.send({
            type: "command.ack",
            dispatchAttemptId: value.dispatchAttemptId,
            state: "invalidated",
            detail: { code: "PROJECT_BINDING_MISSING", message: errorMessage(error) },
          });
          return;
        }
        const sourceSocket = this.socket;
        const directory = typeof command.projectId === "string" && typeof command.type === "string" &&
          ["turn.start", "turn.queue", "turn.cancel", "turn.steer", "approval.decide_once", "input.respond", "thread.claim", "thread.release"].includes(command.type)
          ? this.store.projectDirectoryKey(command.projectId) : undefined;
        this.pendingCommands.push({ directory, run: async () => {
          if (this.socket !== sourceSocket || this.generation !== generation || sourceSocket?.readyState !== WebSocket.OPEN) return;
          try {
            await this.runtime.handleCommand(command, generation);
            await this.flushOutbox();
          } catch (error) {
            this.logger.warn(`relay command handling failed: ${errorMessage(error)}`);
            if (this.socket === sourceSocket) closeRelaySocket(sourceSocket, 4011, "relay command handling failed");
          }
        } });
        this.drainCommands();
        return;
      }
      case "quota.refresh": {
        if (this.reconciliationReady) void this.runtime.refreshQuota().catch(error => this.logger.warn(`quota refresh failed: ${errorMessage(error)}`));
        return;
      }
      case "file.chunk.ack": {
        if (typeof value.requestId === "string") {
          const ack = this.fileChunkAcks.get(value.requestId);
          if (ack && ack.sequence === value.sequence) ack.resolve();
        }
        return;
      }
      case "file.read": {
        const requestId = typeof value.requestId === "string" && value.requestId.length <= 256 ? value.requestId : undefined;
        const logicalSessionId = typeof value.logicalSessionId === "string" && value.logicalSessionId.length <= 256 ? value.logicalSessionId : undefined;
        const projectId = typeof value.projectExternalId === "string" && value.projectExternalId.length <= 256 ? value.projectExternalId : undefined;
        const path = typeof value.path === "string" && value.path.length <= 8_192 ? value.path : undefined;
        const generated = isRecord(value.generatedImage) && typeof value.generatedImage.nativeThreadId === "string" && typeof value.generatedImage.itemId === "string"
          ? {nativeThreadId:value.generatedImage.nativeThreadId,itemId:value.generatedImage.itemId} : undefined;
        if (!requestId || !logicalSessionId || !projectId || (!path && !generated)) {
          this.protocolError("file request is malformed");
          return;
        }
        if (!this.reconciliationReady || this.fileTransfers.has(requestId)) {
          this.send({ type: "file.error", requestId, code: "FILE_TRANSFER_UNAVAILABLE", message: "File transfer is unavailable while the host is synchronizing" });
          return;
        }
        const controller = new AbortController();
        const sourceSocket = this.socket;
        this.fileTransfers.set(requestId, controller);
        const reader = (callbacks: Parameters<typeof streamProjectFile>[2]) => generated
          ? streamGeneratedImage(this.store, {logicalSessionId,projectId,...generated}, callbacks)
          : streamProjectFile(this.store, {logicalSessionId,projectId,path:path!}, callbacks);
        void reader({
          signal: controller.signal,
          onStart: (metadata) => {
            if (this.socket !== sourceSocket || !this.send({ type: "file.start", requestId, ...metadata })) {
              throw new AgentError("FILE_TRANSPORT_LOST", "File transfer connection was lost");
            }
          },
          onChunk: async (chunk, sequence) => {
            // Generated images wait for the browser stream to drain before reading another chunk.
            let settled = false;
            const acknowledged = generated ? new Promise<void>((resolve, reject) => {
              const cleanup = () => { settled = true; clearTimeout(timer); controller.signal.removeEventListener("abort", abort); this.fileChunkAcks.delete(requestId); };
              const abort = () => { cleanup(); reject(new AgentError("FILE_TRANSFER_CANCELLED", "Image transfer cancelled")); };
              const timer = setTimeout(abort,60_000); timer.unref();
              controller.signal.addEventListener("abort",abort,{once:true});
              this.fileChunkAcks.set(requestId,{sequence,resolve:()=>{cleanup();resolve();}});
            }) : undefined;
            acknowledged?.catch(() => undefined);
            if (this.socket !== sourceSocket || !this.send({ type: "file.chunk", requestId, sequence, data: chunk.toString("base64") })) {
              if (generated && !settled) controller.abort();
              throw new AgentError("FILE_TRANSPORT_LOST", "File transfer connection was lost");
            }
            if (acknowledged) await acknowledged;
            while (sourceSocket && sourceSocket.bufferedAmount > MAX_WS_FRAME_BYTES && sourceSocket.readyState === WebSocket.OPEN) {
              await yieldToIO();
            }
          },
        }).then((result) => {
          if (this.socket === sourceSocket) this.send({ type: "file.end", requestId, ...result });
        }).catch((error) => {
          if (this.socket === sourceSocket && !controller.signal.aborted) {
            const code = error instanceof AgentError ? error.code : "FILE_READ_FAILED";
            this.send({ type: "file.error", requestId, code, message: errorMessage(error).slice(0, 1_000) });
          }
        }).finally(() => this.fileTransfers.delete(requestId));
        return;
      }
      case "file.cancel": {
        if (typeof value.requestId !== "string" || value.requestId.length > 256) {
          this.protocolError("file cancellation is malformed");
          return;
        }
        this.fileTransfers.get(value.requestId)?.abort();
        return;
      }
      case "maintenance.offer": {
        if (!this.onMaintenance || !this.reconciliationReady) return;
        void this.onMaintenance(value).catch((error) => this.logger.warn(`maintenance operation failed: ${errorMessage(error)}`));
        return;
      }
      case "error":
        this.logger.warn(`control-plane error: ${typeof value.code === "string" ? value.code : "unknown"}`);
        return;
      default:
        // In particular, never treat a generic `rpc`, Queue, Steer, shell, fs, or process frame as executable.
        this.protocolError(`unsupported frame type '${value.type}'`);
    }
  }

  reportMaintenance(result: Record<string, unknown>): void {
    // Diagnostics/recovery may start a registry reconciliation. Results are
    // durable and replayed by onReady; do not send them into a closed gate.
    if (!this.reconciliationReady) return;
    this.send({ type: "maintenance.result", ...result });
  }

  private scheduleAcknowledgements(): void {
    if (this.acknowledgementTask) return;
    this.acknowledgementTask = (async () => {
      // Drain a socket burst in one durable transaction, rather than rewriting
      // the entire outbox once per acknowledged historical item.
      await yieldToIO();
      while (this.pendingEventAcks.size) {
        const ids = this.pendingEventAcks;
        this.pendingEventAcks = new Set();
        await this.store.acknowledgeEvents(ids);
        for (const id of ids) this.sentEvents.delete(id);
        await this.maybeCompleteReconciliation();
        await yieldToIO();
      }
    })().catch(error => this.protocolError(errorMessage(error))).finally(() => {
      this.acknowledgementTask = undefined;
    });
  }

  private async refreshCredential(signal: AbortSignal): Promise<void> {
    const pairing = this.store.pairingCredential();
    if (!pairing || !shouldRenewCredential(pairing) || this.renewing) return;
    this.renewing = true;
    try { await renewCredential(this.store, this.identity, signal); }
    catch (error) { this.logger.warn(`credential renewal failed: ${errorMessage(error)}`); }
    finally { this.renewing = false; }
  }

  private async flushOutbox(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    const socket = this.socket;
    const generation = this.generation;
    if (!socket || socket.readyState !== WebSocket.OPEN || generation === undefined || !this.helloAcknowledged) return;
    this.flushing = true;
    this.flushAgain = false;
    try {
      const events = this.store.pendingOutbox();
      let sinceYield = 0;
      for (const event of events) {
        if (socket.readyState !== WebSocket.OPEN) break;
        if (this.socket !== socket || this.generation !== generation) break;
        if (this.sentEvents.has(event.eventId)) continue;
        while (socket.bufferedAmount > MAX_WS_FRAME_BYTES && socket.readyState === WebSocket.OPEN) {
          await delay(10);
        }
        if (this.socket !== socket || this.generation !== generation || socket.readyState !== WebSocket.OPEN) break;
        // An acknowledgement during the wait removes the event. Do not send it again.
        if (this.sentEvents.has(event.eventId) || !this.store.outboxHas(event.eventId)) continue;
        const serverProjectId = this.projectMappings.get(event.projectId ?? "");
        if (!serverProjectId) {
          this.logger.warn(`holding event ${event.eventId}: project mapping is unavailable`);
          continue;
        }
        this.send({ type: "event.append", event: { ...event, projectId: serverProjectId } });
        this.sentEvents.add(event.eventId);
        sinceYield += 1;
        if (sinceYield >= 16) {
          sinceYield = 0;
          await yieldToIO();
        }
      }
    } finally {
      this.flushing = false;
      if (this.flushAgain) void this.flushOutbox();
    }
  }

  private readonly pendingVoiceEvents = new Map<string,Record<string,unknown>>();
  private sendVolatile(event: Record<string, unknown>): void {
    if(event.type==="voice.event") {
      if(this.reconciliationReady && this.socket?.readyState===WebSocket.OPEN) this.send(event);
      else if(event.event!=="panel_tool" && typeof event.voiceId==="string" && this.pendingVoiceEvents.size<48) this.pendingVoiceEvents.set(`${event.voiceId}:${String(event.event)}`,event);
      return;
    }
    if (!this.reconciliationReady || this.socket?.readyState !== WebSocket.OPEN) return;
    if (
      typeof event.projectId !== "string"
      || typeof event.logicalSessionId !== "string"
      || typeof event.executionSegmentId !== "string"
      || typeof event.nativeThreadId !== "string"
      || typeof event.nativeTurnId !== "string"
      || typeof event.eventType !== "string"
      || typeof event.producerEpoch !== "string"
      || typeof event.appServerEpoch !== "string"
      || !isRecord(event.payload)
    ) return;
    if (!this.store.syncsProjectContent(event.projectId)) return;
    const projectId = this.projectMappings.get(event.projectId);
    if (!projectId) return;
    this.send({
      type: "volatile",
      eventType: event.eventType,
      producerEpoch: event.producerEpoch,
      appServerEpoch: event.appServerEpoch,
      projectId,
      logicalSessionId: event.logicalSessionId,
      executionSegmentId: event.executionSegmentId,
      nativeThreadId: event.nativeThreadId,
      nativeTurnId: event.nativeTurnId,
      ...(typeof event.nativeItemId === "string" ? { nativeItemId: event.nativeItemId } : {}),
      payload: event.payload,
    });
  }

  private protocolError(message: string): void {
    this.logger.warn(`protocol error: ${message}`);
    if (this.socket) closeRelaySocket(this.socket, 4008, "unsupported or invalid frame");
  }

  private invalidateOffer(dispatchAttemptId: string, code: string, message: string): void {
    this.send({
      type: "command.ack",
      dispatchAttemptId,
      state: "invalidated",
      detail: { code, message },
    });
  }

  private bindCommand(
    command: Record<string, unknown>,
    dispatchAttemptId: string,
    target: { transportGeneration: number; appServerEpoch: string },
  ): Record<string, unknown> {
    let externalProjectId: string | undefined;
    if (typeof command.projectExternalId === "string") {
      externalProjectId = command.projectExternalId;
    } else if (typeof command.projectId === "string") {
      if (this.store.projectDirectoryKey(command.projectId) !== undefined) {
        externalProjectId = command.projectId;
      } else {
        externalProjectId = [...this.projectMappings.entries()].find(([, serverId]) => serverId === command.projectId)?.[0];
      }
    }
    if (!externalProjectId) {
      throw new AgentError("PROJECT_BINDING_MISSING", "command does not explicitly identify an authorized project");
    }
    return {
      ...command,
      attemptId: dispatchAttemptId,
      projectId: externalProjectId,
      transportGeneration: target.transportGeneration,
      appServerEpoch: target.appServerEpoch,
    };
  }

  private send(value: Record<string, unknown>): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(value));
      return true;
    } catch {
      closeRelaySocket(socket, 4011, "relay send failed");
      return false;
    }
  }
}
