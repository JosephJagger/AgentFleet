import { fileTransferRequest } from './api';
import { ApiError } from './types';

export const FILE_CHUNK_BYTES=1024*1024;
export interface UploadStatus {id:string;received:number;size:number;state:'uploading'|'ready';chunkBytes:number}
export interface UploadMetadata {name:string;relativePath:string;mimeType:string;size:number;sha256:string}
const base=(session:string)=>`/api/sessions/${encodeURIComponent(session)}/uploads`;
/** At most two retries for an entire file. No reconnect loop or status polling. */
export async function uploadFile(session:string,file:File,metadata:UploadMetadata,signal:AbortSignal,onProgress:(status:UploadStatus)=>void):Promise<UploadStatus> {
  let retries=0;
  async function request<T>(path:string,init:RequestInit={}) {
    while(true) {
      signal.throwIfAborted();
      if(typeof navigator!=='undefined' && navigator.onLine===false)throw new Error('FILE_OFFLINE');
      try {return await fileTransferRequest<T>(path,{...init,signal:AbortSignal.any([signal,AbortSignal.timeout(30_000)])});}
      catch(error) {
        if(signal.aborted || error instanceof ApiError && error.status<500 || retries++>=2)throw error;
        await new Promise(resolve=>setTimeout(resolve,500*retries));
      }
    }
  }
  let status=await request<UploadStatus>(base(session),{method:'POST',body:JSON.stringify(metadata)});
  onProgress(status);
  if(status.chunkBytes!==FILE_CHUNK_BYTES || status.size!==file.size || !Number.isSafeInteger(status.received) || status.received<0 || status.received>file.size)throw new Error('FILE_RESPONSE_INVALID');
  while(status.state!=='ready' && status.received<file.size) {
    const offset=status.received;
    const next=await request<UploadStatus>(`${base(session)}/${encodeURIComponent(status.id)}/chunks/${offset}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file.slice(offset,Math.min(file.size,offset+FILE_CHUNK_BYTES))});
    if(next.id!==status.id || next.received<=offset || next.received>file.size)throw new Error('FILE_RESPONSE_INVALID');
    status=next;onProgress(status);
  }
  if(status.state!=='ready')status=await request<UploadStatus>(`${base(session)}/${encodeURIComponent(status.id)}/complete`,{method:'POST'});
  if(status.state!=='ready')throw new Error('FILE_RESPONSE_INVALID');
  onProgress(status);return status;
}
export async function removeUploadedFile(session:string,id:string):Promise<void> {
  await fileTransferRequest(`${base(session)}/${encodeURIComponent(id)}`,{method:'DELETE',signal:AbortSignal.timeout(10_000)});
}
