import type { Principal } from "./auth.js";
import type { ControlPlaneDatabase } from "./db.js";
import { invariant } from "./errors.js";
import { assertPanelAccess, visibleSession } from "./panel-visibility.js";

export const CONCLUSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_conclusions (
  logical_session_id TEXT NOT NULL REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
  execution_segment_id TEXT NOT NULL, native_turn_id TEXT NOT NULL,
  reply_seq BIGINT NOT NULL, occurred_at TEXT NOT NULL, body TEXT NOT NULL,
  explicit_final INTEGER NOT NULL, PRIMARY KEY(logical_session_id,execution_segment_id,native_turn_id)
);
CREATE INDEX IF NOT EXISTS conclusions_time_idx ON session_conclusions(logical_session_id,occurred_at DESC,reply_seq DESC);
CREATE TABLE IF NOT EXISTS conclusion_backfill (
  logical_session_id TEXT PRIMARY KEY REFERENCES logical_sessions(logical_session_id) ON DELETE CASCADE,
  upper_seq BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS conclusion_backfill_pending_idx ON conclusion_backfill(logical_session_id) WHERE upper_seq>0;`;

export const SEED_CONCLUSION_BACKFILL = `INSERT INTO conclusion_backfill(logical_session_id,upper_seq)
SELECT logical_session_id,next_session_seq-1 FROM logical_sessions WHERE deleted_at IS NULL
ON CONFLICT(logical_session_id) DO NOTHING;`;

interface Source {
  logical_session_id: string;
  execution_segment_id: string;
  native_turn_id: string;
  session_seq: number;
  occurred_at: string;
}
function store(
  db: ControlPlaneDatabase,
  source: Source,
  text: string,
  explicit: boolean,
) {
  if (!text.trim()) return;
  // Image data pasted into Markdown must not become a permanent attachment.
  const body = text
    .replaceAll("\0", "�")
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[image]");
  db.run(
    `INSERT INTO session_conclusions(logical_session_id,execution_segment_id,native_turn_id,reply_seq,occurred_at,body,explicit_final)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(logical_session_id,execution_segment_id,native_turn_id) DO UPDATE SET
    reply_seq=excluded.reply_seq,occurred_at=excluded.occurred_at,body=excluded.body,explicit_final=excluded.explicit_final
    WHERE excluded.explicit_final>session_conclusions.explicit_final OR
    (excluded.explicit_final=session_conclusions.explicit_final AND excluded.reply_seq>session_conclusions.reply_seq
     AND excluded.body<>session_conclusions.body)`,
    source.logical_session_id,
    source.execution_segment_id,
    source.native_turn_id,
    source.session_seq,
    new Date(source.occurred_at).toISOString(),
    body,
    Number(explicit),
  );
}

type ConclusionPayload = {
  item?: { type?: string; phase?: string; text?: string };
  turn?: { status?: string };
};

export function captureConclusion(
  db: ControlPlaneDatabase,
  source: Source,
  type: string,
  payload: unknown,
  now: string,
) {
  const event = payload as ConclusionPayload | null;
  if (type === "item.completed") {
    const reply = event?.item;
    if (
      reply?.type === "agentMessage" &&
      reply.phase === "final_answer" &&
      typeof reply.text === "string"
    ) {
      store(db, source, reply.text, true);
    }
    return;
  }
  // A tool, a progress update, or an unavailable item at the end of a turn
  // cannot certify an earlier message as its final answer.
  if (
    type !== "turn.completed" ||
    (event?.turn?.status ?? "completed") !== "completed"
  )
    return;
  // Local Agent emits a synthetic workspace snapshot after the final native message.
  const last = db.get<Source & { body: string | null }>(
    `
    SELECT e.logical_session_id,e.execution_segment_id,e.native_turn_id,e.session_seq,e.occurred_at,
      CASE WHEN b.body_json LIKE '%"agentMessage"%' THEN b.body_json END AS body
    FROM durable_events e JOIN logical_sessions s ON s.logical_session_id=e.logical_session_id
    LEFT JOIN content_blobs b ON b.payload_ref=e.payload_ref AND b.deleted_at IS NULL AND b.expires_at>?
      AND e.content_epoch=s.content_epoch AND e.payload_state='present'
    WHERE e.logical_session_id=? AND e.native_turn_id=? AND e.execution_segment_id=? AND e.type='item.completed'
      AND (e.native_item_id IS NULL OR e.native_item_id<>( 'workspace-' || e.native_turn_id ))
      AND e.session_seq<? ORDER BY e.session_seq DESC LIMIT 1`,
    now,
    source.logical_session_id,
    source.native_turn_id,
    source.execution_segment_id,
    source.session_seq,
  );
  if (!last?.body) return;
  const reply = (JSON.parse(last.body) as ConclusionPayload | null)?.item;
  if (
    reply?.type === "agentMessage" &&
    !reply.phase &&
    typeof reply.text === "string"
  ) {
    store(db, last, reply.text, false);
  }
}

// Resume after a restart. Limit each transaction to one slice of local events.
export function backfillConclusions(db: ControlPlaneDatabase) {
  return db.transaction(() => {
    const job = db.get<{
      logical_session_id: string;
      upper_seq: number;
    }>(`SELECT logical_session_id,upper_seq FROM conclusion_backfill
      WHERE upper_seq>0 ORDER BY logical_session_id LIMIT 1`);
    if (!job) return false;
    const { logical_session_id: id, upper_seq: upper } = job;
    const visible = db.get(
      `SELECT 1 FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id
      WHERE s.logical_session_id=? AND s.deleted_at IS NULL AND p.sync_content=1 AND ${visibleSession("s")}`,
      id,
    );
    const lower = visible ? Math.max(upper - 256, 0) : 0;
    if (visible) {
      const now = new Date().toISOString();
      const rows = db.all<Source & { type: string; body: string }>(
        `SELECT e.logical_session_id,e.execution_segment_id,e.native_turn_id,
        e.session_seq,e.occurred_at,e.type,b.body_json AS body
        FROM durable_events e JOIN logical_sessions s ON s.logical_session_id=e.logical_session_id
        JOIN content_blobs b ON b.payload_ref=e.payload_ref
        WHERE e.logical_session_id=? AND e.session_seq>? AND e.session_seq<=? AND e.content_epoch=s.content_epoch
        AND e.native_turn_id IS NOT NULL AND e.type IN ('item.completed','turn.completed')
        AND (e.type='turn.completed' OR b.body_json LIKE '%"final_answer"%')
        AND e.source_kind='agent' AND e.payload_state='present' AND b.deleted_at IS NULL AND b.expires_at>?
        ORDER BY e.session_seq`,
        id,
        lower,
        upper,
        now,
      );
      for (const row of rows) {
        captureConclusion(db, row, row.type, JSON.parse(row.body), now);
      }
    }
    db.run(
      "UPDATE conclusion_backfill SET upper_seq=? WHERE logical_session_id=?",
      lower,
      id,
    );
    return true;
  });
}

export function conclusionPage(
  db: ControlPlaneDatabase,
  principal: Principal,
  id: string,
  before: unknown,
) {
  assertPanelAccess(db, principal, "session", id);
  const session = db.get<{
    title: string;
    provider: string;
    sync_content: number;
  }>(
    `SELECT s.title,p.provider,p.sync_content FROM logical_sessions s JOIN projects p ON s.project_id=p.project_id
    WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL`,
    id,
    principal.workspaceId,
  );
  invariant(session, 404, "SESSION_NOT_FOUND", "会话不存在");
  invariant(
    session.sync_content,
    403,
    "HISTORY_CONTENT_DISABLED",
    "此项目未授权同步会话正文",
  );
  let cursor: { occurred_at: string; reply_seq: number } | undefined;
  if (before !== undefined) {
    invariant(
      typeof before === "string" &&
        /^\d{1,16}$/.test(before) &&
        Number.isSafeInteger(Number(before)),
      400,
      "INVALID_CURSOR",
      "Invalid cursor",
    );
    cursor = db.get(
      "SELECT occurred_at,reply_seq FROM session_conclusions WHERE logical_session_id=? AND reply_seq=?",
      id,
      Number(before),
    );
    invariant(cursor, 409, "CURSOR_CHANGED", "记录已变化，请刷新页面");
  }
  const rows = db.all<{ occurred_at: string; reply_seq: number; body: string }>(
    `SELECT occurred_at,reply_seq,body FROM session_conclusions
    WHERE logical_session_id=? ${cursor ? "AND (occurred_at,reply_seq)<(?,?)" : ""} ORDER BY occurred_at DESC,reply_seq DESC LIMIT 11`,
    id,
    ...(cursor ? [cursor.occurred_at, cursor.reply_seq] : []),
  );
  const items = rows.slice(0, 10).map((row) => ({
    id: String(row.reply_seq),
    at: row.occurred_at,
    body: row.body,
  }));
  return {
    title: session.title,
    provider: session.provider,
    items,
    next: rows.length > 10 ? items.at(-1)!.id : null,
    backfilling: !!db.get(
      "SELECT 1 FROM conclusion_backfill WHERE logical_session_id=? AND upper_seq>0",
      id,
    ),
  };
}
