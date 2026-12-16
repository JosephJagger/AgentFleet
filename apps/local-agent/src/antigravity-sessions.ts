import {homedir} from 'node:os';
import {join,isAbsolute,resolve} from 'node:path';
import {lstat,stat,opendir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {AgentError} from './errors.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export interface AntigravityLocalSession {id:string;cwd:string;title:string;}
/** agy acp uses this same default store. Do not scan other accounts or IDE stores. */
export function antigravityDataRoot(home=homedir()) {return join(home,'.gemini','antigravity-cli');}

/** CLI 1.5.9 omits empty terminal conversations from ACP session/list.
 * Read only the summary index: never raw_summary, steps, image bodies or credentials.
 * Native IDs are preserved; opening still uses the official session/load operation.
 */
export async function listAntigravityLocalSessions(root=antigravityDataRoot()):Promise<AntigravityLocalSession[]> {
  const file=join(root,'conversation_summaries.db');
  const info=await lstat(file).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
  if(!info||!info.isFile())return [];
  let db:DatabaseSync|undefined;
  try {
    db=new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 100');
    const rows=db.prepare(`SELECT conversation_id, substr(title,1,200) AS title,
      substr(workspace_uris,1,16385) AS workspace_uris, parent_conversation_id, nesting_depth
      FROM conversation_summaries LIMIT 20001`).all();
    if(rows.length>20000)throw new AgentError('ANTIGRAVITY_CATALOG_LIMIT','Antigravity 会话目录过大，未截断目录');
    const sessions:AntigravityLocalSession[]=[];
    for(const row of rows) {
      if(typeof row.conversation_id!=='string'||!UUID.test(row.conversation_id)||row.parent_conversation_id||Number(row.nesting_depth)>0)continue;
      if(typeof row.workspace_uris!=='string'||row.workspace_uris.length>16384)continue;
      let cwd:string;
      try {
        const uris:unknown=JSON.parse(row.workspace_uris);
        // Multiple-folder projects cannot be represented as an invented single root.
        if(!Array.isArray(uris)||uris.length!==1||typeof uris[0]!=='string')continue;
        const uri=new URL(uris[0]);
        if(uri.protocol!=='file:'||uri.hostname&&uri.hostname!=='localhost'||uri.search||uri.hash)continue;
        cwd=fileURLToPath(uri);if(!isAbsolute(cwd))continue;cwd=resolve(cwd);
      }catch{continue;}
      const [directory,conversation]=await Promise.all([
        stat(cwd).catch(()=>undefined),
        lstat(join(root,'conversations',row.conversation_id+'.db')).catch(()=>undefined),
      ]);
      // Exclude removed workspaces and orphan summary rows (including disposable probes).
      if(!directory?.isDirectory()||!conversation?.isFile())continue;
      sessions.push({id:row.conversation_id,cwd,title:typeof row.title==='string'&&row.title.trim()?row.title:'Antigravity'});
    }
    return sessions;
  }catch(error){
    if(error instanceof AgentError)throw error;
    throw new AgentError('ANTIGRAVITY_CATALOG_UNAVAILABLE','Antigravity 本机会话摘要暂不可读取');
  }finally{db?.close();}
}

/** CLI 1.5.10 does not persist a conversation until the first prompt. Its own
 * terminal startup record is evidence of visiting a workspace, not of a session.
 * Read bounded startup prefixes only, cache unchanged files, and never launch ACP.
 */
export function createAntigravityWorkspaceReader(root=antigravityDataRoot()) {
  const cache=new Map<string,{stamp:string;cwd?:string}>();
  return async ():Promise<string[]> => {
    const logRoot=join(root,'log');
    if(!(await lstat(logRoot).catch(()=>undefined))?.isDirectory())return [];
    const names:string[]=[];
    const dir=await opendir(logRoot);
    let count=0;
    for await(const entry of dir){
      if(++count>4096)break;
      if(entry.isFile()&&/^cli-\d{8}_\d{6}\.log$/.test(entry.name))names.push(entry.name);
    }
    const selected=names.sort().reverse().slice(0,64);
    for(const name of cache.keys())if(!selected.includes(name))cache.delete(name);
    const roots=new Set<string>();
    for(const name of selected){
      const file=join(logRoot,name),info=await lstat(file).catch(()=>undefined);
      if(!info?.isFile())continue;
      const stamp=`${info.ino}:${info.size}:${info.mtimeMs}`;
      let entry=cache.get(name);
      if(entry?.stamp!==stamp){
        entry={stamp};
        const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)).catch(()=>undefined);
        if(!handle)continue;
        try{
          const buffer=Buffer.alloc(32768);
          const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
          // Exact native terminal marker, never ACP startup, user text or shell history.
          for(const line of buffer.subarray(0,bytesRead).toString('utf8').split('\n')){
            const match=/^I\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+\d+ manager\.go:\d+\] Initializing CLI store manager for workspace (.+)$/.exec(line);
            const cwd=match?.[1];
            if(cwd&&cwd.length<=4096&&!/[\x00-\x1f]/.test(cwd)&&isAbsolute(cwd)){entry.cwd=resolve(cwd);break;}
          }
        }finally{await handle.close();}
        cache.set(name,entry);
      }
      if(entry.cwd&&(await stat(entry.cwd).catch(()=>undefined))?.isDirectory())roots.add(entry.cwd);
    }
    return [...roots];
  };
}
