import {AgentError} from './errors.js';
import {isRecord} from './util.js';

export type AcpAccessReason = 'region' | 'eligibility' | 'credentials' | 'auth_or_access';
const messages:Record<AcpAccessReason,string>={
  region:'Antigravity 暂不支持当前账号所在地区。',
  eligibility:'当前 Google 账号暂不符合 Antigravity 使用条件。',
  credentials:'Antigravity 登录已失效，请在主机重新授权。',
  auth_or_access:'Antigravity 无法验证登录或使用资格，请查看原生账号状态。',
};
// Classify in memory; never retain native messages, account identifiers or tokens.
export function classifyAcpAccess(value:unknown):Exclude<AcpAccessReason,'auth_or_access'>|undefined {
  const texts:string[]=[];let budget=8192;
  const visit=(v:unknown,depth:number)=>{
    if(depth>4||budget<=0)return;
    if(typeof v==='string'){const text=v.slice(0,Math.min(budget,2048));budget-=text.length;texts.push(text);}
    else if(Array.isArray(v))for(const item of v.slice(0,8))visit(item,depth+1);
    else if(isRecord(v))for(const key of ['message','reason','code','status','error','details','data','cause'])if(Object.hasOwn(v,key))visit(v[key],depth+1);
  };
  visit(value,0);const text=texts.join(' ').toLowerCase();
  if(/(?:not (?:currently )?(?:available|supported)|unavailable|unsupported).{0,60}(?:location|region|country)|(?:location|region|country).{0,60}(?:not (?:supported|available)|unsupported)|(?:unsupported|restricted)[_-](?:region|country)|(?:region|country)[_-](?:unsupported|restricted)/.test(text))return 'region';
  if(/account.{0,40}(?:not eligible|ineligible)|(?:account|user)[_-]ineligible|subscription.{0,30}(?:required|not supported)/.test(text))return 'eligibility';
  if(/not logged in|not signed in|no (?:saved )?credentials|missing credentials|(?:access |refresh )?token (?:has )?expired|invalid_grant|invalid credentials/.test(text))return 'credentials';
  return;
}
export function acpAccessReason(error:unknown):AcpAccessReason|undefined {
  if(!(error instanceof AgentError))return;
  const reason=error.details?.accessReason;
  if(reason==='region'||reason==='eligibility'||reason==='credentials')return reason;
  // Antigravity can use auth_required for account eligibility as well as login.
  if(error.code==='ACP_REMOTE_ERROR'&&/\(-32000\)/.test(error.message))return 'auth_or_access';
  return;
}
export function antigravityAccessError(error:unknown):AgentError|undefined {
  const reason=acpAccessReason(error);
  return reason?new AgentError(`ANTIGRAVITY_${reason.toUpperCase()}`,messages[reason]):undefined;
}
