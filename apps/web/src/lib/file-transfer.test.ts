import {afterEach,describe,expect,it,vi} from 'vitest';
import {uploadFile,FILE_CHUNK_BYTES} from './file-transfer';
import {fileTransferRequest} from './api';
import {ApiError} from './types';
vi.mock('./api',()=>({fileTransferRequest:vi.fn()}));
const request=vi.mocked(fileTransferRequest);
const metadata={name:'report.txt',relativePath:'report.txt',mimeType:'text/plain',size:0,sha256:'a'.repeat(64)};
afterEach(()=>{vi.resetAllMocks();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('binary attachment uploads',()=>{
 it('resumes confirmed offsets and sends binary slices rather than base64 JSON',async()=>{
  const file=new File(['a'.repeat(FILE_CHUNK_BYTES*5+20)],'report.txt');const calls:number[]=[];
  request.mockImplementation(async(path,init)=>{
   if(init?.method==='PUT') {const offset=Number(path.split('/').at(-1));calls.push(offset);expect(init.body).toBeInstanceOf(Blob);expect((init.body as Blob).size).toBeLessThanOrEqual(FILE_CHUNK_BYTES);return {id:'upload',size:file.size,received:Math.min(file.size,offset+FILE_CHUNK_BYTES),state:'uploading',chunkBytes:FILE_CHUNK_BYTES};}
   if(path.endsWith('/complete'))return {id:'upload',size:file.size,received:file.size,state:'ready',chunkBytes:FILE_CHUNK_BYTES};
   expect(String(init?.body)).not.toContain('data:');return {id:'upload',size:file.size,received:2*FILE_CHUNK_BYTES,state:'uploading',chunkBytes:FILE_CHUNK_BYTES};
  });
  const progress:number[]=[];const result=await uploadFile('session',file,{...metadata,size:file.size},new AbortController().signal,s=>progress.push(s.received));
  expect(result.state).toBe('ready');expect(calls).toEqual([2*FILE_CHUNK_BYTES,3*FILE_CHUNK_BYTES,4*FILE_CHUNK_BYTES,5*FILE_CHUNK_BYTES]);expect(progress.at(-1)).toBe(file.size);
 });
 it('does not poll or upload bytes for a ready file, and does not retry authorization failures',async()=>{
  const file=new File(['hello'],'report.txt');request.mockResolvedValue({id:'upload',size:5,received:5,state:'ready',chunkBytes:FILE_CHUNK_BYTES});
  await uploadFile('s',file,{...metadata,size:5},new AbortController().signal,()=>{});expect(request).toHaveBeenCalledTimes(1);
  request.mockReset();request.mockRejectedValue(new ApiError('denied',403));await expect(uploadFile('s',file,{...metadata,size:5},new AbortController().signal,()=>{})).rejects.toThrow('denied');expect(request).toHaveBeenCalledTimes(1);
 });
 it('stops immediately when offline or cancelled',async()=>{
  const file=new File(['hello'],'report.txt');vi.stubGlobal('navigator',{onLine:false});
  await expect(uploadFile('s',file,{...metadata,size:5},new AbortController().signal,()=>{})).rejects.toThrow('FILE_OFFLINE');expect(request).not.toHaveBeenCalled();
  const abort=new AbortController();abort.abort();await expect(uploadFile('s',file,{...metadata,size:5},abort.signal,()=>{})).rejects.toThrow();expect(request).not.toHaveBeenCalled();
 });
 it('limits automatic retries for an entire file',async()=>{
  vi.useFakeTimers();try {
   const file=new File(['hello'],'report.txt');request.mockRejectedValue(new TypeError('network'));
   const result=expect(uploadFile('s',file,{...metadata,size:5},new AbortController().signal,()=>{})).rejects.toThrow('network');
   await vi.runAllTimersAsync();await result;expect(request).toHaveBeenCalledTimes(3);
  }finally{vi.useRealTimers();}
 });
});
