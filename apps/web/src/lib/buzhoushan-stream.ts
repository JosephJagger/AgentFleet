import type { SessionDetail, TimelineEvent } from "./types";

const terminal = new Set(["turn.completed", "turn.failed", "turn.interrupted", "turn.cancelled"]);
const readable = (e: TimelineEvent) => e.payloadState !== "deleted" && e.payloadState !== "suppressed";

/** Keep unfinished output through snapshots on all layouts. Never cross content epochs. */
export function preserveBuzhoushanStream(previous: SessionDetail | undefined, next: SessionDetail): SessionDetail {
  const session = next.session;
  const turn = session.activeTurnId;
  if (!previous || !turn || next.progress?.contentAvailable === false ||
    previous.session.id !== session.id || previous.session.activeTurnId !== turn ||
    previous.session.nativeThreadId !== session.nativeThreadId ||
    previous.session.executionSegmentId !== session.executionSegmentId ||
    previous.session.contentEpoch !== session.contentEpoch ||
    previous.session.projectionEpoch !== session.projectionEpoch ||
    previous.session.cloudImageRevision !== session.cloudImageRevision) return next;

  const resolved = new Set<string>();
  const received = new Set<string>();
  let finalDiff = false;
  for (const event of next.events) {
    if (event.nativeTurnId !== turn) continue;
    if (terminal.has(event.type)) return next;
    received.add(event.id);
    if (event.type === "turn.diff.final" || (event.type === "turn_diff.delta" && !readable(event))) finalDiff = true;
    if (event.nativeItemId && (event.type === "item.completed" || !readable(event))) resolved.add(event.nativeItemId);
  }
  const pending = previous.events.filter(event => {
    if (event.nativeTurnId !== turn || !readable(event) || received.has(event.id)) return false;
    if (event.nativeItemId && resolved.has(event.nativeItemId)) return false;
    if (event.type === "turn_diff.delta") return !finalDiff;
    return !!event.nativeItemId && (event.type === "agent_message.delta" || event.type === "command_output.delta");
  });
  return pending.length ? { ...next, events: [...next.events, ...pending] } : next;
}
