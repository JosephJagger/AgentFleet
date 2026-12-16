import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { lstat, open, readFile, link, unlink } from 'node:fs/promises';
import type { PairingCredential } from './types.js';
import type { MachineIdentity } from './identity.js';
import { apiUrl } from './http.js';
import { AgentError } from './errors.js';
import { validateAttachment } from './attachments.js';

const CHUNK = 1024 * 1024;
export interface FileReference { id:string; name:string; relativePath:string; mimeType:string; size:number; sha256:string }
export function parseFileReferences(value:unknown):FileReference[] {
  if(value === undefined)return [];
  if(!Array.isArray(value)||value.length>32)throw new AgentError('ATTACHMENT_INVALID','Invalid file references');
  let total=0;const paths=new Set<string>();
  return value.map(raw=>{
    const f=raw as FileReference;
    if(!f || !/^upl_[a-f0-9]{32}$/.test(f.id) || typeof f.relativePath!=='string' || f.relativePath.length>1024 || !f.relativePath.split('/').every(p=>p && p!=='.' && p!=='..' && !/[\\\x00-\x1f:<>"|?*]/.test(p) && !/[. ]$/.test(p) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) || typeof f.name!=='string' || f.name.length>255 || f.name!==f.relativePath.split('/').at(-1) || f.relativePath==='.gitignore' || !Number.isSafeInteger(f.size) || f.size<=0 || f.size>50*CHUNK || !/^[a-f0-9]{64}$/.test(f.sha256) || typeof f.mimeType!=='string' || f.mimeType.length>200 || paths.has(f.relativePath)) throw new AgentError('ATTACHMENT_INVALID','Invalid file reference');
    paths.add(f.relativePath); total+=f.size;
    if(total>200*CHUNK)throw new AgentError('ATTACHMENT_INVALID','File batch exceeds 200 MiB');
    return f;
  });
}
export interface FileDownloadContext {pairing:PairingCredential;identity:Pick<MachineIdentity,'sign'>;commandId:string;signal?:AbortSignal}
async function verified(path:string,f:FileReference):Promise<boolean> {
  try {
    const stat=await lstat(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==f.size)throw new AgentError('ATTACHMENT_PATH_UNSAFE','Attachment destination already contains a different file');
    const bytes=await readFile(path);
    if(createHash('sha256').update(bytes).digest('hex')!==f.sha256)throw new AgentError('ATTACHMENT_HASH_MISMATCH','Attachment checksum mismatch');
    validateAttachment(f.name,bytes);
    return true;
  } catch(e) {if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
}
async function fetchChunk(f:FileReference,offset:number,context:FileDownloadContext):Promise<Buffer> {
  const timestamp=new Date().toISOString();
  const signal=AbortSignal.any([AbortSignal.timeout(30_000),...(context.signal?[context.signal]:[])]);
  const url=apiUrl(context.pairing.controlPlaneUrl,`/api/agent/file-uploads/${f.id}/chunks/${offset}`);
  url.searchParams.set('commandId',context.commandId);
  const response=await fetch(url,{
    signal,redirect:'error',headers:{'x-machine-id':context.pairing.machineId,'x-agent-token':context.pairing.agentToken,'x-file-timestamp':timestamp,'x-file-signature':context.identity.sign(`file-chunk\n${f.id}\n${context.commandId}\n${offset}\n${timestamp}`)},
  });
  if(!response.ok){await response.body?.cancel();throw new AgentError(response.status>=500?'ATTACHMENT_DOWNLOAD_TEMPORARY':'ATTACHMENT_DOWNLOAD_DENIED',`附件下载失败（HTTP ${response.status}），任务尚未发送`);}
  const expected=Math.min(CHUNK,f.size-offset), chunks:Uint8Array[]=[];let size=0;
  if(!response.body)throw new AgentError('ATTACHMENT_DOWNLOAD_TEMPORARY','Empty attachment response');
  const reader=response.body.getReader();
  try {
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>expected)throw new AgentError('ATTACHMENT_INVALID','Attachment chunk is too large');chunks.push(value);}
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(size!==expected)throw new AgentError('ATTACHMENT_DOWNLOAD_TEMPORARY','Incomplete attachment chunk');
  return Buffer.concat(chunks,size);
}
/** Transfer is completed and hashed before the native turn starts. The retained
 * part file permits bounded retries without retransmitting confirmed chunks. */
export async function downloadFileReference(f:FileReference,destination:string,context:FileDownloadContext):Promise<void> {
  if(await verified(destination,f))return;
  const partial=join(dirname(destination),`.af-part-${f.sha256}`);
  // Exclusive creation also refuses dangling links on Windows, where O_NOFOLLOW
  // may be unavailable. Opening an existing part must never create its target.
  const file=await open(partial,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL,0o600).catch(error=>{
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    return open(partial,constants.O_RDWR|(constants.O_NOFOLLOW??0));
  });
  let retries=0;
  try {
    const stat=await file.stat(), pathStat=await lstat(partial);
    if(!stat.isFile() || pathStat.isSymbolicLink() || stat.dev!==pathStat.dev || stat.ino!==pathStat.ino || stat.nlink!==1 || stat.size>f.size)throw new AgentError('ATTACHMENT_PATH_UNSAFE','Invalid attachment staging file');
    let offset=stat.size===f.size?stat.size:Math.floor(stat.size/CHUNK)*CHUNK;
    await file.truncate(offset);
    while(offset<f.size){
      context.signal?.throwIfAborted();
      let bytes:Buffer;
      try {bytes=await fetchChunk(f,offset,context);}
      catch(error){
        if(context.signal?.aborted || error instanceof AgentError && error.code!=='ATTACHMENT_DOWNLOAD_TEMPORARY' || retries++>=2)throw error;
        await new Promise(resolve=>setTimeout(resolve,500*retries));continue;
      }
      let written=0;
      while(written<bytes.length){const result=await file.write(bytes,written,bytes.length-written,offset+written);if(!result.bytesWritten)throw new AgentError('ATTACHMENT_WRITE_FAILED','Cannot write attachment');written+=result.bytesWritten;}
      offset+=bytes.length;
    }
    await file.sync();
  } finally {await file.close();}
  try {await verified(partial,f);}
  catch(error){await unlink(partial).catch(()=>undefined);throw error;}
  context.signal?.throwIfAborted();
  // Hard link publishes the complete file atomically and never replaces a path.
  try {await link(partial,destination);}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await verified(destination,f);}
  await unlink(partial);
}
