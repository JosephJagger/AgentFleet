import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ControlPlaneDatabase } from './db.js';
import type { Principal } from './auth.js';
import { invariant } from './errors.js';
import { futureIso, newId, nowIso, sha256, verifyEd25519 } from './crypto.js';
import { parseCodexCatalog } from './codex-settings.js';
import { isAcpProvider, supportsFileInput } from './provider-catalog.js';
import { validateAttachment } from './attachments.js';

export const FILE_CHUNK_BYTES = 1024 * 1024;
export const FILE_MAX_BYTES = 50 * FILE_CHUNK_BYTES;
export const FILE_BATCH_BYTES = 200 * FILE_CHUNK_BYTES;
const WORKSPACE_STAGING_BYTES = 500 * FILE_CHUNK_BYTES;
export interface FileReference { id: string; name: string; relativePath: string; mimeType: string; size: number; sha256: string }
interface UploadRow {
  upload_id: string; workspace_id: string; user_id: string; logical_session_id: string; machine_id: string;
  name: string; relative_path: string; mime_type: string; size_bytes: number; content_hash: string;
  received_bytes: number; state: string; expires_at: string;
}
function reference(row: UploadRow): FileReference {
  return { id: row.upload_id, name: row.name, relativePath: row.relative_path, mimeType: row.mime_type, size: row.size_bytes, sha256: row.content_hash };
}
export function supportsFileTransfers(version: string): boolean {
  const v = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  return !!v && (v[0]! > 0 || v[1]! > 30 || v[1] === 30 && v[2]! >= 177);
}
export function validateFileMetadata(value: unknown): Omit<FileReference, 'id'> {
  invariant(value && typeof value === 'object' && !Array.isArray(value), 400, 'FILE_INVALID', 'Invalid file metadata');
  const v = value as Record<string, unknown>;
  invariant(typeof v.relativePath === 'string' && v.relativePath.length <= 1024 && v.relativePath.split('/').every(p => p && p !== '.' && p !== '..' && !/[\\\x00-\x1f:<>"|?*]/.test(p) && !/[. ]$/.test(p) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)), 400, 'FILE_INVALID', 'Invalid file path');
  invariant(typeof v.name === 'string' && v.name.length <= 255 && v.name === v.relativePath.split('/').at(-1) && v.relativePath !== '.gitignore', 400, 'FILE_INVALID', 'Invalid file name');
  invariant(typeof v.mimeType === 'string' && v.mimeType.length <= 200 && !v.mimeType.includes('\0'), 400, 'FILE_INVALID', 'Invalid media type');
  invariant(Number.isSafeInteger(v.size) && (v.size as number) > 0 && (v.size as number) <= FILE_MAX_BYTES, 400, 'FILE_TOO_LARGE', '单个文件不能超过 50 MiB');
  invariant(typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256), 400, 'FILE_INVALID', 'Invalid file digest');
  return v as unknown as Omit<FileReference, 'id'>;
}
export function resolveFileReferences(db: ControlPlaneDatabase, principal: Principal, sessionId: string, value: unknown): FileReference[] {
  if (value === undefined) return [];
  invariant(Array.isArray(value) && value.length <= 32, 400, 'FILE_INVALID', '一次最多添加 32 个文件');
  const paths = new Set<string>(); let total = 0;
  return value.map(id => {
    invariant(typeof id === 'string' && /^upl_[a-f0-9]{32}$/.test(id), 400, 'FILE_INVALID', 'Invalid upload reference');
    const row = db.get<UploadRow>('SELECT * FROM file_transfers WHERE upload_id=? AND workspace_id=? AND user_id=? AND logical_session_id=?', id, principal.workspaceId, principal.userId, sessionId);
    invariant(row && row.state === 'ready' && row.expires_at > nowIso(), 409, 'FILE_NOT_READY', '附件未完成上传或已过期，请重新选择');
    invariant(!paths.has(row.relative_path), 400, 'FILE_INVALID', '文件附件路径重复'); paths.add(row.relative_path);
    total += row.size_bytes; invariant(total <= FILE_BATCH_BYTES, 400, 'FILE_TOO_LARGE', '文件总大小不能超过 200 MiB');
    return reference(row);
  });
}
export function bindFileReferences(db: ControlPlaneDatabase, refs: FileReference[], commandId: string): void {
  for (const ref of refs) {
    db.run('INSERT INTO file_transfer_commands(upload_id,command_id) VALUES(?,?)', ref.id, commandId);
    db.run('UPDATE file_transfers SET expires_at=? WHERE upload_id=?', futureIso(7 * 86400), ref.id);
  }
}

export class FileTransfers {
  readonly root: string;
  private readonly busy = new Set<string>();
  private completing = false;
  private readonly temporary: boolean;
  constructor(private readonly db: ControlPlaneDatabase, databasePath: string) {
    this.temporary = databasePath === ':memory:';
    this.root = this.temporary ? join(tmpdir(),newId('agentfleet-files')) : resolve(databasePath, '..', 'file-transfers');
  }
  private directory(id: string) { return join(this.root, id); }
  private owned(principal: Principal, sessionId: string, id: string): UploadRow {
    const row = this.db.get<UploadRow>('SELECT * FROM file_transfers WHERE upload_id=? AND workspace_id=? AND user_id=? AND logical_session_id=?', id, principal.workspaceId, principal.userId, sessionId);
    invariant(row && row.expires_at > nowIso(), 404, 'FILE_NOT_FOUND', '附件已过期，请重新选择');
    return row;
  }
  private statusRow(row: UploadRow) { return { ...reference(row), received: row.received_bytes, state: row.state, chunkBytes: FILE_CHUNK_BYTES }; }
  status(p: Principal, sessionId: string, id: string) { return this.statusRow(this.owned(p, sessionId, id)); }
  create(p: Principal, sessionId: string, value: unknown) {
    const meta = validateFileMetadata(value);
    return this.db.transaction(() => {
      const session = this.db.get<{machine_id: string; agent_version: string; provider: string; machine_reachability: string; codex_catalog_json: string | null; discovery_json: string | null}>(`SELECT s.machine_id,p.provider,m.agent_version,m.reachability AS machine_reachability,m.codex_catalog_json,m.discovery_json FROM logical_sessions s JOIN projects p ON p.project_id=s.project_id JOIN machines m ON m.machine_id=s.machine_id WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL`, sessionId, p.workspaceId);
      invariant(session, 404, 'SESSION_NOT_FOUND', 'Session not found');
      invariant(supportsFileTransfers(session.agent_version), 409, 'FILE_AGENT_UPDATE_REQUIRED', '请先将主机连接服务更新至 0.30.177，再上传文件');
      const availability = JSON.parse(session.discovery_json ?? '{}')?.agentRuntimes?.[session.provider];
      const uploadSupported =
        session.provider === 'codex' ||
        session.provider === 'claude' ||
        (isAcpProvider(session.provider) && supportsFileInput(session.provider, false, availability));
      invariant(uploadSupported, 409, 'AGENT_FILE_UNSUPPORTED', '当前智能体不支持文件输入');
      invariant(session.machine_reachability === 'online', 409, 'MACHINE_OFFLINE', '主机离线，请连接后再上传');
      // Reselecting the same original file resumes the confirmed offset without retransmission.
      const existing = this.db.get<UploadRow>(`SELECT * FROM file_transfers WHERE workspace_id=? AND user_id=? AND logical_session_id=? AND relative_path=? AND content_hash=? AND size_bytes=? AND expires_at>? AND state IN ('uploading','ready') ORDER BY expires_at DESC LIMIT 1`, p.workspaceId, p.userId, sessionId, meta.relativePath, meta.sha256, meta.size, nowIso());
      if (existing) return this.statusRow(existing);
      const used = this.db.get<{bytes:number; count:number}>('SELECT COALESCE(SUM(size_bytes),0) AS bytes,COUNT(*) AS count FROM file_transfers WHERE workspace_id=?', p.workspaceId)!;
      invariant(used.bytes + meta.size <= WORKSPACE_STAGING_BYTES && used.count < 256, 413, 'FILE_STAGING_FULL', '附件临时空间已满，请移除未发送的附件或稍后重试');
      const id = newId('upl');
      this.db.run(`INSERT INTO file_transfers(upload_id,workspace_id,user_id,logical_session_id,machine_id,name,relative_path,mime_type,size_bytes,content_hash,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, id,p.workspaceId,p.userId,sessionId,session.machine_id,meta.name,meta.relativePath,meta.mimeType,meta.size,meta.sha256,futureIso(86400));
      return this.status(p,sessionId,id);
    });
  }
  async chunk(p: Principal, sessionId: string, id: string, offset: number, bytes: Buffer) {
    invariant(!this.busy.has(id), 409, 'FILE_BUSY', '附件正在处理，请重试'); this.busy.add(id);
    try {
      const row = this.owned(p,sessionId,id);
      invariant(Number.isSafeInteger(offset) && offset >= 0 && offset % FILE_CHUNK_BYTES === 0 && offset < row.size_bytes && bytes.length === Math.min(FILE_CHUNK_BYTES,row.size_bytes-offset), 400, 'FILE_CHUNK_INVALID', 'Invalid upload chunk');
      invariant(offset <= row.received_bytes, 409, 'FILE_OFFSET', 'Upload offset changed');
      const dir = this.directory(id), path = join(dir,String(offset));
      await mkdir(dir,{recursive:true,mode:0o700});
      if (offset < row.received_bytes || row.state === 'ready') {
        invariant((await readFile(path)).equals(bytes),409,'FILE_CHUNK_CONFLICT','Uploaded chunk differs');
      } else {
        // Publish a whole chunk atomically. A crash before the DB checkpoint can
        // safely replace this unconfirmed chunk on the next request.
        await writeFile(`${path}.tmp`,bytes,{mode:0o600});
        await rename(`${path}.tmp`,path);
        this.db.run('UPDATE file_transfers SET received_bytes=? WHERE upload_id=?',offset+bytes.length,id);
      }
      return this.status(p,sessionId,id);
    } finally { this.busy.delete(id); }
  }
  async complete(p: Principal, sessionId: string, id: string) {
    invariant(!this.busy.has(id) && !this.completing,409,'FILE_BUSY','附件正在处理，请重试'); this.busy.add(id); this.completing=true;
    try {
      const row = this.owned(p,sessionId,id);
      if(row.state === 'ready') return this.statusRow(row);
      invariant(row.received_bytes === row.size_bytes,409,'FILE_INCOMPLETE','附件尚未上传完成');
      const content = Buffer.allocUnsafe(row.size_bytes); const hash = createHash('sha256');
      for(let offset=0;offset<row.size_bytes;offset+=FILE_CHUNK_BYTES) {
        const bytes=await readFile(join(this.directory(id),String(offset))); hash.update(bytes); bytes.copy(content,offset);
        invariant(bytes.length === Math.min(FILE_CHUNK_BYTES,row.size_bytes-offset),409,'FILE_INCOMPLETE','附件内容不完整');
      }
      invariant(hash.digest('hex') === row.content_hash,400,'FILE_HASH_MISMATCH','附件校验失败，请移除后重新选择');
      validateAttachment(row.name,content);
      this.db.run("UPDATE file_transfers SET state='ready' WHERE upload_id=?",id);
      return this.status(p,sessionId,id);
    } finally {this.busy.delete(id);this.completing=false;}
  }
  async remove(p: Principal, sessionId: string, id: string) {
    this.owned(p,sessionId,id);
    invariant(!this.busy.has(id),409,'FILE_BUSY','附件正在处理，请稍后重试');
    // A sent file is retained for queued delivery/recovery; removing a draft cannot revoke it.
    if(this.db.get('SELECT 1 FROM file_transfer_commands WHERE upload_id=?',id)) return {ok:true};
    this.busy.add(id);
    try {await rm(this.directory(id),{recursive:true,force:true});this.db.run('DELETE FROM file_transfers WHERE upload_id=?',id);return {ok:true};}
    finally {this.busy.delete(id);}
  }
  async download(id: string, commandId: string, offset: number, machineId: string, token: string, timestamp: string, signature: string) {
    invariant(/^upl_[a-f0-9]{32}$/.test(id) && Number.isSafeInteger(offset) && offset >= 0 && offset % FILE_CHUNK_BYTES === 0,400,'FILE_INVALID','Invalid download');
    const identity = this.db.get<{public_key_spki:string}>(`SELECT m.public_key_spki FROM machine_credentials c JOIN machines m ON m.machine_id=c.machine_id WHERE c.machine_id=? AND c.token_hash=? AND c.revoked_at IS NULL AND c.expires_at>? AND m.identity_state='active'`,machineId,sha256(token),nowIso());
    invariant(identity && Math.abs(Date.now()-Date.parse(timestamp)) < 5*60_000 && verifyEd25519(identity.public_key_spki,`file-chunk\n${id}\n${commandId}\n${offset}\n${timestamp}`,signature),401,'AGENT_CREDENTIAL_INVALID','Agent credential is invalid');
    const row=this.db.get<UploadRow>(`SELECT u.* FROM file_transfers u JOIN file_transfer_commands b ON b.upload_id=u.upload_id JOIN commands c ON c.command_id=b.command_id JOIN logical_sessions s ON s.logical_session_id=c.logical_session_id WHERE u.upload_id=? AND b.command_id=? AND u.machine_id=? AND s.machine_id=? AND s.deleted_at IS NULL AND u.state='ready' AND u.expires_at>?`,id,commandId,machineId,machineId,nowIso());
    invariant(row && offset < row.size_bytes,404,'FILE_NOT_FOUND','File is unavailable');
    return readFile(join(this.directory(id),String(offset)));
  }
  async eraseDeletedUpload(id: string) {
    invariant(/^upl_[a-f0-9]{32}$/.test(id) && !this.busy.has(id), 409, 'FILE_BUSY', 'Deletion must be retried');
    invariant(!this.db.get('SELECT 1 FROM file_transfers WHERE upload_id=?', id), 409, 'FILE_BUSY', 'Upload still exists');
    await rm(this.directory(id), {recursive:true, force:true});
  }
  async close() { if(this.temporary)await rm(this.root,{recursive:true,force:true}); }
  async cleanup() {
    const expired=this.db.all<{upload_id:string}>(`SELECT u.upload_id FROM file_transfers u WHERE u.expires_at<? AND NOT EXISTS(SELECT 1 FROM file_transfer_commands b JOIN command_projection cp ON cp.command_id=b.command_id WHERE b.upload_id=u.upload_id AND cp.state IN ('accepted','queued','dispatching','unknown')) LIMIT 10`,nowIso());
    for(const row of expired) {
      if(this.busy.has(row.upload_id))continue;
      this.busy.add(row.upload_id);
      try {await rm(this.directory(row.upload_id),{recursive:true,force:true});this.db.run('DELETE FROM file_transfers WHERE upload_id=?',row.upload_id);}
      finally {this.busy.delete(row.upload_id);}
    }
  }
}
