import type { ControlPlaneDatabase } from "./db.js";
import type { Principal } from "./auth.js";
import type { CoordinationService } from "./coordination.js";
import { PanelTotp } from "./panel-totp.js";
import { invariant } from "./errors.js";
import { sha256 } from "./crypto.js";
import type { ResourceKind } from "./panel-visibility.js";
type State = {
  archived_at: string | null;
  deleted_at: string | null;
  version: number;
  cleanup_state: string;
};
export class PanelArchives {
  constructor(
    private db: ControlPlaneDatabase,
    private totp: PanelTotp,
    private coordination: CoordinationService,
  ) {}
  private resource(p: Principal, kind: ResourceKind, id: string) {
    const row = this.db.get<{
      id: string;
      name: string;
      project_id: string;
      machine_id: string;
      provider: string;
    }>(
      kind === "project"
        ? "SELECT project_id AS id,alias AS name,project_id,machine_id,provider FROM projects WHERE project_id=? AND workspace_id=?"
        : "SELECT s.logical_session_id AS id,s.title AS name,s.project_id,s.machine_id,p.provider FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL",
      id,
      p.workspaceId,
    );
    invariant(row, 404, "RESOURCE_NOT_FOUND", "项目或会话不存在");
    return row;
  }
  private state(p: Principal, kind: ResourceKind, id: string): State {
    return (
      this.db.get<State>(
        "SELECT * FROM panel_resource_states WHERE workspace_id=? AND kind=? AND resource_id=?",
        p.workspaceId,
        kind,
        id,
      ) ?? {
        archived_at: null,
        deleted_at: null,
        version: 0,
        cleanup_state: "none",
      }
    );
  }
  private sessions(p: Principal, kind: ResourceKind, id: string) {
    return this.db.all<{
      id: string;
      execution_state: string;
      active_turn_id: string | null;
      reachability: string;
    }>(
      `SELECT logical_session_id AS id,execution_state,active_turn_id,reachability FROM logical_sessions WHERE workspace_id=? AND ${kind === "project" ? "project_id" : "logical_session_id"}=? AND deleted_at IS NULL ORDER BY logical_session_id`,
      p.workspaceId,
      id,
    );
  }
  preview(p: Principal, kind: ResourceKind, id: string) {
    const resource = this.resource(p, kind, id),
      state = this.state(p, kind, id),
      parent = this.state(p, "project", resource.project_id),
      sessions = this.sessions(p, kind, id);
    invariant(
      !state.deleted_at && !parent.deleted_at,
      410,
      "PANEL_RESOURCE_DELETED",
      "此对象已永久删除",
    );
    const version = sha256(
      JSON.stringify([
        kind,
        id,
        state.version,
        parent.version,
        sessions.map((s) => [s.id, this.state(p, "session", s.id).version]),
      ]),
    );
    return {
      ...resource,
      kind,
      version,
      archived: Boolean(state.archived_at || parent.archived_at),
      parentArchived: kind === "session" && Boolean(parent.archived_at),
      sessionCount: sessions.length,
      readOnly: true,
    };
  }
  list(p: Principal, input: Record<string, unknown>) {
    const kind = input.kind === "project" ? "project" : "session",
      offset = input.offset === undefined ? 0 : Number(input.offset),
      limit = 20;
    invariant(
      input.kind === undefined ||
        input.kind === "project" ||
        input.kind === "session",
      400,
      "INVALID_ARCHIVE_KIND",
      "归档类型无效",
    );
    invariant(
      Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000,
      400,
      "INVALID_OFFSET",
      "分页位置无效",
    );
    const table =
        kind === "project"
          ? "projects r"
          : "logical_sessions r JOIN projects p ON p.project_id=r.project_id",
      id = kind === "project" ? "r.project_id" : "r.logical_session_id",
      name = kind === "project" ? "r.alias" : "r.title";
    const where = [
      "r.workspace_id=?",
      "(a.archived_at IS NOT NULL OR a.deleted_at IS NOT NULL" +
        (kind === "session"
          ? " OR EXISTS(SELECT 1 FROM panel_resource_states pa WHERE pa.workspace_id=r.workspace_id AND pa.kind='project' AND pa.resource_id=r.project_id AND pa.archived_at IS NOT NULL)"
          : "") +
        ")",
    ];
    if (kind === "session")
      where.push(
        "(a.deleted_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM panel_resource_states pa WHERE pa.workspace_id=r.workspace_id AND pa.kind='project' AND pa.resource_id=r.project_id AND pa.deleted_at IS NOT NULL))",
      );
    const values: (string | number)[] = [p.workspaceId];
    if (input.q) {
      where.push(`instr(lower(${name}),lower(?))>0`);
      values.push(String(input.q).slice(0, 200));
    }
    if (kind === "session" && input.projectId) {
      where.push("r.project_id=?");
      values.push(String(input.projectId));
    }
    if (input.machineId) {
      where.push("r.machine_id=?");
      values.push(String(input.machineId));
    }
    const from = `FROM ${table} JOIN machines m ON m.machine_id=r.machine_id LEFT JOIN panel_resource_states a ON a.workspace_id=r.workspace_id AND a.kind='${kind}' AND a.resource_id=${id} WHERE ${where.join(" AND ")}`;
    const total = this.db.get<{ n: number }>(
      `SELECT count(*) AS n ${from}`,
      ...values,
    )!.n;
    const items = this.db.all(
      `SELECT ${id} AS id,${name} AS name,'${kind}' AS kind,${kind === "project" ? "r" : "p"}.provider,m.name AS host,r.machine_id AS "machineId",a.archived_at AS "archivedAt",a.deleted_at AS "deletedAt",a.cleanup_state AS "cleanupState" ${from} ORDER BY ${name},${id} LIMIT ? OFFSET ?`,
      ...values,
      limit,
      offset,
    );
    return {
      items,
      total,
      nextOffset: offset + limit < total ? offset + limit : null,
    };
  }
  mutate(
    p: Principal,
    kind: ResourceKind,
    id: string,
    action: "archive" | "restore" | "delete",
    input: Record<string, unknown>,
  ) {
    invariant(
      typeof input.requestId === "string" &&
        input.requestId.length >= 16 &&
        input.requestId.length <= 100,
      400,
      "INVALID_REQUEST_ID",
      "请求标识无效",
    );
    const fingerprint = sha256(
      JSON.stringify([
        p.workspaceId,
        kind,
        id,
        action,
        input.version,
        input.name,
      ]),
    );
    const existing = this.db.get<{ fingerprint: string; result_json: string }>(
      "SELECT * FROM panel_archive_requests WHERE user_id=? AND request_id=?",
      p.userId,
      input.requestId,
    );
    if (existing) {
      invariant(
        existing.fingerprint === fingerprint,
        409,
        "REQUEST_CONFLICT",
        "此请求标识已用于其他操作",
      );
      return JSON.parse(existing.result_json);
    }
    return this.totp.verified(p, input.code, () => {
      const view = this.preview(p, kind, id);
      invariant(
        view.version === input.version,
        409,
        "ARCHIVE_VERSION_CONFLICT",
        "对象状态已变化，请刷新后重试",
      );
      invariant(
        action === "archive" ? !view.archived : view.archived,
        409,
        "ARCHIVE_STATE_CONFLICT",
        action === "archive" ? "此对象已归档" : "请先归档此对象",
      );
      invariant(
        action !== "restore" || !view.parentArchived,
        409,
        "PARENT_ARCHIVED",
        "请先恢复所属项目",
      );
      const sessions = this.sessions(p, kind, id);
      if (action !== "restore")
        invariant(
          !this.db.get(
            `SELECT 1 FROM project_turn_reservations WHERE project_id=? ${kind === "session" ? "AND logical_session_id=?" : ""} LIMIT 1`,
            view.project_id,
            ...(kind === "session" ? [id] : []),
          ),
          409,
          "ARCHIVE_BUSY",
          "项目仍有执行占用或待核验结果",
        );
      if (action !== "restore")
        for (const session of sessions) {
          invariant(
            !session.active_turn_id &&
              !["running", "awaiting_approval", "unknown"].includes(
                session.execution_state,
              ) &&
              session.reachability === "live",
            409,
            "ARCHIVE_BUSY",
            "会话正在运行、等待确认或状态不明确，请稍后重试",
          );
          invariant(
            !this.db.get(
              `SELECT 1 FROM commands c JOIN command_projection cp ON cp.command_id=c.command_id WHERE c.logical_session_id=? AND cp.state IN ('accepted','dispatching','unknown') LIMIT 1`,
              session.id,
            ) &&
              !this.db.get(
                "SELECT 1 FROM turn_queue WHERE logical_session_id=? AND state IN ('queued','dispatching') LIMIT 1",
                session.id,
              ),
            409,
            "ARCHIVE_BUSY",
            "仍有未完成或排队命令",
          );
        }
      if (action !== "restore")
        invariant(
          !this.db.get(
            `SELECT 1 FROM scheduled_runs r JOIN scheduled_tasks t ON t.task_id=r.task_id WHERE t.workspace_id=? AND ${kind === "project" ? "t.project_id" : "t.destination_session_id"}=? AND r.status IN ('pending','running','dispatching') LIMIT 1`,
            p.workspaceId,
            id,
          ),
          409,
          "ARCHIVE_BUSY",
          "仍有待执行的定时任务",
        );
      if (action === "delete")
        invariant(
          input.name === view.name,
          400,
          "DELETE_NAME_MISMATCH",
          "请输入完整名称确认删除",
        );
      const at = new Date().toISOString();
      const write = (k: ResourceKind, rid: string) =>
        this.db.run(
          `INSERT INTO panel_resource_states(workspace_id,kind,resource_id,archived_at,deleted_at,actor_user_id,version,cleanup_state,updated_at) VALUES(?,?,?,?,?,?,1,?,?) ON CONFLICT(workspace_id,kind,resource_id) DO UPDATE SET archived_at=excluded.archived_at,deleted_at=excluded.deleted_at,actor_user_id=excluded.actor_user_id,version=panel_resource_states.version+1,cleanup_state=excluded.cleanup_state,updated_at=excluded.updated_at`,
          p.workspaceId,
          k,
          rid,
          action === "restore" ? null : at,
          action === "delete" ? at : null,
          p.userId,
          action === "delete" ? "pending" : "none",
          at,
        );
      write(kind, id);
      if (action === "delete" && kind === "project")
        for (const session of sessions) write("session", session.id);
      if (action !== "restore")
        this.db.run(
          `UPDATE scheduled_tasks SET enabled=0,next_at=NULL,updated_at=? WHERE workspace_id=? AND ${kind === "project" ? "project_id" : "destination_session_id"}=?`,
          at,
          p.workspaceId,
          id,
        );
      this.db.audit({
        workspaceId: p.workspaceId,
        actorUserId: p.userId,
        actorClientSessionId: p.clientSessionId,
        action: `panel.${kind}.${action}`,
        metadata: { resourceId: id, sessionCount: sessions.length },
      });
      const result = {
        ok: true,
        cleanupState: action === "delete" ? "pending" : "none",
      };
      this.db.run(
        "INSERT INTO panel_archive_requests VALUES(?,?,?,?)",
        p.userId,
        input.requestId as string,
        fingerprint,
        JSON.stringify(result),
      );
      return result;
    });
  }
  cleanup() {
    const pending = this.db.all<{
      workspace_id: string;
      resource_id: string;
      actor_user_id: string;
    }>(
      "SELECT * FROM panel_resource_states WHERE kind='session' AND cleanup_state='pending' ORDER BY updated_at,resource_id LIMIT 20",
    );
    for (const row of pending)
      try {
        this.db.transaction(() => {
          if (
            !this.db.get(
              "SELECT 1 FROM panel_resource_states WHERE workspace_id=? AND kind='session' AND resource_id=? AND cleanup_state='pending'",
              row.workspace_id,
              row.resource_id,
            )
          )
            return;
          const p = {
            workspaceId: row.workspace_id,
            userId: row.actor_user_id,
            clientSessionId: this.db.get<{ client_session_id: string }>(
              "SELECT client_session_id FROM client_sessions WHERE user_id=? LIMIT 1",
              row.actor_user_id,
            )!.client_session_id,
            email: "",
            csrfHash: "",
            expiresAt: "",
          };
          this.db.run(
            "DELETE FROM cloud_image_refs WHERE owner_type='event' AND owner_id IN (SELECT payload_ref FROM durable_events WHERE logical_session_id=?)",
            row.resource_id,
          );
          this.coordination.deleteSessionContent(p, row.resource_id, true);
          this.db.run(
            "UPDATE command_lifecycle SET detail_json=NULL WHERE command_id IN (SELECT command_id FROM commands WHERE logical_session_id=?)",
            row.resource_id,
          );
          this.db.run(
            "UPDATE dispatch_attempt_lifecycle SET detail_json=NULL WHERE dispatch_attempt_id IN (SELECT dispatch_attempt_id FROM dispatch_attempts WHERE command_id IN (SELECT command_id FROM commands WHERE logical_session_id=?))",
            row.resource_id,
          );
          this.db.run(
            "UPDATE scheduled_tasks SET prompt='',title='Deleted',enabled=0,next_at=NULL WHERE workspace_id=? AND destination_session_id=?",
            row.workspace_id,
            row.resource_id,
          );
          this.db.run(
            "UPDATE panel_voice_todos SET intent='' WHERE session_id=?",
            row.resource_id,
          );
          this.db.run(
            "UPDATE panel_voice_task_records SET original_intent='',dispatch_prompt='',result_json='{}',result_payload_ref=NULL WHERE session_id=?",
            row.resource_id,
          );
          this.db.run(
            "UPDATE scheduled_runs SET detail=NULL WHERE session_id=?",
            row.resource_id,
          );
          this.db.run(
            "DELETE FROM cloud_image_refs WHERE (owner_type='event' AND owner_id IN (SELECT event_id FROM durable_events WHERE logical_session_id=?)) OR (owner_type='command' AND owner_id IN (SELECT command_id FROM commands WHERE logical_session_id=?))",
            row.resource_id,
            row.resource_id,
          );
          this.db.run(
            "UPDATE cloud_images SET data_url=NULL,deleted_at=? WHERE machine_id IN (SELECT machine_id FROM logical_sessions WHERE logical_session_id=?) AND NOT EXISTS(SELECT 1 FROM cloud_image_refs r WHERE r.machine_id=cloud_images.machine_id AND r.image_hash=cloud_images.image_hash)",
            new Date().toISOString(),
            row.resource_id,
          );
          this.db.run(
            "UPDATE panel_resource_states SET cleanup_state='complete' WHERE workspace_id=? AND kind='session' AND resource_id=?",
            row.workspace_id,
            row.resource_id,
          );
        });
      } catch {
        // Move failed work behind other pending rows; a poisoned batch must not starve cleanup.
        this.db.run(
          "UPDATE panel_resource_states SET updated_at=? WHERE workspace_id=? AND kind='session' AND resource_id=?",
          new Date().toISOString(),
          row.workspace_id,
          row.resource_id,
        );
      }
    this.db.run(
      `UPDATE scheduled_tasks SET prompt='',title='Deleted',enabled=0,next_at=NULL WHERE EXISTS(SELECT 1 FROM panel_resource_states a WHERE a.workspace_id=scheduled_tasks.workspace_id AND a.kind='project' AND a.resource_id=scheduled_tasks.project_id AND a.deleted_at IS NOT NULL)`,
    );
    this.db.run(
      `UPDATE panel_resource_states SET cleanup_state='complete' WHERE kind='project' AND cleanup_state='pending' AND NOT EXISTS(SELECT 1 FROM logical_sessions s JOIN panel_resource_states a ON a.resource_id=s.logical_session_id AND a.kind='session' AND a.workspace_id=s.workspace_id WHERE s.project_id=panel_resource_states.resource_id AND a.cleanup_state='pending')`,
    );
  }
}
