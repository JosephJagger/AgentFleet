import { lstat, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { flatUsage, type TokenCounts } from './acp-updates.js';
import { parseAntigravityCommands, type AntigravityCommand } from './antigravity-settings.js';
import type { TurnExtras } from './attachments.js';
import { AgentError } from './errors.js';
import { isRecord } from './util.js';

export interface AntigravityInitCapabilities {
  steer: boolean;
  supportsSilentResume: boolean;
  supportsClose: boolean;
  supportsEmbeddedContext: boolean;
  supportsAdditionalDirs: boolean;
  tierSupported: boolean;
  systemPromptAppendSupported: boolean;
  commands: AntigravityCommand[];
}

export function parseAntigravityInit(init: Record<string, unknown>, nativeVersion: string): AntigravityInitCapabilities {
  const capabilities = isRecord(init.agentCapabilities) ? init.agentCapabilities : {};
  const sessionCapabilities = isRecord(capabilities.sessionCapabilities) ? capabilities.sessionCapabilities : {};
  const promptCapabilities = isRecord(capabilities.promptCapabilities) ? capabilities.promptCapabilities : {};
  const extensionMeta = isRecord(capabilities._meta) ? capabilities._meta : {};
  const meta = isRecord(init._meta) ? init._meta : {};
  const agyExtension = isRecord(extensionMeta.antigravity) ? extensionMeta.antigravity : {};
  const agyVersion = /^1\.(\d+)\.\d+$/.exec(nativeVersion);
  return {
    steer: Boolean(agyVersion && Number(agyVersion[1]) >= 5),
    supportsSilentResume: isRecord(sessionCapabilities.resume),
    supportsClose: isRecord(sessionCapabilities.close),
    supportsEmbeddedContext: promptCapabilities.embeddedContext === true,
    supportsAdditionalDirs: isRecord(sessionCapabilities.additionalDirectories),
    tierSupported: agyExtension.tier === true,
    systemPromptAppendSupported: isRecord(agyExtension.systemPrompt) && agyExtension.systemPrompt.append === true,
    commands: parseAntigravityCommands(meta.availableCommands),
  };
}

export interface AntigravityUsageUpdate {
  contextWindowUsed?: number;
  contextWindowSize?: number;
  counts?: TokenCounts;
}

export function parseAntigravityUsageUpdate(update: Record<string, unknown>): AntigravityUsageUpdate {
  const used =
    Number.isSafeInteger(update.used) && Number(update.used) >= 0 ? Number(update.used) : undefined;
  const size =
    Number.isSafeInteger(update.size) && Number(update.size) > 0 && Number(update.size) <= 10_000_000
      ? Number(update.size)
      : undefined;
  const rawCounts = isRecord(update.usage) ? update.usage : update;
  const counts = flatUsage(rawCounts);
  return {
    ...(used !== undefined ? { contextWindowUsed: used } : {}),
    ...(size !== undefined ? { contextWindowSize: size } : {}),
    ...(counts ? { counts } : {}),
  };
}

export function parseAntigravitySessionInfoUpdate(update: Record<string, unknown>): string | undefined {
  const nested = isRecord(update.session_info_update) ? update.session_info_update : undefined;
  const rawTitle = typeof update.title === 'string' ? update.title : typeof nested?.title === 'string' ? nested.title : undefined;
  if (!rawTitle) return undefined;
  const clean = rawTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!clean) return undefined;
  return clean.slice(0, 200);
}

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.toml': 'application/toml',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const BINARY_OR_OPAQUE_EXTS = new Set(['.pdf', '.xlsx', '.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_EMBEDDED_FILE_BYTES = 128 * 1024;
const MAX_EMBEDDED_TOTAL_BYTES = 512 * 1024;
const MAX_RESOURCE_FILE_BYTES = 8 * 1024 * 1024;

export type AntigravityAttachmentBlock =
  | { type: 'resource'; resource: { uri: string; mimeType: string; text: string } }
  | { type: 'resource_link'; uri: string; name: string; mimeType: string; size: number };

/** Convert materialized attachments & referenced conversation files into bounded ACP blocks. */
export async function buildAntigravityAttachmentBlocks(
  extras: TurnExtras | undefined,
  supportsEmbeddedContext: boolean,
): Promise<{ blocks: AntigravityAttachmentBlock[]; stagedPathsNote?: string }> {
  const combined = [...(extras?.attachments ?? []), ...(extras?.referenceFiles ?? [])];
  if (!combined.length) return { blocks: [] };
  if (!supportsEmbeddedContext) {
    throw new AgentError('AGENT_FILE_UNSUPPORTED', '当前 Antigravity 未提供可用的文件上下文能力；附件未发送，请检查原生版本');
  }
  const seen = new Set<string>();
  const blocks: AntigravityAttachmentBlock[] = [];
  const noteLines: string[] = [];
  let embeddedTotal = 0;

  for (const entry of combined) {
    if (blocks.length >= 32) break;
    const absPath = resolve(entry.path);
    if (seen.has(absPath)) continue;
    seen.add(absPath);

    const fileStat = await lstat(absPath).catch(() => undefined);
    if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new AgentError('ATTACHMENT_INVALID', `附件文件不存在或类型无效：${entry.name}`);
    }
    if (fileStat.size > MAX_RESOURCE_FILE_BYTES) {
      throw new AgentError('ATTACHMENT_INVALID', `附件超出大小限制：${entry.name}`);
    }

    const ext = extname(entry.name || absPath).toLowerCase();
    const mimeType = MIME_BY_EXT[ext] ?? 'text/plain';
    const uri = pathToFileURL(absPath).href;
    noteLines.push(`- ${entry.name}: ${absPath}`);

    if (!BINARY_OR_OPAQUE_EXTS.has(ext) && fileStat.size <= MAX_EMBEDDED_FILE_BYTES && embeddedTotal + fileStat.size <= MAX_EMBEDDED_TOTAL_BYTES) {
      const bytes = await readFile(absPath);
      if (!bytes.includes(0)) {
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          embeddedTotal += bytes.byteLength;
          blocks.push({ type: 'resource', resource: { uri, mimeType, text } });
          continue;
        } catch {
          // Fall through to resource_link for non-UTF8 content.
        }
      }
    }

    blocks.push({
      type: 'resource_link',
      uri,
      name: entry.name.slice(0, 255),
      mimeType,
      size: fileStat.size,
    });
  }

  return {
    blocks,
    ...(noteLines.length ? { stagedPathsNote: `\n\n[Attached local files]\n${noteLines.join('\n')}` } : {}),
  };
}
