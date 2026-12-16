import { lstat, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { verifyProjectIdentity } from './projects.js';
import type { ProjectRecord } from './types.js';
import { isPathInside, isRecord } from './util.js';
import { worktrees } from './worktrees.js';

const fileTools = new Set(['edit_file', 'write_file']);
const protectedEntry = /^(?:\.git|\.private|\.agentfleets?|\.ssh|\.aws|\.codex|\.env(?:\..*)?|auth\.json|credentials(?:\..*)?)$/i;
const privateEntry = /^(?:\.config|\.gemini|\.gnupg|\.kube|\.netrc|\.npmrc|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:key|pem|p12|pfx))$/i;
const readPathFields = ['Path', 'path', 'file_path', 'filePath', 'FilePath', 'TargetFile'];
const readInputFields = new Set([...readPathFields, 'startLine', 'endLine', 'StartLine', 'EndLine', 'start_line', 'end_line', 'offset', 'limit']);

/** Read the complete native edit target list, independent of the clipped display preview. */
export function antigravityEditTargets(tool: Record<string, unknown>, cwd: string) {
  const knownTool = typeof tool.name === 'string' && fileTools.has(tool.name);
  const isEdit = tool.kind === 'edit'
    ? tool.name === undefined || knownTool
    : knownTool && (tool.kind === 'other' || tool.kind === undefined);
  if (!isEdit || !Array.isArray(tool.content) || tool.content.length > 16) return;

  const destination = (value: unknown) =>
    typeof value === 'string' && value.length <= 1000 && value.trim() === value && value && !/[\u0000-\u001f\u007f]/.test(value) && !value.split(sep).includes('..')
      ? resolve(cwd, value)
      : undefined;
  const targets = new Set<string>();
  let canCreate = tool.name === 'write_file';
  for (const block of tool.content) {
    if (!isRecord(block)) return;
    if (block.type === 'content') continue;
    if (block.type !== 'diff' || typeof block.newText !== 'string' ||
        typeof block.path !== 'string' || !isAbsolute(block.path)) return;
    const target = destination(block.path);
    if (!target) return;
    canCreate &&= block.oldText === undefined || block.oldText === null;
    targets.add(target);
  }
  if (!targets.size) return;

  const matches = (path: unknown) => targets.has(destination(path) ?? '');
  if (tool.locations !== undefined && (!Array.isArray(tool.locations) || tool.locations.length > 32 ||
      !tool.locations.every(location => isRecord(location) && !('uri' in location) && matches(location.path)))) return;

  for (const input of [tool.rawInput, tool.input]) {
    if (input === undefined || input === null) continue;
    if (!isRecord(input)) return;
    for (const key of ['cwd', 'Cwd']) {
      if (input[key] !== undefined && destination(input[key]) !== cwd) return;
    }
    for (const key of ['path', 'Path', 'file_path', 'filePath', 'TargetFile', 'FilePath']) {
      if (input[key] !== undefined && !matches(input[key])) return;
    }
    if (input.paths !== undefined && (!Array.isArray(input.paths) || input.paths.length > 16 ||
        !input.paths.every(matches))) return;
  }
  return { paths: [...targets], canCreate };
}

export type AntigravityEditTargets = NonNullable<ReturnType<typeof antigravityEditTargets>>;

export interface AntigravityEditScope {
  root: string;
  device: string;
  inode: string;
  branch?: string;
  missing: string[];
}

/** Confirm the file targets and pin the directory and branch for delivery after the countdown. */
export async function verifyAntigravityEditTargets(
  project: ProjectRecord | undefined, edit: AntigravityEditTargets, expected?: AntigravityEditScope,
): Promise<AntigravityEditScope | undefined> {
  const { paths, canCreate } = edit;
  if (!project || project.provider !== 'antigravity' || !paths.length || !isAbsolute(project.root)) return;
  try {
    await verifyProjectIdentity(project);
    const scope: Omit<AntigravityEditScope, 'missing'> | undefined = paths.every(target => ordinaryPath(project.root, target))
      ? { root: project.root, device: project.device, inode: project.inode }
      : await linkedEditScope(project.root, paths);
    if (!scope || expected && (scope.root !== expected.root || scope.branch !== expected.branch ||
        scope.device !== expected.device || scope.inode !== expected.inode)) return;
    const linked = scope.root !== project.root;
    const missing: string[] = [];
    for (const target of paths) {
      const path = relative(scope.root, target);
      const tracked = linked && await worktrees.isTrackedFile(scope.root, path);
      const canCreateInBranch = linked && !tracked && canCreate && await worktrees.canCreateFile(scope.root, path);
      const info = await optionalStat(target);
      if (info && (!info.isFile() || info.nlink !== 1)) return;
      if (!info) missing.push(target);
      if (!await verifyParent(dirname(target), scope.root, canCreate && !info)) return;
      if (linked && (info ? !tracked : !canCreateInBranch)) return;
    }
    if (expected && (expected.missing.length !== missing.length ||
        !expected.missing.every((target, index) => target === missing[index]))) return;
    return { ...scope, missing };
  } catch {
    return;
  }
}

function optionalStat(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

async function verifyParent(parent: string, root: string, canCreate: boolean): Promise<boolean> {
  const info = await optionalStat(parent);
  if (info) return info.isDirectory() && await realpath(parent) === parent;
  return canCreate && parent !== root && isPathInside(root, parent) && await verifyParent(dirname(parent), root, true);
}

async function linkedEditScope(projectRoot: string, targets: string[]): Promise<Omit<AntigravityEditScope, 'missing'> | undefined> {
  if (targets.some(target => isPathInside(projectRoot, target) || protectedPath(target))) return;
  const registered = await worktrees.registered(projectRoot);
  if (!registered.some(tree => tree.path === projectRoot)) return;
  const tree = registered.slice(1).find(tree => targets.every(target => ordinaryPath(tree.path, target)));
  if (!tree?.branch || tree.branch === 'main' || tree.branch === 'master') return;

  const [source, destination, info] = await Promise.all([
    worktrees.repository(projectRoot, { allowLinked: true }),
    worktrees.repository(tree.path, { allowLinked: true }),
    stat(tree.path),
  ]);
  if (source.gitCommonDir !== destination.gitCommonDir || destination.current !== tree.branch || !info.isDirectory()) return;
  return { root: tree.path, branch: tree.branch, device: String(info.dev), inode: String(info.ino) };
}

/** A native read may describe its path twice. Require both representations to agree. */
export function antigravityReadTarget(tool: Record<string, unknown>, cwd: string): string | undefined {
  if (tool.name !== 'read_file' || tool.kind !== 'read') return;
  if (tool.content !== undefined && (!Array.isArray(tool.content) || tool.content.length > 16 ||
      !tool.content.every(block => isRecord(block) && block.type === 'content'))) return;

  const values: unknown[] = [];
  if (tool.locations !== undefined) {
    if (!Array.isArray(tool.locations) || tool.locations.length > 1 ||
        !tool.locations.every(location => isRecord(location) && !('uri' in location))) return;
    values.push(...tool.locations.map(location => location.path));
  }
  for (const input of [tool.rawInput, tool.input]) {
    if (input === undefined || input === null) continue;
    if (!isRecord(input) || Object.keys(input).some(key => !readInputFields.has(key))) return;
    values.push(...readPathFields.filter(key => key in input).map(key => input[key]));
  }
  const targets = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || !value || value.length > 1000 || value.trim() !== value ||
        /[\u0000-\u001f\u007f]/.test(value)) return;
    // Reject interior traversal, which may resolve differently through a symlink.
    const path = value.replace(/^(?:\.\.\/)+/, '');
    if (path.split(sep).includes('..')) return;
    targets.add(resolve(cwd, value));
  }
  return targets.size === 1 ? targets.values().next().value : undefined;
}

function protectedPath(path: string): boolean {
  return path.split(sep).some(part => protectedEntry.test(part) || privateEntry.test(part));
}

function ordinaryPath(root: string, target: string): boolean {
  return target !== root && isPathInside(root, target) && !protectedPath(relative(root, target));
}

/** For a linked worktree, restrict reads to its tracked files in the same Git repository. */
export async function verifyAntigravityReadTarget(project: ProjectRecord | undefined, target: string): Promise<boolean> {
  if (!project || project.provider !== 'antigravity' || !isAbsolute(project.root)) return false;
  try {
    await verifyProjectIdentity(project);
    if (isPathInside(project.root, target)) {
      if (!ordinaryPath(project.root, target)) return false;
    } else {
      if (protectedPath(target)) return false;
      const registered = await worktrees.registered(project.root);
      if (!registered.some(tree => tree.path === project.root)) return false;
      const tree = registered.filter(tree => ordinaryPath(tree.path, target))
        .sort((a, b) => b.path.length - a.path.length)[0];
      if (!tree || !await worktrees.isTrackedFile(tree.path, relative(tree.path, target))) return false;
    }
    if (await realpath(dirname(target)) !== dirname(target)) return false;
    const info = await lstat(target);
    return info.isFile() && info.nlink === 1;
  } catch {
    return false;
  }
}
