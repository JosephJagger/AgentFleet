import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {AcpExecutable} from './acp-providers.js';
import {AgentError} from './errors.js';
const exec=promisify(execFile);

/** A Desktop-owned ACP environment asks the host to supply credentials. The
 * local adapter instead uses Devin's normal native login, without reading tokens. */
export function devinEnvironment(source:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const env={...source};delete env.ACP_BACKEND;return env;
}
/** Read-only auth check: never log stdout (it may include the account identity).
 * Neither a successful initialize nor an empty session list proves login. */
export async function checkDevinAuth(executable:AcpExecutable,owned:Set<number>):Promise<void> {
  const pending=exec(executable.executable,[...executable.prefix,'auth','status','--process-model','in-process'],{
    env:devinEnvironment(),timeout:8000,maxBuffer:32768,windowsHide:true,
  });
  const pid=pending.child.pid;
  if(pid){owned.add(pid);pending.child.once('close',()=>owned.delete(pid));}
  try {await pending;}
  catch(error){
    const output=String((error as {stdout?:unknown}).stdout??'')+'\n'+String((error as {stderr?:unknown}).stderr??'');
    if(/\bnot logged in\b|\bnot authenticated\b/i.test(output))throw new AgentError('DEVIN_LOGIN_REQUIRED','Run devin auth login on this host, then check again');
    throw new AgentError('DEVIN_AUTH_CHECK_FAILED','Unable to verify Devin login; check the host and retry');
  }
}
