import { invariant } from "./errors.js";
import { visibleSession } from "./panel-visibility.js";
import type { ControlPlaneDatabase } from "./db.js";
import type { RegistryService } from "./registry.js";
import type { Principal } from "./auth.js";
import type { LogicalSessionSummary } from "./api-schema.js";

export interface ProgressItem {
  source?:string; limited?:boolean; supported?:boolean;
  id: string; kind: string; status: string; title: string; output?: string; updatedAt: string;
}
export interface SessionProgress {
  sessionId: string; nativeTurnId: string | null; state: string;
  source: "codex_app_server_events" | "claude_events" | "native_acp_events"; freshness: "live" | "stale" | "unavailable";
  updatedAt: string | null; contentAvailable: boolean; waitingForApproval: boolean;
  items: ProgressItem[]; limited: boolean;
}
interface Stream {
  sessionId: string; segmentId: string; contentEpoch: number; turnId: string;
  itemId: string; type: string; text: string; at: number; truncated: boolean;
}
const terminalTypes = ["turn.completed", "turn.failed", "turn.interrupted"];
const text = (value: unknown, limit = 1000) => typeof value === "string" ? value.slice(0, limit) : "";
function toolResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(toolResultText).filter(Boolean).join("\n");
  if (!value || typeof value !== "object") return "";
  const row = value as Record<string, unknown>;
  if (typeof row.text === "string") return row.text;
  if (typeof row.content === "string") return row.content;
  if (row.content !== undefined && row.content !== value) return toolResultText(row.content);
  return "";
}

/** Read-only projections of native notifications. Never resume a writer or replay a command. */
export class SessionProgressService {
  private streams = new Map<string, Stream>();
  constructor(private db: ControlPlaneDatabase, private registry: RegistryService, private now = Date.now) {}
  private prune() {
    for (const [key, stream] of this.streams) if (this.now() - stream.at > 120_000) this.streams.delete(key);
    while (this.streams.size > 256) this.streams.delete(this.streams.keys().next().value!);
  }
  /** After transport/epoch checks, validate each frame once for both progress
   * and synchronous delivery. As in assertPanelAccess(readOnly), archived
   * sessions remain readable, but deleted sessions and projects never do. */
  record(binding: {
    workspaceId: string; machineId: string; projectId: string; sessionId: string;
    segmentId: string; nativeThreadId: string;
  }, turnId: string, itemId: string | undefined, type: string, content: string, truncated: boolean, replace = false): boolean {
    const { sessionId, segmentId } = binding;
    const row = this.db.get<{ content_epoch: number; sync_content: number; native_thread_id: string | null; readable: number }>(
      `SELECT s.content_epoch,p.sync_content,e.native_thread_id,
              CASE WHEN ${visibleSession("s", true)} THEN 1 ELSE 0 END AS readable
       FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id
       JOIN execution_segments e ON e.logical_session_id=s.logical_session_id AND e.execution_segment_id=? AND e.ended_at IS NULL
       WHERE s.logical_session_id=? AND s.workspace_id=? AND s.machine_id=? AND s.project_id=? AND s.deleted_at IS NULL`,
      segmentId, sessionId, binding.workspaceId, binding.machineId, binding.projectId);
    invariant(row, 403, "VOLATILE_BINDING_INVALID", "Volatile frame does not belong to this Session and Project");
    invariant(row.native_thread_id === null || row.native_thread_id === binding.nativeThreadId,
      409, "VOLATILE_THREAD_FENCED", "Volatile frame targets a different Native Thread");
    if (!row.sync_content || !row.readable) return false;
    this.prune();
    const key=JSON.stringify([sessionId,segmentId,row.content_epoch,turnId,itemId??"diff",type]);
    const previous=this.streams.get(key);
    const combined=type==='turn_diff.delta'||replace?content:(previous?.text??'')+content;
    this.streams.delete(key);
    this.streams.set(key,{sessionId,segmentId,contentEpoch:row.content_epoch,turnId,itemId:itemId??'diff',type,text:combined.slice(-4000),at:this.now(),truncated:truncated||combined.length>4000||Boolean(previous?.truncated)});
    this.prune();
    return true;
  }
  read(principal: Principal, sessionId: string, requestedTurn?: string | null, activity = false): SessionProgress {
    return this.readWithSession(principal, sessionId, requestedTurn, activity).progress;
  }
  readWithSession(principal: Principal, sessionId: string, requestedTurn?: string | null, activity = false): { session: LogicalSessionSummary; progress: SessionProgress } {
    const session=this.registry.getSession(principal,sessionId); // enforce workspace access before any content reads
    const machine=this.registry.getMachine(principal,session.machineId);
    const policy=this.db.get<{sync_content:number}>("SELECT sync_content FROM projects WHERE project_id=?",session.projectId);
    const turnId=requestedTurn===undefined?(session.activeTurnId ?? (activity ? this.db.get<{native_turn_id:string}>("SELECT native_turn_id FROM durable_events WHERE logical_session_id=? AND native_turn_id IS NOT NULL ORDER BY session_seq DESC LIMIT 1",sessionId)?.native_turn_id ?? null : null)):requestedTurn;
    const online=machine.reachability==='online' && session.reachability==='live' && Boolean(machine.lastHeartbeatAt && this.now()-Date.parse(machine.lastHeartbeatAt)<90_000);
    this.prune();
    if (!policy?.sync_content) for (const [key,value] of this.streams) if(value.sessionId===sessionId)this.streams.delete(key);
    const rows=turnId?this.db.all<{type:string;native_item_id:string|null;body_json:string|null;received_at:string;payload_state:string}>(`SELECT e.type,e.native_item_id,e.received_at,e.payload_state,
      CASE WHEN e.payload_state='present' AND b.deleted_at IS NULL AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN b.body_json ELSE NULL END AS body_json
      FROM durable_events e LEFT JOIN content_blobs b USING(payload_ref)
      WHERE e.logical_session_id=? AND e.native_turn_id=? ORDER BY e.session_seq DESC LIMIT 120`,sessionId,turnId):[];
    const end=rows.find(row=>terminalTypes.includes(row.type));
    let state=requestedTurn===null?'awaiting_turn':session.executionState;
    if(end){const status=JSON.parse(end.body_json??'{}').turn?.status;state=['completed','failed','interrupted'].includes(status)?status:end.type==='turn.failed'?'failed':end.type==='turn.interrupted'?'interrupted':'completed';}
    else if (requestedTurn && requestedTurn!==session.activeTurnId) state='unknown';
    const items=new Map<string,ProgressItem>();
    const completed=new Set<string>();
    const hidden=new Set(rows.filter(row=>!row.body_json).map(row=>row.native_item_id).filter((id):id is string=>Boolean(id)));
    let limited=rows.length===120||rows.some(row=>!row.body_json);
    let updatedAt=rows[0]?.received_at??null;
    if(policy?.sync_content) for(const row of [...rows].reverse()) {
      if(!row.body_json)continue;
      const payload=JSON.parse(row.body_json);const item=payload.item;
      if(!item||!['item.started','item.completed'].includes(row.type))continue;
      const id=row.native_item_id??text(item.id);if(!id||hidden.has(id))continue;
      if(completed.has(id)&&row.type==='item.started')continue;
      const pendingBg=row.type==='item.completed'&&(payload.backgroundResultPending===true||item.status==='inProgress');
      const status=row.type==='item.completed'&&!pendingBg?(item.status==='failed'||item.status==='declined'?item.status:'completed'):'running';
      let title='',output='',kind=String(item.type??'');
      if(item.type==='commandExecution'){title=text(item.command);output=text(item.aggregatedOutput,4000);}
      else if(item.type==='fileChange'){
        const changes=Array.isArray(item.changes)?item.changes:[];
        title=changes.slice(0,4).map((change:{path?:unknown})=>text(change.path,200)).join(', ');
        output=changes.slice(0,2).map((change:{diff?:unknown})=>text(change.diff,2000)).join('\n');
      } else if(item.type==='agentMessage'||item.type==='plan')title=text(item.text);
      else if(item.type==='mcpToolCall'){
        const args=item.arguments&&typeof item.arguments==='object'&&!Array.isArray(item.arguments)?item.arguments as Record<string,unknown>:{};
        title=(typeof args.command==='string'?args.command:'')||text(item.tool,200)||'Tool';
        output=text(typeof item.result==='string'?item.result:toolResultText(item.result),4000);
        kind='commandExecution';
      } else continue; // never expose raw reasoning or arbitrary tool arguments
      const snapshot=item.source==='workspace_snapshot';
      if(snapshot){
        title=(item.changes??[]).map((change:{path?:unknown})=>text(change.path,200)).join(', ').slice(0,1000);
        const full=(item.changes??[]).map((change:{diff?:unknown})=>text(change.diff,16000)).join('\n');output=full.slice(0,16000);
        limited ||= Boolean(item.limited)||full.length>16000;
      }
      if(row.type==='item.completed'&&!pendingBg)completed.add(id);
      items.delete(id);items.set(id,{id,kind,status,title,...(snapshot?{source:"workspace_snapshot",limited:Boolean(item.limited)||(item.changes??[]).map((x:{diff?:string})=>x.diff??"").join("\n").length>16000,supported:item.supported===true}:{}), ...(output?{output}:{}),updatedAt:row.received_at});
    }
    if(policy?.sync_content && !end && turnId===session.activeTurnId) for(const stream of this.streams.values()) {
      if(stream.sessionId!==sessionId||stream.segmentId!==session.executionSegmentId||stream.contentEpoch!==session.contentEpoch||stream.turnId!==turnId||hidden.has(stream.itemId)||completed.has(stream.itemId))continue;
      const previous=items.get(stream.itemId);
      const kind=stream.type==='command_output.delta'?'commandExecution':stream.type==='turn_diff.delta'?'fileChange':'agentMessage';
      const at=new Date(stream.at).toISOString();
      items.delete(stream.itemId);items.set(stream.itemId,{id:stream.itemId,kind,status:'running',title:kind==='agentMessage'?stream.text:previous?.title??'',...(kind==='agentMessage'?{}:{output:stream.text}),updatedAt:at});
      if(!updatedAt||at>updatedAt)updatedAt=at;
      limited ||= stream.truncated;
    }
    const waitingForApproval=Boolean(turnId && turnId===session.activeTurnId && this.db.get("SELECT 1 FROM approvals WHERE logical_session_id=? AND state='pending' LIMIT 1",sessionId));
    const all=[...items.values()].filter(item=>!activity || item.kind==='commandExecution' || item.kind==='fileChange');
    const limit=activity?60:8;
    const progress: SessionProgress = {
      sessionId, nativeTurnId: turnId, state,
      source: session.provider === 'claude' ? 'claude_events' : session.provider === 'codex' ? 'codex_app_server_events' : 'native_acp_events',
      freshness: !turnId ? 'unavailable' : online && !end && turnId === session.activeTurnId ? 'live' : 'stale',
      updatedAt, contentAvailable: Boolean(policy?.sync_content), waitingForApproval,
      items: all.slice(-limit), limited: limited || all.length > limit,
    };
    return { session, progress };
  }
}
