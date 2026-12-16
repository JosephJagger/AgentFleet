import { uploadFile, removeUploadedFile } from "./file-transfer";
import { t } from "../i18n";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

export const MAX_ATTACHMENT_FILES = 32;
export const MAX_ATTACHMENT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENT_TOTAL_BYTES = 200 * 1024 * 1024;
export interface FileAttachment { id: string; name: string; relativePath: string; mimeType: string; size: number; uploadId?: string; progress: number; state: "uploading" | "ready" | "error"; error?: string }

export const ATTACHMENT_ACCEPT = ".pdf,.xlsx,.txt,.md,.markdown,.mdx,.rst,.adoc,.csv,.tsv,.json,.jsonl,.ndjson,.yaml,.yml,.toml,.xml,.html,.htm,.css,.scss,.sass,.less,.svg,.js,.jsx,.mjs,.cjs,.ts,.tsx,.mts,.cts,.py,.pyi,.rb,.php,.java,.kt,.kts,.go,.rs,.c,.h,.cc,.cpp,.cxx,.hpp,.cs,.swift,.scala,.sh,.bash,.zsh,.fish,.ps1,.bat,.cmd,.sql,.graphql,.gql,.proto,.tf,.tfvars,.hcl,.ini,.cfg,.conf,.env,.properties,.gradle,.cmake,.lock,.gitignore,.dockerignore,.editorconfig,.npmrc,.nvmrc";
const EXTENSIONS = new Set(ATTACHMENT_ACCEPT.split(",").map(value => value.slice(1)));
const NAME_ALLOWLIST = new Set(["readme", "license", "copying", "dockerfile", "makefile", "procfile", "gemfile", "rakefile"]);
const XLSX_REQUIRED = new Set(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"]);
const XLSX_FORBIDDEN = /(^|\/)(?:vbaProject\.bin|activeX\/|embeddings\/|externalLinks\/|oleObject)/i;

export function supportedAttachmentName(name: string): boolean {
  const lower = name.toLowerCase();
  const extension = lower.includes(".") ? lower.split(".").at(-1)! : "";
  return EXTENSIONS.has(extension) || NAME_ALLOWLIST.has(lower);
}

function formatMismatch(name: string): never { throw new Error(t("文件内容与受支持的格式不匹配：{0}", name)); }
function little(bytes: Uint8Array, offset: number, width: 2 | 4): number {
  if (offset < 0 || offset + width > bytes.length) return -1;
  return new DataView(bytes.buffer, bytes.byteOffset + offset, width)[width === 2 ? "getUint16" : "getUint32"](0, true);
}
function validatePdf(bytes: Uint8Array, name: string): void {
  const header = new TextDecoder().decode(bytes.subarray(0, 5));
  const trailer = new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 4_096)));
  if (bytes.length < 12 || header !== "%PDF-" || !trailer.includes("%%EOF")) formatMismatch(name);
}
function validateXlsx(bytes: Uint8Array, name: string): void {
  let eocd = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) if (little(bytes, index, 4) === 0x06054b50) { eocd = index; break; }
  if (eocd < 0) formatMismatch(name);
  const entries = little(bytes, eocd + 10, 2), directorySize = little(bytes, eocd + 12, 4), directoryOffset = little(bytes, eocd + 16, 4);
  const zipCommentLength = little(bytes, eocd + 20, 2);
  if (little(bytes, eocd + 4, 2) !== 0 || little(bytes, eocd + 6, 2) !== 0 || little(bytes, eocd + 8, 2) !== entries || eocd + 22 + zipCommentLength !== bytes.length || !entries || entries > 2_000 || entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff || directoryOffset + directorySize !== eocd) formatMismatch(name);
  const found = new Set<string>(); let offset = directoryOffset, expanded = 0;
  for (let count = 0; count < entries; count += 1) {
    if (offset + 46 > eocd || little(bytes, offset, 4) !== 0x02014b50) formatMismatch(name);
    const flags = little(bytes, offset + 8, 2), compressed = little(bytes, offset + 20, 4), uncompressed = little(bytes, offset + 24, 4);
    const nameLength = little(bytes, offset + 28, 2), extraLength = little(bytes, offset + 30, 2), commentLength = little(bytes, offset + 32, 2), localOffset = little(bytes, offset + 42, 4), end = offset + 46 + nameLength + extraLength + commentLength;
    if ((flags & 1) !== 0 || compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff || end > eocd || localOffset + 30 > directoryOffset || little(bytes, localOffset, 4) !== 0x04034b50 || uncompressed > 32 * 1024 * 1024 || (compressed === 0 ? uncompressed > 0 : uncompressed / compressed > 200)) formatMismatch(name);
    const entry = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const localNameLength = little(bytes, localOffset + 26, 2), localExtraLength = little(bytes, localOffset + 28, 2), localData = localOffset + 30 + localNameLength + localExtraLength;
    if (localData + compressed > directoryOffset || new TextDecoder().decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength)) !== entry) formatMismatch(name);
    if (!entry || entry.includes("\0") || entry.includes("\\") || entry.startsWith("/") || entry.split("/").some(part => part === "..") || XLSX_FORBIDDEN.test(entry)) formatMismatch(name);
    found.add(entry); expanded += uncompressed; if (expanded > 64 * 1024 * 1024) formatMismatch(name); offset = end;
  }
  if (offset !== directoryOffset + directorySize || [...XLSX_REQUIRED].some(entry => !found.has(entry))) formatMismatch(name);
}
export function validateAttachmentBytes(bytes: Uint8Array, name: string): void {
  const extension = name.toLowerCase().split(".").at(-1) ?? "";
  if (extension === "pdf") { validatePdf(bytes, name); return; }
  if (extension === "xlsx") { validateXlsx(bytes, name); return; }
  if (!supportedAttachmentName(name)) throw new Error(t("不支持此文件类型：{0}。支持 PDF、XLSX、UTF-8 文本、源码、配置和结构化数据文件。", name));
  if (bytes.includes(0)) throw new Error(t("文件不是可读取的 UTF-8 文本：{0}", name));
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error(t("文件不是可读取的 UTF-8 文本：{0}", name)); }
}

type Snapshot = { files: FileAttachment[]; error: string };
const empty: Snapshot = { files: [], error: "" };

// Owned by one authenticated App. Only metadata survives successful uploads.
// Switching inspectors must not cancel queued files or start a second uploader.
export function createFileDraftStore() {
  const sessions = new Map<string, ReturnType<typeof createDraft>>();
  let tail = Promise.resolve();
  function enqueue(work: () => Promise<void>) {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  }
  function retainedBytes() {
    let total = 0;
    for (const draft of sessions.values()) total += draft.retainedBytes();
    return total;
  }
  function discard(session: string) {
    sessions.get(session)?.clear();
    sessions.delete(session);
  }
  return {
    discard,
    reset() { for (const session of sessions.keys()) discard(session); },
    get(session: string) {
      const existing = sessions.get(session);
      if (existing) return existing;
      const draft = createDraft(session, enqueue, retainedBytes, occupied => {
        if (occupied) sessions.set(session, draft);
        else if (sessions.get(session) === draft) sessions.delete(session);
      });
      return draft;
    },
  };
}

function createDraft(session: string, enqueue: (task: () => Promise<void>) => Promise<void>,
  retainedBytes: () => number, retain: (occupied: boolean) => void) {
  let snapshot = empty;
  const listeners = new Set<() => void>();
  const originals = new Map<string, File>();
  const controllers = new Map<string, AbortController>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    retain(next.files.length > 0);
    listeners.forEach(listener => listener());
  };
  const setError = (error: string) => publish({ ...snapshot, error });
  const update = (fn: (files: FileAttachment[]) => FileAttachment[]) => publish({ ...snapshot, files: fn(snapshot.files) });
  async function start(id:string) {
    const file=originals.get(id), draft=snapshot.files.find(f=>f.id===id);
    if(!file || !draft || !session || controllers.has(id))return;
    const controller=new AbortController();controllers.set(id,controller);
    const active=()=>!controller.signal.aborted && snapshot.files.some(f=>f.id===id);
    update(items=>items.map(f=>f.id===id?{...f,state:'uploading',error:undefined}:f));setError("");
    try {
      const bytes=await file.arrayBuffer();
      if(!active())return;
      validateAttachmentBytes(new Uint8Array(bytes),file.name);
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      if(!active())return;
      const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      const complete = await uploadFile(session,file,{name:draft.name,relativePath:draft.relativePath,mimeType:draft.mimeType,size:file.size,sha256},controller.signal,status=>{
        if(active())update(items=>items.map(f=>f.id===id?{...f,uploadId:status.id,progress:Math.floor(status.received/file.size*100),state:'uploading'}:f));
      });
      if (active()) {
        originals.delete(id);
        update(items => items.map(f => f.id === id ? { ...f, uploadId: complete.id, progress: 100, state: "ready" } : f));
      }
    } catch(reason) {
      if(active()) {
        const message=reason instanceof Error && reason.message==='FILE_OFFLINE'?t("网络已断开，连接后可重试上传"):reason instanceof Error?reason.message:t("附件上传失败，请重试");
        update(items=>items.map(f=>f.id===id?{...f,state:'error',error:message}:f));
      }
    } finally {if(controllers.get(id)===controller)controllers.delete(id);}
  }
  async function add(selected:File[]) {
    if(!selected.length || !session)return;
    setError("");
    if(snapshot.files.length+selected.length>MAX_ATTACHMENT_FILES){setError(t("一次最多添加 32 个文件"));return;}
    if(selected.some(f=>f.size<=0 || f.size>MAX_ATTACHMENT_FILE_BYTES)){setError(t("单个文件不能超过 50 MiB，且不能为空"));return;}
    if(Math.max(retainedBytes(), snapshot.files.reduce((sum,f)=>sum+f.size,0))+selected.reduce((sum,f)=>sum+f.size,0)>MAX_ATTACHMENT_TOTAL_BYTES){setError(t("文件总大小不能超过 200 MiB"));return;}
    const paths=new Set(snapshot.files.map(f=>f.relativePath));const drafts:FileAttachment[]=[];
    try {
      for(const file of selected) {
        const relativePath=(file.webkitRelativePath||file.name).replaceAll("\\","/");
        if(!relativePath || relativePath.split('/').some(p=>!p || p==='.' || p==='..') || paths.has(relativePath))throw new Error(t("文件路径重复或无效：{0}",relativePath||file.name));
        paths.add(relativePath);
        const id=crypto.randomUUID();drafts.push({id,name:file.name,relativePath,mimeType:file.type.slice(0,200),size:file.size,progress:0,state:'uploading'});
      }
      drafts.forEach((draft,index)=>originals.set(draft.id,selected[index]!));
      update(items=>[...items,...drafts]);
      // Serial files keep peak memory and bandwidth bounded on mobile devices.
      await enqueue(async () => { for (const draft of drafts) await start(draft.id); });
    } catch(reason){setError(reason instanceof Error?reason.message:t("附件上传失败，请重试"));}
  }
  function remove(id:string) {
    const draft=snapshot.files.find(f=>f.id===id);
    controllers.get(id)?.abort();controllers.delete(id);originals.delete(id);
    update(items=>items.filter(f=>f.id!==id));
    if(session && draft?.uploadId)void removeUploadedFile(session,draft.uploadId).catch(()=>undefined);
  }
  function clear() {
    controllers.forEach(c => c.abort());
    controllers.clear();
    originals.clear();
    publish(empty);
  }
  function retry(id: string) {
    if (!snapshot.files.some(f => f.id === id && f.state === "error")) return;
    update(items => items.map(f => f.id === id ? { ...f, state: "uploading", error: undefined } : f));
    return enqueue(() => start(id));
  }
  return {
    snapshot: () => snapshot,
    retainedBytes: () => Array.from(originals.values()).reduce((sum, file) => sum + file.size, 0),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add, remove, clear, retry,
  };
}

export const FileDraftContext = createContext<ReturnType<typeof createFileDraftStore> | null>(null);

export function useFileDraft(session?: string) {
  const shared = useContext(FileDraftContext);
  const store = useMemo(() => shared ?? createFileDraftStore(), [shared]);
  useEffect(() => () => { if (!shared) store.reset(); }, [shared, store]);
  const draft = useMemo(() => store.get(session ?? ""), [store, session]);
  const { files, error } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  return {
    files, error, processing: files.some(f => f.state === "uploading"), blocked: files.some(f => f.state !== "ready"),
    add: draft.add, remove: draft.remove, clear: draft.clear, retry: draft.retry,
  };
}
