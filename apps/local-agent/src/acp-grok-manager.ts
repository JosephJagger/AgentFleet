import { blake3 } from '@noble/hashes/blake3.js';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { AcpConnection } from './acp-connection.js';
import { AgentError } from './errors.js';
import { grokLiveOperation, grokResult, parseGrokOperation, type GrokOperationResult } from './grok-operations.js';
import type { ProjectRecord } from './types.js';
import { isRecord } from './util.js';

export interface GrokManagerSession {
  id: string;
  nativeId: string;
  cwd: string;
  connection: AcpConnection;
  turnId?: string;
  lost: boolean;
}

/** Execute validated native Grok management RPCs on an already-opened owned session. */
export async function executeGrokManagement(
  session: GrokManagerSession,
  project: ProjectRecord,
  value: unknown,
  grokMemoryPreviews: Map<string, { hash: string; expires: number }>,
): Promise<GrokOperationResult> {
  const { request, spec } = (() => {
    const parsed = parseGrokOperation(value);
    return { request: parsed, spec: undefined as unknown };
  })();
  void spec;
  const { grokOperations } = await import('./grok-operations.js');
  const opSpec = grokOperations[request.operation];
  const sessionId = session.nativeId;
  const call = async (method: string, args: Record<string, unknown>) => {
    try {
      return await session.connection.call('_x.ai/' + method, args, opSpec.write ? 120000 : 30000);
    } catch (error) {
      if (error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR' && /\(-3260[12]\)/.test(error.message)) {
        throw new AgentError('GROK_OPERATION_REJECTED', 'Installed Grok does not support this method or parameter format; no retry was sent');
      }
      if (!opSpec.write || method !== opSpec.method) {
        throw new AgentError('GROK_READ_UNAVAILABLE', 'Native inspection failed before sending any mutation; retry the read when the host is available');
      }
      throw error;
    }
  };
  const unwrap = (v: unknown) => (isRecord(v) && 'result' in v ? v.result : v);
  if (opSpec.write && !grokLiveOperation(request.operation)) {
    const tasks = unwrap(await call('task/list', { sessionId }));
    const children = unwrap(await call('subagent/list_running', { sessionId }));
    if (!isRecord(tasks) || !Array.isArray(tasks.tasks) || !isRecord(children) || !Array.isArray(children.subagents)) {
      throw new AgentError('GROK_READ_UNAVAILABLE', 'Cannot confirm native background activity');
    }
    if (tasks.tasks.some(task => !isRecord(task) || task.completed !== true) || children.subagents.length) {
      throw new AgentError('HOST_BUSY', 'Native background tasks or subagents are still active; no change was sent');
    }
  }
  const args: Record<string, unknown> = { sessionId, ...request.arguments };
  if (request.operation === 'worktrees.list') {
    delete args.sessionId;
    args.repo = session.cwd;
    args.include_all = false;
  }
  if (request.operation === 'commands.list' || request.operation === 'skills.list') args.cwd = session.cwd;
  if (request.operation === 'history.list') {
    delete args.sessionId;
    args.cwd = session.cwd;
    args.filter_session_id = sessionId;
  }
  if (request.operation === 'memory.flush' || request.operation === 'memory.dream') {
    delete args.sessionId;
    args.session_id = sessionId;
  }
  if (request.operation === 'mcp.list') args.cache = true;
  if (request.operation === 'mcp.authStatus') {
    delete args.sessionId;
    args.session_id = sessionId;
  }
  if (request.operation === 'subagent.get') {
    const data = unwrap(await call(opSpec.method, { subagentId: args.subagentId, block: false, timeoutMs: 0 }));
    if (!isRecord(data) || !isRecord(data.snapshot) || data.snapshot.parentSessionId !== sessionId || data.snapshot.subagentId !== args.subagentId) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Subagent is not owned by this parent');
    }
    return grokResult(request.operation, data);
  }
  if (request.operation === 'skills.config') args.cwd = session.cwd;
  if (request.operation === 'skills.enable' || request.operation === 'skills.disable') {
    const listing = unwrap(await call('skills/list', { sessionId, cwd: session.cwd }));
    if (!isRecord(listing) || !Array.isArray(listing.skills) || !listing.skills.some(v => isRecord(v) && v.name === args.skillName)) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Skill is no longer listed in this workspace');
    }
    args.name = args.skillName;
    delete args.skillName;
    delete args.sessionId;
    args.cwd = session.cwd;
    args.enabled = request.operation === 'skills.enable';
  }
  if (['mcp.enable', 'mcp.disable', 'mcp.tool.enable', 'mcp.tool.disable'].includes(request.operation)) {
    const listing = unwrap(await call('mcp/list', { sessionId, cache: true }));
    const server = isRecord(listing) && Array.isArray(listing.servers) ? listing.servers.find(v => isRecord(v) && v.name === args.serverName) : undefined;
    if (!isRecord(server)) throw new AgentError('GROK_TARGET_CHANGED', 'MCP server is no longer listed');
    if (args.toolName) {
      const state = isRecord(server.session) ? server.session : {};
      if (!Array.isArray(state.tools) || !state.tools.some(v => isRecord(v) && v.name === args.toolName)) {
        throw new AgentError('GROK_TARGET_CHANGED', 'MCP tool is no longer listed');
      }
      args.tool_name = args.toolName;
      delete args.toolName;
    }
    args.session_id = sessionId;
    delete args.sessionId;
    args.server_name = args.serverName;
    delete args.serverName;
    args.enabled = request.operation.endsWith('.enable');
  }
  if (request.operation === 'git.stage' || request.operation === 'git.unstage') {
    const entry = await lstat(resolve(session.cwd, String(args.filePath))).catch(() => undefined);
    if (entry?.isDirectory()) throw new AgentError('GROK_TARGET_CHANGED', 'Select one file, not a directory');
    args.gitRoot = session.cwd;
    args.paths = [args.filePath];
    delete args.filePath;
  }
  if (request.operation === 'files.list' || request.operation === 'files.read') {
    const root = await realpath(session.cwd);
    const target = await realpath(resolve(root, String(args.filePath)));
    const relPath = relative(root, target);
    if (relPath === '..' || relPath.startsWith('../') || relPath.startsWith('..\\') || isAbsolute(relPath)) {
      throw new AgentError('GROK_TARGET_CHANGED', 'File is outside this session workspace');
    }
    args.path = target;
    delete args.filePath;
    if (request.operation === 'files.list') {
      args.depth = 1;
      args.limit = 50;
      args.followSymlinks = false;
      args.respectGitIgnore = true;
    } else {
      args.maxBytes = 4000;
      args.length = 4000;
    }
  }
  if (request.operation === 'git.commit') {
    args.amend = false;
    args.push = false;
    args.sync = false;
    args.signoff = false;
  }
  if (request.operation === 'worktrees.diff' || request.operation === 'worktrees.apply') {
    const records = unwrap(await call('git/worktree/list', { repo: project.root, include_all: false }));
    const row = Array.isArray(records) ? records.find(r => isRecord(r) && r.path === args.worktreePath && r.session_id === sessionId) : undefined;
    if (!isRecord(row) || typeof row.source_repo !== 'string') throw new AgentError('GROK_TARGET_CHANGED', 'Worktree is not registered to this session');
    const canonical = await Promise.all([realpath(project.root), realpath(row.source_repo), realpath(String(args.worktreePath))]).catch(() => undefined);
    if (!canonical || canonical[1] !== canonical[0] || canonical[2] === canonical[0] || canonical[2] !== args.worktreePath) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Worktree source or path changed');
    }
    if (request.operation === 'worktrees.apply') args.mode = 'merge';
    else {
      args.gitRoot = canonical[2];
      delete args.worktreePath;
    }
  }
  if (request.operation === 'git.status') {
    args.includeUntracked = true;
    args.includeStats = true;
    args.includePatches = false;
  }
  if (request.operation === 'git.diff' || request.operation === 'worktrees.diff') {
    args.from = 'HEAD';
    args.to = 'working';
    args.includePatch = true;
    args.includeContent = false;
    args.maxPatchBytes = 20000;
    args.maxPatchLines = 300;
  }
  if (request.operation === 'search.content') {
    args.cwd = session.cwd;
    args.isRegex = false;
    args.respectGitignore = true;
    args.maxFiles = 30;
    args.maxMatches = 100;
  }
  if (request.operation === 'session.rename') args.cwd = session.cwd;
  if (request.operation === 'worktrees.create') {
    args.sourcePath = session.cwd;
    args.worktreeType = 'git';
    args.copyMode = 'clean';
  }
  if (request.operation === 'session.fork') {
    delete args.sessionId;
    args.sourceSessionId = sessionId;
    args.sourceCwd = session.cwd;
    args.newCwd = session.cwd;
  }
  if (request.operation === 'memory.enable' || request.operation === 'memory.disable') args.enabled = request.operation === 'memory.enable';
  if (request.operation.startsWith('plugins.') && opSpec.write) {
    if (args.pluginId) {
      const list = unwrap(await call('plugins/list', { sessionId }));
      if (!isRecord(list) || !Array.isArray(list.plugins) || !list.plugins.some(p => isRecord(p) && p.id === args.pluginId)) {
        throw new AgentError('GROK_TARGET_CHANGED', 'Plugin is no longer listed');
      }
    }
    args.action = {
      type: request.operation.split('.')[1],
      ...(args.pluginId ? { plugin_id: args.pluginId } : {}),
      ...(args.source ? { source: args.source } : {}),
      ...(request.operation === 'plugins.uninstall' ? { confirmed: false } : {}),
    };
    delete args.pluginId;
    delete args.source;
  }
  if (request.operation.startsWith('hooks.') && opSpec.write) {
    if (args.hookName) {
      const list = unwrap(await call('hooks/list', { sessionId }));
      if (!isRecord(list) || !Array.isArray(list.hooks) || !list.hooks.some(p => isRecord(p) && p.name === args.hookName && p.pinned !== true)) {
        throw new AgentError('GROK_TARGET_CHANGED', 'Hook is no longer listed or is pinned by native policy');
      }
    }
    args.action = {
      type: request.operation.split('.')[1],
      ...(args.hookName ? { hook_name: args.hookName } : {}),
    };
    delete args.hookName;
  }
  if (request.operation === 'task.stop' || request.operation === 'subagent.stop') {
    const children = request.operation === 'subagent.stop';
    const listing = unwrap(await call(children ? 'subagent/list_running' : 'task/list', { sessionId }));
    const entries = isRecord(listing) ? listing[children ? 'subagents' : 'tasks'] : undefined;
    const target = request.arguments[children ? 'subagentId' : 'taskId'];
    if (
      !Array.isArray(entries) ||
      !entries.some(v => isRecord(v) && (v.subagentId ?? v.task_id ?? v.taskId ?? v.id) === target && (!children || v.parentSessionId === sessionId))
    ) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Task is no longer listed for this parent');
    }
    if (children) delete args.sessionId;
  }
  if (request.operation === 'memory.forget' || request.operation === 'memory.preview') {
    const listing = unwrap(await call('memory/list', { sessionId }));
    if (
      !isRecord(listing) ||
      !Array.isArray(listing.files) ||
      !listing.files.some(v => isRecord(v) && v.path === args.path && (request.operation === 'memory.preview' || v.generated !== true))
    ) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Memory note is no longer listed for this session');
    }
  }
  if (request.operation === 'memory.preview') {
    const preview = unwrap(await call('fs/read_file', { sessionId, path: args.path, maxBytes: 4000 }));
    if (
      !isRecord(preview) ||
      typeof preview.content !== 'string' ||
      preview.contentBase64 ||
      typeof preview.size !== 'number' ||
      Buffer.byteLength(preview.content) !== preview.size ||
      preview.size > 4000
    ) {
      throw new AgentError('GROK_MEMORY_PREVIEW_LIMIT', 'Only complete UTF-8 notes up to 4000 bytes can be previewed and deleted here');
    }
    const hash = Buffer.from(blake3(Buffer.from(preview.content))).toString('hex');
    if (grokMemoryPreviews.size >= 32) grokMemoryPreviews.clear();
    grokMemoryPreviews.set(session.id + '\0' + args.path, { hash, expires: Date.now() + 300000 });
    return grokResult(request.operation, { path: args.path, content: preview.content, expectedContentHash: hash });
  }
  if (request.operation === 'memory.forget') {
    const preview = grokMemoryPreviews.get(session.id + '\0' + args.path);
    if (!preview || preview.expires < Date.now() || preview.hash !== args.expectedContentHash) {
      throw new AgentError('GROK_MEMORY_PREVIEW_REQUIRED', 'Preview this exact note again before deleting');
    }
    grokMemoryPreviews.delete(session.id + '\0' + args.path);
  }
  if (request.operation === 'rewind.execute') {
    const points = unwrap(await call('rewind/points', { sessionId }));
    if (
      !isRecord(points) ||
      !Array.isArray(points.rewind_points) ||
      !points.rewind_points.some(p => isRecord(p) && p.prompt_index === args.targetPromptIndex && (args.mode === 'conversation_only' || p.has_file_changes === true))
    ) {
      throw new AgentError('GROK_TARGET_CHANGED', 'Checkpoint is unavailable for the selected rewind mode');
    }
    args.force = false;
  }
  try {
    return grokResult(request.operation, await call(opSpec.method, args));
  } catch (error) {
    if (error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR' && error.message.includes('(-32601)')) {
      throw new AgentError('GROK_OPERATION_UNAVAILABLE', 'Installed Grok does not expose this native operation');
    }
    throw error;
  }
}
