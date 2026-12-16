// @vitest-environment jsdom
import {webcrypto} from 'node:crypto';
import {act,renderHook,waitFor,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createFileDraftStore,FileDraftContext,useFileDraft} from './file-drafts';
import {uploadFile} from './file-transfer';
vi.mock('./file-transfer',()=>({uploadFile:vi.fn(),removeUploadedFile:vi.fn().mockResolvedValue(undefined)}));
const upload=vi.mocked(uploadFile);
beforeEach(()=>{vi.stubGlobal('crypto',webcrypto);});
afterEach(()=>{cleanup();vi.resetAllMocks();vi.unstubAllGlobals();});
function file(size=5*1024*1024) {
 const bytes=new Uint8Array(size).fill(97),f=new File([bytes],'report.txt',{type:'text/plain'});
 Object.defineProperty(f,'arrayBuffer',{value:async()=>bytes.buffer});return f;
}
it('uploads a file above 4 MiB and keeps only reference metadata in the draft',async()=>{
 upload.mockImplementation(async(_s,f,_m,_signal,progress)=>{const status={id:'uploaded',received:f.size,size:f.size,state:'ready' as const,chunkBytes:1024*1024};progress(status);return status;});
 const {result}=renderHook(()=>useFileDraft('session'));
 await act(async()=>{await result.current.add([file()]);});
 expect(upload).toHaveBeenCalledTimes(1);expect(result.current.blocked).toBe(false);expect(result.current.files[0]).toMatchObject({uploadId:'uploaded',state:'ready',progress:100});
 expect(result.current.files[0]).not.toHaveProperty('data');expect(JSON.stringify(result.current.files).length).toBeLessThan(500);
});
it('failed files stay blocked until an explicit successful retry',async()=>{
 upload.mockRejectedValueOnce(new Error('offline'));upload.mockImplementationOnce(async(_s,f,_m,_signal,progress)=>{const status={id:'uploaded',received:f.size,size:f.size,state:'ready' as const,chunkBytes:1024*1024};progress(status);return status;});
 const {result}=renderHook(()=>useFileDraft('session'));await act(async()=>result.current.add([file(10)]));
 expect(result.current.blocked).toBe(true);expect(result.current.processing).toBe(false);
 await act(async()=>result.current.retry(result.current.files[0]!.id));expect(result.current.blocked).toBe(false);expect(upload).toHaveBeenCalledTimes(2);
});
it('keeps uploads with the original session without resending on return',async()=>{
 let signal:AbortSignal|undefined,progress:Parameters<typeof uploadFile>[4]|undefined,finish:((value:any)=>void)|undefined;
 upload.mockImplementation(async(_s,_f,_m,s,p)=>{signal=s;progress=p;return new Promise(resolve=>{finish=resolve;});});
 const {result,rerender}=renderHook(({session})=>useFileDraft(session),{initialProps:{session:'first'}});
 let pending:Promise<void>;act(()=>{pending=result.current.add([file(10)]);});await waitFor(()=>expect(upload).toHaveBeenCalledTimes(1));
 rerender({session:'second'});expect(signal?.aborted).toBe(false);
 await act(async()=>{const status={id:'old',received:10,size:10,state:'ready' as const,chunkBytes:1024*1024};progress!(status);finish!(status);await pending;});
 expect(result.current.files).toEqual([]);expect(result.current.blocked).toBe(false);
 rerender({session:'first'});
 expect(result.current.files[0]).toMatchObject({uploadId:'old',state:'ready'});
 expect(upload).toHaveBeenCalledTimes(1);
 act(()=>result.current.clear());
 rerender({session:'second'});rerender({session:'first'});
 expect(result.current.files).toEqual([]);
});

it('serializes different sessions and cancels active and queued work on account reset', async () => {
 const store=createFileDraftStore();
 const wrapper=({children}:{children:React.ReactNode})=><FileDraftContext.Provider value={store}>{children}</FileDraftContext.Provider>;
 let finish!:(value:any)=>void;
 upload.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 const first=renderHook(()=>useFileDraft('one'),{wrapper});
 act(()=>{void first.result.current.add([file(10)]);});
 await waitFor(()=>expect(upload).toHaveBeenCalledTimes(1));
 first.unmount();
 const second=renderHook(()=>useFileDraft('two'),{wrapper});
 act(()=>{void second.result.current.add([file(10)]);});
 expect(second.result.current.processing).toBe(true);
 expect(upload).toHaveBeenCalledTimes(1);
 const old=renderHook(()=>useFileDraft('one'),{wrapper});
 expect(old.result.current.processing).toBe(true);
 act(()=>store.reset());
 expect(upload.mock.calls[0][3].aborted).toBe(true);
 await act(async()=>finish({id:'late',state:'ready'}));
 expect(old.result.current.files).toEqual([]);
 expect(second.result.current.files).toEqual([]);
 expect(upload).toHaveBeenCalledTimes(1);
});

it('isolates accounts and discards deleted sessions without deleting other drafts', async () => {
 const first=createFileDraftStore(),second=createFileDraftStore();
 upload.mockImplementation(async(session,f)=>({id:session,state:'ready',received:f.size,size:f.size,chunkBytes:1024*1024}));
 await first.get('session').add([file(10)]);
 await first.get('other').add([file(10)]);
 expect(second.get('session').snapshot().files).toEqual([]);
 expect(first.get('session').retainedBytes()).toBe(0);
 first.discard('session');
 expect(first.get('session').snapshot().files).toEqual([]);
 expect(first.get('other').snapshot().files[0].uploadId).toBe('other');
});
