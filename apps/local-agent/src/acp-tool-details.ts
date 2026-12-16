import { isRecord } from './util.js';

const cleanText = (v: unknown, max = 1000): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

/** Extract command text from snake/camel ACP inputs (`command`, `cmd`) or Antigravity `CommandLine`/`commandLine`. */
export function extractAcpCommand(rawInput: Record<string, unknown> | undefined): string | undefined {
  if (!rawInput) return undefined;
  for (const key of ['command', 'CommandLine', 'commandLine', 'command_line', 'cmd'] as const) {
    const value = cleanText(rawInput[key], 2000);
    if (value) return value;
  }
  return undefined;
}

/** Extract bounded unique file or directory paths touched by an ACP tool call. */
export function extractAcpPaths(toolCall: Record<string, unknown>, rawInput?: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  const add = (candidate: unknown): void => {
    if (seen.size >= 16) return;
    const value = cleanText(candidate, 1000);
    if (value) seen.add(value);
  };
  if (Array.isArray(toolCall.locations)) {
    for (const loc of toolCall.locations.slice(0, 32)) {
      if (typeof loc === 'string') add(loc);
      else if (isRecord(loc)) add(loc.path ?? loc.uri);
    }
  }
  if (Array.isArray(toolCall.content)) {
    for (const block of toolCall.content.slice(0, 32)) {
      if (isRecord(block) && block.type === 'diff') add(block.path);
    }
  }
  if (rawInput) {
    for (const key of ['Path', 'path', 'file_path', 'TargetFile', 'DirectoryPath', 'SearchPath'] as const) {
      add(rawInput[key]);
    }
    if (Array.isArray(rawInput.paths)) {
      for (const entry of rawInput.paths.slice(0, 16)) add(entry);
    }
  }
  return [...seen];
}

/** Build a bounded unified diff preview for edit/write approvals without exposing raw tool envelopes. */
export function extractAcpDiffPreview(toolCall: Record<string, unknown>, rawInput?: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  if (Array.isArray(toolCall.content)) {
    for (const block of toolCall.content.slice(0, 8)) {
      if (!isRecord(block) || block.type !== 'diff' || typeof block.path !== 'string') continue;
      if (typeof block.diff === 'string' && block.diff.trim()) {
        parts.push(block.diff.trim());
      } else {
        const oldText = typeof block.oldText === 'string' ? block.oldText : '';
        const newText = typeof block.newText === 'string' ? block.newText : '';
        parts.push(
          `--- ${block.path}\n+++ ${block.path}\n` +
            oldText.split('\n').map(line => `-${line}`).join('\n') +
            '\n' +
            newText.split('\n').map(line => `+${line}`).join('\n'),
        );
      }
    }
  }
  if (!parts.length && rawInput) {
    const file = cleanText(rawInput.Path ?? rawInput.TargetFile ?? rawInput.path ?? rawInput.file_path, 500);
    const target = typeof rawInput.Target === 'string' ? rawInput.Target : typeof rawInput.TargetContent === 'string' ? rawInput.TargetContent : undefined;
    const replacement = typeof rawInput.Replacement === 'string' ? rawInput.Replacement : typeof rawInput.ReplacementContent === 'string' ? rawInput.ReplacementContent : undefined;
    if (file && (target !== undefined || replacement !== undefined)) {
      parts.push(
        `--- ${file}\n+++ ${file}` +
          (target ? '\n' + target.split('\n').slice(0, 20).map(l => `-${l}`).join('\n') : '') +
          (replacement ? '\n' + replacement.split('\n').slice(0, 20).map(l => `+${l}`).join('\n') : ''),
      );
    }
  }
  if (!parts.length) return undefined;
  return parts.join('\n\n').slice(0, 4000);
}

/** Build structured ApprovalRecord.params fields consumed by the web ApprovalCard and timeline. */
export function buildAcpApprovalAction(
  kind: 'permission' | 'plan',
  params: Record<string, unknown>,
  options: { cwd?: string } = {},
): Record<string, unknown> {
  const toolCall = isRecord(params.toolCall) ? params.toolCall : {};
  const rawInput = isRecord(toolCall.rawInput) ? toolCall.rawInput : isRecord(toolCall.input) ? toolCall.input : undefined;
  const command = kind === 'permission' ? extractAcpCommand(rawInput) : undefined;
  const paths = kind === 'permission' ? extractAcpPaths(toolCall, rawInput) : [];
  const diffPreview = kind === 'permission' ? extractAcpDiffPreview(toolCall, rawInput) : undefined;
  const cwd = cleanText(rawInput?.Cwd ?? rawInput?.cwd ?? options.cwd, 500);

  let reason: string | undefined;
  if (kind === 'plan') {
    reason =
      cleanText(params.title, 500) ??
      cleanText(params.description, 500) ??
      (Array.isArray(params.entries) && isRecord(params.entries[0]) ? cleanText(params.entries[0].content ?? params.entries[0].title, 500) : undefined) ??
      'Plan approval requested';
  } else {
    const title = cleanText(toolCall.title, 500);
    const summary = cleanText(rawInput?.toolSummary, 500);
    const toolName = cleanText(toolCall.name, 120);
    reason =
      title ??
      summary ??
      (command ? `执行命令：${command.slice(0, 160)}` : paths.length ? `访问文件：${paths[0]}` : toolName ? `调用工具：${toolName}` : '需要确认原生工具操作');
  }

  return {
    reason,
    ...(cwd ? { cwd } : {}),
    ...(command ? { command } : {}),
    ...(paths.length ? { paths } : {}),
    ...(diffPreview ? { additionalPermissions: diffPreview } : {}),
  };
}
