import {t} from "../i18n";
import type { CommandReceipt, SessionDetail, TimelineEvent } from "./types";
import type { TokenCounts } from "./usage";

const usageKeys: (keyof TokenCounts)[] = ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"];
const addUsage = (left: TokenCounts | undefined, right: TokenCounts): TokenCounts => Object.fromEntries(
  usageKeys.map((key) => [key, (left?.[key] ?? 0) + right[key]]),
) as unknown as TokenCounts;
const subtractUsage = (current: TokenCounts, previous: TokenCounts): TokenCounts => Object.fromEntries(
  usageKeys.map((key) => [key, current[key] - previous[key]]),
) as unknown as TokenCounts;

export function conversationTimelineItems(events: TimelineEvent[], keepEventId?: string): TimelineEvent[] {
  return timelineItems(events.filter(event => !event.routineCodexStatus || event.id === keepEventId), keepEventId);
}

// Live deltas are appended after the persisted log and never participate in
// lifecycle folding. Reuse its projection only while every input is identical.
// Scope this single-entry cache to the current inspector and language.
export function createTimelineProjection(project: (events: TimelineEvent[]) => TimelineEvent[]) {
  let history: TimelineEvent[] = [];
  let rows: TimelineEvent[] = [];
  return (events: TimelineEvent[]) => {
    let end = events.length;
    while (end > 0 && events[end - 1].id?.startsWith("volatile-") && events[end - 1].type.endsWith(".delta")) end--;
    if (end !== history.length || history.some((event, index) => event !== events[index])) {
      history = events.slice(0, end);
      rows = project(history);
    }
    return end === events.length ? rows : rows.concat(events.slice(end));
  };
}

export interface SendPreview {
  sessionId: string;
  contentEpoch: number;
  mutationId: string;
  prompt: string;
  occurredAt: string;
}

export function sendPreviewState(preview: SendPreview, detail: SessionDetail): {
  receipt?: CommandReceipt;
  resolved: boolean;
} {
  if (preview.sessionId !== detail.session.id || preview.contentEpoch !== detail.session.contentEpoch) return { resolved: true };
  const receipt = detail.commands?.find(command => command.clientMutationId === preview.mutationId);
  if (!receipt) return { resolved: false };
  const nativeTurnId = receipt.nativeTurnId ?? detail.events.find(event =>
    event.type === "turn.started" && event.commandId === receipt.id && event.nativeTurnId)?.nativeTurnId;
  const resolved = receipt.payloadDeleted === true || Boolean(nativeTurnId && detail.events.some(event =>
    event.itemType === "userMessage" && event.nativeTurnId === nativeTurnId));
  return { receipt, resolved };
}

/** Project request and native item lifecycle events without changing the event log. */
export function timelineItems(events: TimelineEvent[], keepEventId?: string): TimelineEvent[] {
  let result: TimelineEvent[] = [];
  const movedCommandSlots = new Set<number>();
  const historyOrder=new Map<string,{index:number;occurredAt?:string}>();
  for(const event of events) for(const item of event.historyOrder ?? []) historyOrder.set(JSON.stringify([event.nativeThreadId,item.itemId]),item);
  const positions = new Map<string, number>();
  const usageByTurn = new Map<string, TokenCounts>();
  const cumulativeByScope = new Map<string, TokenCounts>();
  for (const event of [...events].sort((left, right) => left.sessionSeq - right.sessionSeq)) {
    if (event.type !== "thread.usage" || !event.nativeUsage || !event.nativeTurnId) continue;
    const scope = event.nativeThreadId || event.executionSegmentId;
    if (!scope) continue;
    const previousTotal = cumulativeByScope.get(scope);
    const counterReset = previousTotal && usageKeys.some((key) => event.nativeUsage!.total[key] < previousTotal[key]);
    const subtracted = previousTotal && !counterReset ? subtractUsage(event.nativeUsage.total, previousTotal) : undefined;
    // Switching cumulative counter baselines (e.g. from window-only totals with cached=0 to full native totals)
    // can produce cached > input or reasoning > output even when every key increased monotonically.
    const invalidDelta = subtracted && (
      subtracted.cachedInputTokens > subtracted.inputTokens
      || subtracted.reasoningOutputTokens > subtracted.outputTokens
    );
    const increment = !subtracted || invalidDelta ? event.nativeUsage.last : subtracted;
    cumulativeByScope.set(scope, event.nativeUsage.total);
    if (increment.totalTokens > 0) {
      const key = JSON.stringify([scope, event.nativeTurnId]);
      usageByTurn.set(key, addUsage(usageByTurn.get(key), increment));
    }
  }
  for (const original of events) {
    if (original.type === "thread.usage" || original.type === "thread.history.order") continue;
    const metadata=historyOrder.get(JSON.stringify([original.nativeThreadId,original.nativeItemId]));
    const event=metadata?.occurredAt ? {...original,occurredAt:metadata.occurredAt} : original;
    const scope = event.nativeThreadId || event.executionSegmentId;
    if (event.type === "command.result" && event.commandId) {
      const key = `command-result:${event.commandId}`;
      const position = positions.get(key);
      if (position === undefined) {
        positions.set(key, result.length);
        result.push({ ...event, id: key });
      } else {
        const previous = result[position]!;
        // Receipts may arrive out of order. Only newer evidence can resolve an
        // unknown outcome; deleted content must never return via an older state.
        const selected = previous.payloadState === "deleted" ? previous
          : event.payloadState === "deleted" ? event
          : event.sessionSeq >= previous.sessionSeq ? event : previous;
        result[position] = { ...selected, id: key };
      }
      continue;
    }
    if (event.type === "turn.completed") {
      const usage = scope && event.nativeTurnId ? usageByTurn.get(JSON.stringify([scope, event.nativeTurnId])) : undefined;
      result.push({
        ...event,
        turnTokens: usage?.totalTokens ?? null,
        turnCacheHitRate: usage && usage.inputTokens > 0 ? usage.cachedInputTokens / usage.inputTokens * 100 : null,
      });
      continue;
    }
    if (["codex.mcp_progress", "codex.hook_status"].includes(event.type) && scope && event.nativeItemId) {
      const key = `codex-activity:${JSON.stringify([scope, event.nativeTurnId, event.nativeItemId, event.type])}`;
      const position = positions.get(key);
      if (position === undefined) { positions.set(key, result.length); result.push({ ...event, id: key }); }
      else { const previous = result[position]!; result[position] = { ...(previous.payloadState === "deleted" || previous.sessionSeq > event.sessionSeq ? previous : event), id: key }; }
      continue;
    }
    if (!["item.started", "item.completed"].includes(event.type) || !scope || !event.nativeTurnId || !event.nativeItemId) {
      result.push(event);
      continue;
    }
    const key = `native-item:${JSON.stringify([scope, scope.startsWith("claude_") ? null : event.nativeTurnId, event.nativeItemId])}`;
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, result.length);
      result.push({ ...event, id: key });
      continue;
    }
    const previous = result[position]!;
    // Never resurrect deleted content from an earlier lifecycle event.
    const selected = previous.payloadState === "deleted" ? previous : event.payloadState === "deleted" ? event
      : (previous.itemType === "reasoning" || event.itemType === "reasoning") && previous.payloadState === "suppressed" ? previous
      : (previous.itemType === "reasoning" || event.itemType === "reasoning") && event.payloadState === "suppressed" ? event
      : previous.type === "item.completed" && event.type === "item.started" ? previous
      : event.type === "item.completed" && previous.type === "item.started" ? event
      : event.sessionSeq >= previous.sessionSeq ? event : previous;
    const body = selected.itemType === "reasoning" && !selected.body?.trim()
      && selected.payloadState !== "deleted" && selected.payloadState !== "suppressed"
      && previous.payloadState !== "deleted" && previous.payloadState !== "suppressed"
      && event.payloadState !== "deleted" && event.payloadState !== "suppressed"
      ? (previous.body?.trim() ? previous.body : event.body) : selected.body;
    // Claude reports tool input and its result separately under the same item ID.
    // Keep the command inside the existing execution card when the result arrives,
    // including out-of-order replay; never recover content from a deleted payload.
    const commandEvent = previous.command ? previous : event.command ? event : undefined;
    const retainCommand = (selected.itemType === "mcpToolCall" || selected.backgroundResultReceipt)  && !selected.command && commandEvent
      && selected.payloadState !== "deleted" && selected.payloadState !== "suppressed"
      && commandEvent.payloadState !== "deleted" && commandEvent.payloadState !== "suppressed";
    const merged = { ...selected, body, ...(retainCommand ? { command: commandEvent.command, title: commandEvent.title } : {}), id: key };
    // Keep one card per command, at the point where its late exit report arrived.
    if (selected === event && event.backgroundResultReceipt && event.sessionSeq > previous.sessionSeq) {
      movedCommandSlots.add(position);
      positions.set(key, result.length);
      result.push(merged);
    } else {
      result[position] = merged;
    }
  }
  if (movedCommandSlots.size) result = result.filter((_, index) => !movedCommandSlots.has(index));
  // end_turn completes the response. Commands may still be waiting for native receipts.
  const commands = new Map<string,Map<string,boolean>>();
  const turnKey=(event:TimelineEvent)=>JSON.stringify([event.executionSegmentId,event.nativeThreadId,event.nativeTurnId]);
  for (const event of result) {
    if (!event.nativeThreadId?.startsWith("acp_") || !event.nativeTurnId || !event.nativeItemId || event.itemType!=="commandExecution" || event.payloadState!=="present") continue;
    if (event.nativeThreadId.startsWith("acp_antigravity_") && event.nativeItemId.startsWith(event.nativeTurnId+":subagent:")) {
      if (event.status === "inProgress") event.title = event.command === "等待生图子任务返回结果" ? t("等待生图子任务返回结果") : t("等待子任务返回结果");
      if (event.status === "completed") event.title = t("子任务结果已返回");
      if (event.status === "failed") event.title = t("子任务执行失败");
      if (event.status === "interrupted") event.title = t("子任务已中断");
      event.command = null;
    } else if (event.backgroundResultReceipt) {
      if (event.status === "completed") event.title = t("后台命令执行成功");
      if (event.status === "failed") event.title = t("后台命令执行失败");
      if (event.status === "interrupted") event.title = t("后台命令已中断");
    }
    const key=turnKey(event);
    let items=commands.get(key);
    if(!items){items=new Map();commands.set(key,items);}
    items.set(event.nativeItemId,event.status==="inProgress" || event.type==="item.started" && !event.status);
  }
  for(const event of result){
    if(event.type!=="turn.completed" || !event.nativeTurnId || event.payloadState!=="present")continue;
    const pending=new Set(event.pendingCommandIds);
    for(const [id,unresolved] of commands.get(turnKey(event))??[]){
      if(!unresolved)pending.delete(id);
      else if(!event.pendingCommandIds)pending.add(id);
    }
    if(pending.size)event.title=t("本轮已结束，{0} 项后台结果待确认",pending.size);
  }
  // Reorder conversation slots using the native chain, leaving operational events in place.
  const slots=result.map((event,index)=>({event,index})).filter(({event})=>event.nativeThreadId?.startsWith("claude_") && historyOrder.has(JSON.stringify([event.nativeThreadId,event.nativeItemId])));
  const ordered=slots.map(x=>x.event).sort((a,b)=>historyOrder.get(JSON.stringify([a.nativeThreadId,a.nativeItemId]))!.index-historyOrder.get(JSON.stringify([b.nativeThreadId,b.nativeItemId]))!.index);
  slots.forEach((slot,index)=>{result[slot.index]=ordered[index]!;});
  const visible = result.filter(event => event.itemType !== "reasoning" ||
    (event.payloadState !== "deleted" && event.payloadState !== "suppressed" && Boolean(event.body?.trim())));
  return groupCodexStatuses(foldMcpFailures(visible, keepEventId), keepEventId);
}

// Keep the newest occurrence of each failure in the visible history. A search hit
// stays addressable at its original position, even when an equivalent error is newer.
function foldMcpFailures(events: TimelineEvent[], keepEventId?: string): TimelineEvent[] {
  const failures = new Map<string, { latest: TimelineEvent; count: number }>();
  const keys = new Map<TimelineEvent, string>();
  for (const event of events) {
    if (!event.mcpStartupFailure) continue;
    const { serverName, category } = event.mcpStartupFailure;
    const key = JSON.stringify([event.nativeThreadId, event.executionSegmentId, serverName, category]);
    const previous = failures.get(key);
    failures.set(key, { latest: event, count: (previous?.count ?? 0) + 1 });
    keys.set(event, key);
  }
  return events.flatMap(event => {
    const key = keys.get(event);
    const failure = key === undefined ? undefined : failures.get(key);
    if (!failure || failure.count === 1 || event.id === keepEventId) return [event];
    return failure.latest === event
      ? [{ ...event, title: `${event.title} · ${t("当前记录共 {0} 次", failure.count)}` }]
      : [];
  });
}

// A visible message, approval or error always keeps its place and ends the run.
// Keep a search target individually addressable even when its neighbours fold.
function groupCodexStatuses(events: TimelineEvent[], keepEventId?: string): TimelineEvent[] {
  const result: TimelineEvent[] = [];
  for (const event of events) {
    if (!event.routineCodexStatus || event.id === keepEventId) {
      result.push(event);
      continue;
    }
    const last = result.at(-1);
    const sameGroup = last?.diagnosticGroup && last.nativeThreadId === event.nativeThreadId
      && last.executionSegmentId === event.executionSegmentId && last.nativeTurnId === event.nativeTurnId;
    const row = sameGroup ? last : { ...event, diagnosticGroup: { lines: [], unreported: 0, lastSeq: event.sessionSeq } };
    if (!sameGroup) result.push(row);
    if (row.type !== event.type) row.title = `${t("MCP 连接状态")} / ${t("会话状态")}`;
    const group = row.diagnosticGroup!;
    group.lastSeq = event.sessionSeq;
    if (event.body && event.payloadState === "present") group.lines.push(event.body);
    else group.unreported++;
  }
  return result;
}
