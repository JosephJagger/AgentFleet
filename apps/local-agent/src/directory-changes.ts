import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {open,realpath,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve} from 'node:path';
import {verifyProjectIdentity,verifySessionCwd} from './projects.js';
import {isPathInside} from './util.js';
import type {ProjectRecord} from './types.js';
const exec=promisify(execFile);
const denied=(name:string)=>name.split(/[\\/]/).some(p=>/^(?:\.git|\.codex|\.ssh|\.aws|\.env(?:\..*)?|auth\.json|credentials(?:\..*)?)$/i.test(p));
export function changedPaths(status:string) {
 const rows=status.split('\0').filter(Boolean),files:Array<{path:string;status:string;original?:string}>=[];
 for(let i=0;i<rows.length;i++){const line=rows[i]!;const entry={path:line.slice(3),status:line.slice(0,2),...(/[RC]/.test(line.slice(0,2))?{original:rows[++i]}:{})};files.push(entry);}
 return files;
}
/** Explicit, bounded preview only; never starts a provider turn or writes to Git. */
export async function readDirectoryChanges(project:ProjectRecord,cwd:string):Promise<Record<string,unknown>> {
 await verifyProjectIdentity(project);cwd=await verifySessionCwd(project,cwd);
 const options={timeout:5000,maxBuffer:1024*1024,encoding:'utf8' as const,windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_LITERAL_PATHSPECS:'1'}};
 const root=(await exec('git',['-C',cwd,'rev-parse','--show-toplevel'],options)).stdout.trimEnd();
 const status=(await exec('git',['-C',root,'-c','core.fsmonitor=false','status','--porcelain=v1','-z','--untracked-files=all'],options)).stdout;
 const head=await exec('git',['-C',root,'rev-parse','--verify','HEAD'],options).then(()=>true,()=>false);
 const paths=changedPaths(status).filter(f=>isPathInside(cwd,resolve(root,f.path)));
 const files:Array<Record<string,unknown>>=[];let bytes=0,limited=paths.length>50;const deadline=Date.now()+15000;
 for(const file of paths.slice(0,50)) {
  if(Date.now()>deadline||bytes>=100000){limited=true;break;}
  const item:Record<string,unknown>={path:file.path,status:file.status};files.push(item);
  if(denied(file.path)||file.original&&denied(file.original)){item.unavailable='protected';continue;}
  try {
   const full=resolve(root,file.path);
   const metadata=await lstat(full).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
   if(metadata&&(!metadata.isFile()||metadata.nlink>1||metadata.size>8*1024*1024||await realpath(full)!==full)){item.unavailable='large_or_special';continue;}
   let diff:string;
   if(file.status==='??'||!head){
    const path=resolve(root,file.path);
    if(await realpath(path)!==path){item.unavailable='link';continue;}
    const h=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try {
     const stat=await h.stat();if(!stat.isFile()||stat.nlink>1||stat.size>12000){item.unavailable='large_or_special';continue;}
     const buffer=Buffer.alloc(12001),read=await h.read(buffer,0,buffer.length,0);
     if(read.bytesRead>12000){item.unavailable='large_or_special';continue;}
     const data=buffer.subarray(0,read.bytesRead);if(data.includes(0)){item.unavailable='binary';continue;}
     const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
     diff=`--- /dev/null\n+++ b/${file.path}\n`+text.split('\n').map(line=>'+'+line).join('\n');
    }finally{await h.close();}
   }else{
    const paths=[file.path,...(file.original&&isPathInside(cwd,resolve(root,file.original))?[file.original]:[])];
    const diffArgs=['--no-ext-diff','--no-textconv','--no-color'];
    const staged=(await exec('git',['-C',root,'diff','--cached',...diffArgs,'--',...paths],{...options,maxBuffer:128000})).stdout;
    const unstaged=(await exec('git',['-C',root,'diff',...diffArgs,'--',...paths],{...options,maxBuffer:128000})).stdout;
    diff=(staged?'# Staged changes\n'+staged:'')+(unstaged?'\n# Unstaged changes\n'+unstaged:'');
   }
   const remaining=Math.min(12000,100000-bytes);item.diff=diff.slice(0,remaining);bytes+=String(item.diff).length;
   if(diff.length>remaining){item.limited=true;limited=true;}
  }catch{item.unavailable='unavailable';}
 }
 while(Buffer.byteLength(JSON.stringify(files))>256000){files.pop();limited=true;}
 return {files,limited,checkedAt:new Date().toISOString()};
}
