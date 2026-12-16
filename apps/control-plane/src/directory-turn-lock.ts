import { posix, win32 } from "node:path";
import type { ControlPlaneDatabase } from "./db.js";

type Project = { project_id: string; machine_id: string; canonical_root: string; platform: string; provider: string };
type Occupant = { project_id: string; logical_session_id: string; state: string };
type SessionOccupant = Occupant & { uncertain_provider: string | null };

function normalizeRoot(root: string, platform: string): string {
  return ["win32", "windows"].includes(platform)
    ? win32.normalize(root).replace(/[\\/]+$/u, "").toLowerCase()
    : posix.normalize(root).replace(/\/+$/u, "");
}

/** Agent reports realpath as canonical_root. Never merge distinct worktrees by repo_root. */
function directoryProjects(db: ControlPlaneDatabase, projectId: string) {
  const target = db.get<Project>(
    `SELECT p.project_id,p.machine_id,p.canonical_root,p.provider,m.platform FROM projects p JOIN machines m USING(machine_id) WHERE p.project_id=?`, projectId);
  if (!target) return { ids: [projectId], provider: undefined };
  const root = normalizeRoot(target.canonical_root, target.platform);
  const ids = db.all<{ project_id: string; canonical_root: string }>(
    "SELECT project_id,canonical_root FROM projects WHERE machine_id=?", target.machine_id)
    .filter(project => normalizeRoot(project.canonical_root, target.platform) === root).map(project => project.project_id);
  return { ids, provider: target.provider };
}

export function directoryProjectIds(db: ControlPlaneDatabase, projectId: string): string[] {
  return directoryProjects(db, projectId).ids;
}

function sessionOccupants(db: ControlPlaneDatabase, ids: string[]): SessionOccupant[] {
  // A reconnect can report old managed sessions as unknown after an app-server
  // epoch change. Without work tied to that session, uncertainty only applies
  // to its own provider. Reservations and voice ownership are checked separately.
  return db.all<SessionOccupant>(`SELECT s.project_id,s.logical_session_id,s.execution_state AS state,
    CASE WHEN s.managed=0 OR s.active_turn_id IS NOT NULL OR s.execution_state IN ('running','awaiting_approval')
      OR EXISTS(SELECT 1 FROM approvals a WHERE a.logical_session_id=s.logical_session_id AND a.state='pending')
      OR EXISTS(SELECT 1 FROM commands c JOIN command_projection cp USING(command_id)
        WHERE c.logical_session_id=s.logical_session_id AND c.content_epoch=s.content_epoch
          AND c.type IN ('turn.start','turn.queue','turn.compact','turn.review')
          AND cp.state IN ('accepted','dispatching','unknown'))
    THEN NULL ELSE p.provider END AS uncertain_provider
    FROM logical_sessions s JOIN projects p USING(project_id)
    WHERE s.project_id IN (${ids.map(() => '?').join(',')}) AND s.deleted_at IS NULL
      AND (s.active_turn_id IS NOT NULL OR s.execution_state IN ('running','awaiting_approval')
        OR (s.execution_state='unknown' AND (s.managed=1 OR s.reachability<>'unreachable')))
    ORDER BY s.logical_session_id`, ...ids);
}

function blockingSession(rows: SessionOccupant[], sessionId: string, provider: string | undefined) {
  let fallback: SessionOccupant | undefined;
  for (const row of rows) {
    if (row.logical_session_id === sessionId) continue;
    if (row.uncertain_provider === null) return row;
    // A directory-wide maintenance check has no originating session.
    if (!fallback && (!sessionId || row.uncertain_provider === provider)) fallback = row;
  }
  return fallback;
}

type DirectoryConflict = Occupant & { [key: string]: unknown };
type DirectoryVerdicts = { start: DirectoryConflict | undefined; directory: DirectoryConflict | undefined };

function voiceVerdicts(voices: Occupant[], sessionId: string): DirectoryVerdicts {
  return { directory: voices[0], start: voices.find(voice => !(voice.logical_session_id === sessionId && voice.state === "active")) };
}

/** Both directory verdicts (own active voice allowed / not allowed) from one pass. */
export function directoryTurnConflicts(db: ControlPlaneDatabase, projectId: string, sessionId: string): DirectoryVerdicts {
  const { ids, provider } = directoryProjects(db, projectId);
  const placeholders = ids.map(() => "?").join(",");
  const reservation = db.get<DirectoryConflict>(
    `SELECT * FROM project_turn_reservations WHERE project_id IN (${placeholders}) ORDER BY project_id LIMIT 1`, ...ids);
  if (reservation) return { start: reservation, directory: reservation };
  const running = blockingSession(sessionOccupants(db, ids), sessionId, provider);
  if (running) return { start: running, directory: running };
  return voiceVerdicts(db.all<Occupant>(`SELECT project_id,logical_session_id,state FROM voice_sessions
    WHERE project_id IN (${placeholders}) AND state<>'closed' ORDER BY project_id,logical_session_id`, ...ids), sessionId);
}

/** Called within the same BEGIN IMMEDIATE transaction that inserts a reservation. */
export function directoryTurnConflict(db: ControlPlaneDatabase, projectId: string, sessionId: string,
  allowOwnVoice = false): DirectoryConflict | undefined {
  return directoryTurnConflicts(db, projectId, sessionId)[allowOwnVoice ? "start" : "directory"];
}

export type DirectoryConflictReader = (projectId: string, sessionId: string) => ReturnType<typeof directoryTurnConflicts>;

/** A page-local read snapshot, never used by command admission or native execution. */
export function prefetchDirectoryTurnConflicts(db: ControlPlaneDatabase, workspaceId: string, projectIds: string[]): DirectoryConflictReader {
  const projects = new Map<string, Project>();
  const unique = [...new Set(projectIds)];
  for (let offset = 0; offset < unique.length; offset += 200) {
    const ids = unique.slice(offset, offset + 200);
    for (const row of db.all<Project>(
      `SELECT p.project_id,p.machine_id,p.canonical_root,p.provider,m.platform FROM projects p JOIN machines m USING(machine_id)
       WHERE p.machine_id IN (SELECT machine_id FROM projects WHERE workspace_id=? AND project_id IN (${ids.map(() => '?').join(',')}))`, workspaceId, ...ids)) projects.set(row.project_id, row);
  }
  const directoryKey = (row: Project) => JSON.stringify([row.machine_id, normalizeRoot(row.canonical_root, row.platform)]);
  const byDirectory = new Map<string, string[]>();
  for (const row of projects.values()) {
    const key = directoryKey(row);
    const ids = byDirectory.get(key) ?? [];
    ids.push(row.project_id);
    byDirectory.set(key, ids);
  }
  const wanted = new Map<string, string>();
  for (const id of unique) {
    const row = projects.get(id);
    if (row) wanted.set(id, directoryKey(row));
  }
  const included = new Set([...wanted.values()].flatMap(key => byDirectory.get(key) ?? []));
  const reservations = new Map<string, Occupant[]>(), running = new Map<string, SessionOccupant[]>(), voices = new Map<string, Occupant[]>();
  const add = <T extends Occupant>(target: Map<string, T[]>, rows: T[]) => {
    for (const row of rows) {
      const key = directoryKey(projects.get(row.project_id)!);
      const entries = target.get(key) ?? [];
      entries.push(row);
      target.set(key, entries);
    }
  };
  const ids = [...included].sort();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const part = ids.slice(offset, offset + 200), placeholders = part.map(() => '?').join(',');
    add(reservations, db.all<Occupant>(`SELECT project_id,logical_session_id,state FROM project_turn_reservations WHERE project_id IN (${placeholders}) ORDER BY project_id`, ...part));
    add(running, sessionOccupants(db, part));
    add(voices, db.all<Occupant>(`SELECT project_id,logical_session_id,state FROM voice_sessions
      WHERE project_id IN (${placeholders}) AND state<>'closed' ORDER BY project_id,logical_session_id`, ...part));
  }
  for (const rows of running.values()) rows.sort((a, b) => a.logical_session_id < b.logical_session_id ? -1 : a.logical_session_id > b.logical_session_id ? 1 : 0);
  return (projectId, sessionId) => {
    const key = wanted.get(projectId);
    if (!key) return directoryTurnConflicts(db, projectId, sessionId);
    const conflict = reservations.get(key)?.[0] ?? blockingSession(running.get(key) ?? [], sessionId, projects.get(projectId)!.provider);
    if (conflict) return { start: conflict, directory: conflict };
    return voiceVerdicts(voices.get(key) ?? [], sessionId);
  };
}
