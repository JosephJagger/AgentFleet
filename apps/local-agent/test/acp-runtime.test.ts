import {createAntigravityPermissionProfile} from '../src/antigravity-permission-profile.js';
import {antigravityModels} from '../src/antigravity-models.js';
import {AntigravityQuotaReader} from '../src/antigravity-quota.js';
import {acpImageInput,acpImageBlocks,grokImageInterjection} from '../src/acp-images.js';
import test,{mock,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,mkdir,symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AcpRuntime} from '../src/acp-runtime.js';
import {AcpConnection} from '../src/acp-connection.js';
import {AgentError} from '../src/errors.js';
import {ACP_PROVIDER_IDS} from '../src/provider-catalog.js';
import type {AppServerCallbacks,AppEvent,VolatileAppEvent} from '../src/app-server.js';
import type {ApprovalRecord,ManagedThread,ProjectRecord} from '../src/types.js';

mock.method(AntigravityQuotaReader.prototype,'read',async()=>undefined);

// A synthetic protocol peer, never a real user CLI or authenticated session.
const peer=String.raw`
const readline=require('node:readline');
const send=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\n');
if(Number(process.env.ACP_TEST_EXIT_DELAY)>0){
 const keepAlive=setInterval(()=>{},1000);
 process.on('SIGTERM',()=>setTimeout(()=>{clearInterval(keepAlive);process.exit(0);},Number(process.env.ACP_TEST_EXIT_DELAY)));
}
let promptId, sessionId='synthetic-session', requestKind, cursorModel='grok-4', cursorMode='agent';
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.id===991 && !m.method) { send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(m.result)}}}});send({id:promptId,result:{stopReason:'end_turn'}});return; }
 switch(m.method) {
 case '_test/control':globalThis.control=m.params;send({id:m.id,result:{}});break;
 case '_test/background':globalThis.background=m.params.active;send({id:m.id,result:{}});break;
 case 'initialize':send({id:m.id,result:{...(process.env.ACP_TEST_PROVIDER==='antigravity'?{agentInfo:{name:'Antigravity ACP Server',version:'1.5.11'}}:{}),_meta:{availableCommands:[{name:'goal',description:'Native goal'}],modelState:{currentModelId:'grok-4',availableModels:[{modelId:'grok-4',name:'Grok test',_meta:{contextWindows:[256000,500000],reasoningEfforts:[{value:'low'},{value:'high'}]}}]}},protocolVersion:1,agentCapabilities:{_meta:{'x.ai/capabilities':{toolOverrides:{x_keyword_search:true,x_semantic_search:true}}},loadSession:true,promptCapabilities:{image:process.env.ACP_TEST_IMAGES==='yes'},sessionCapabilities:{list:{},...(process.env.ACP_TEST_PROVIDER==='antigravity'?{resume:{}}:{})}}}});break;
 case '_x.ai/interject':
   if(!m.params.sessionId){send({id:m.id,error:{code:-32602,message:'sessionId required'}});return;}
   if(m.params.text==='reject'){send({id:m.id,error:{code:-32601,message:'unsupported'}});return;}
   send({id:m.id,result:{result:{status:'queued'}}});
   send({method:'session/update',params:{sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:m.params.text}}}});
   if(m.params.text==='finish'){send({id:promptId,result:{stopReason:'end_turn'}});}
   return;
 case '_x.ai/billing':{const at=Date.now();send({id:m.id,result:{config:{creditUsagePercent:25,currentPeriod:{start:new Date(at-86400000).toISOString(),end:new Date(at+6*86400000).toISOString()}}}});break;}
 case '_x.ai/subagent/get':send({id:m.id,result:{result:{snapshot:{subagentId:m.params.subagentId,parentSessionId:m.params.subagentId==='owned-child'?sessionId:'other',status:'completed',output:'result'}}}});break;
 case '_x.ai/git/worktree/list':send({id:m.id,result:{result:[{path:require('node:path').join(process.cwd(),'worktree'),source_repo:process.cwd(),session_id:sessionId,id:'worktree-id'}]}});break;
 case '_x.ai/git/worktree/apply':send({id:m.id,result:{result:{status:'success',files:[]}}});break;
 case '_x.ai/git/commit':send({id:m.id,result:{result:{commitHash:'synthetic'}}});break;
 case '_x.ai/git/diffs':send({id:m.id,result:{result:{files:[]}}});break;
 case '_x.ai/task/list':send({id:m.id,result:{result:{tasks:[{task_id:'owned-task',completed:!globalThis.background}]}}});break;
 case '_x.ai/subagent/list_running':send({id:m.id,result:{result:{subagents:globalThis.background?[{subagentId:'owned-child',parentSessionId:sessionId},{subagentId:'other-child',parentSessionId:'other-session'}]:[]}}});break;
 case '_x.ai/task/kill':case '_x.ai/subagent/cancel':send({id:m.id,result:{result:{outcome:'cancelled'}}});break;
 case '_x.ai/skills/list':send({id:m.id,result:{skills:[{name:'owned-skill'}]}});break;
 case '_x.ai/skills/toggle':case '_x.ai/mcp/toggle':case '_x.ai/mcp/toggle_tool':case '_x.ai/git/stage':case '_x.ai/git/unstage':send({id:m.id,result:{result:{ok:true}}});break;
 case '_x.ai/mcp/list':send({id:m.id,result:{result:{servers:[{name:'owned-server',session:{tools:[{name:'owned-tool'}]}}]}}});break;
 case '_x.ai/workflows/list':send({id:m.id,result:{workflows:[{name:'review'}]}});break;
 case '_x.ai/fs/list':send({id:m.id,result:{result:{entries:[{name:'example.txt'}]}}});break;
 case '_x.ai/memory/list':send({id:m.id,result:{files:[{path:'/native-memory.md',generated:false}]}});break;
 case '_x.ai/fs/read_file':send({id:m.id,result:{result:{content:'note',size:4,type:'text'}}});break;
 case '_x.ai/memory/forget':send({id:m.id,result:{outcome:'forgotten'}});break;
 case '_x.ai/memory/flush':send({id:m.id,result:{disposition:'flushed'}});break;
 case '_x.ai/prompt_history':send({id:m.id,result:{prompts:['first','second']}});break;
 case '_x.ai/session/fork':send({id:m.id,result:{newSessionId:'forked',newCwd:m.params.newCwd,parentSessionId:m.params.sourceSessionId}});break;
 case '_x.ai/rewind/points':send({id:m.id,result:{rewind_points:[{prompt_index:1,has_file_changes:false,prompt_preview:'test'}]}});break;
 case '_x.ai/rewind/execute':send({id:m.id,result:{success:true}});break;
 case 'session/list':send({id:m.id,result:{sessions:[{sessionId,cwd:process.env.ACP_TEST_CWD??process.cwd(),title:'Synthetic'}]}});break;
 case 'session/new':send({id:m.id,result:{sessionId,configOptions:[{id:'model',options:['grok-4.6','grok-4'],currentValue:'grok-4'},{id:'reasoning_effort',options:['low','high'],currentValue:'low'},...(process.env.ACP_TEST_PROVIDER==='cursor'?[{id:'mode',options:['agent','plan','ask'],currentValue:'agent'}]:process.env.ACP_TEST_PROVIDER==='antigravity'?[{id:'mode',options:['auto','default'],currentValue:'default'}]:[])]}});break;
 case 'session/resume':send({id:m.id,result:{sessionId,configOptions:process.env.ACP_TEST_PROVIDER==='antigravity'?[{id:'mode',options:['auto','default'],currentValue:'default'}]:[]}});break;
 case 'session/load':globalThis.historyWasLoaded=true;if(process.env.ACP_TEST_IMAGES==='yes')send({method:'session/update',params:{sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}}}});send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Retained history'}}}});send({id:m.id,result:{configOptions:[{id:'model',options:['grok-4.6','grok-4'],currentValue:'grok-4'},{id:'reasoning_effort',options:['low','high'],currentValue:'low'},...(process.env.ACP_TEST_PROVIDER==='cursor'?[{id:'mode',options:['agent','plan','ask'],currentValue:'agent'}]:process.env.ACP_TEST_PROVIDER==='antigravity'?[{id:'mode',options:['auto','default'],currentValue:'default'}]:[])]}});break;
 case 'cursor/list_available_models':send({id:m.id,result:{models:[{value:'grok-4',name:'Cursor test model',configOptions:[]}]}});break;
 case 'session/set_mode':if(globalThis.control?.deferredMode){send({id:m.id,result:{}});setTimeout(()=>send({method:'session/update',params:{sessionId,update:{sessionUpdate:'current_mode_update',currentModeId:m.params.modeId}}}),20);break;}if(globalThis.control?.invalidMode){send({id:m.id,result:null});break;}if(globalThis.control?.rejectMode){send({id:m.id,error:{code:-32601}});break;}if(!m.params.sessionId){send({id:m.id,error:{code:-32602}});break;}send({method:'session/update',params:{sessionId,update:{sessionUpdate:'current_mode_update',currentModeId:m.params.modeId}}});send({id:m.id,result:{}});break;
 case '_x.ai/yolo_mode_changed':break;
 case '_x.ai/session/info':send({id:m.id,result:{result:{sessionId,model:'grok-4'}}});break;
 case 'session/set_model':send({id:m.id,result:{}});break;
 case 'session/set_config_option':
   if(globalThis.control?.ignoreConfig){send({id:m.id,result:{configOptions:[]}});break;}
   if(typeof m.params.value!=='string'||!['model','reasoning_effort','mode'].includes(m.params.configId)){process.exit(9);return;}
   if(['antigravity','devin'].includes(process.env.ACP_TEST_PROVIDER)){
     globalThis.agyOptions??={model:'grok-4',reasoning_effort:'low'};globalThis.agyOptions[m.params.configId]=m.params.value;
     send({id:m.id,result:{configOptions:[{id:'model',category:'model',currentValue:globalThis.agyOptions.model,options:['grok-4','grok-4.6']},{id:'reasoning_effort',currentValue:globalThis.agyOptions.reasoning_effort,options:['low','high']},...(process.env.ACP_TEST_PROVIDER==='antigravity'?[{id:'mode',options:['auto','default'],currentValue:globalThis.agyOptions.mode??'default'}]:[])]}});break;
   }
   if(process.env.ACP_TEST_PROVIDER==='cursor'){if(m.params.configId==='model')cursorModel=m.params.value;if(m.params.configId==='mode')cursorMode=m.params.value;send({id:m.id,result:{configOptions:[{id:'model',currentValue:cursorModel,options:['grok-4','grok-4.6']},{id:'mode',currentValue:cursorMode,options:['agent','plan','ask']}]}});break;}
   send({id:m.id,result:{configOptions:[{id:m.params.configId,currentValue:m.params.value,options:[m.params.value]}]}});break;
 case 'session/prompt':
   if(globalThis.control?.accessError){send({id:m.id,error:globalThis.control.accessError});return;}
   if(process.env.ACP_TEST_PROVIDER==='antigravity' && promptId && m.params.prompt[0].text==='steer this turn'){
     send({id:promptId,result:{stopReason:'end_turn'}});promptId=m.id;
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'after handoff'}}}});
     return;
   }
   promptId=m.id;requestKind=m.params.prompt[0].text;
   if(requestKind==='status after restore' && globalThis.historyWasLoaded){
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:'old task'}}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'old-delegation',title:'Run invoke_subagent',status:'completed'}}});
   }
   if(requestKind==='delegate'){
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'launch',title:'Run invoke_subagent',status:'completed'}}});
     send({id:m.id,result:{stopReason:'end_turn'}});return;
   }
   if(requestKind==='cursor-settings'){send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'configured'}}}});send({id:m.id,result:{stopReason:'end_turn'}});return;}
   if(requestKind==='images'||requestKind===''){send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(m.params.prompt)}}}});send({id:m.id,result:{stopReason:'end_turn'}});return;}
   if(requestKind==='background'){
     for(const id of ['a','b','c'])send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:id,name:'run_command',kind:'execute',status:'in_progress',rawInput:{CommandLine:'sample'}}}});
     send({id:m.id,result:{stopReason:'end_turn'}});return;
   }
   if(requestKind==='disconnect'){process.exit(7);return;}
   if(requestKind==='wait')return;
   if(requestKind==='permission'){send({id:991,method:'session/request_permission',params:{sessionId,toolCall:{title:'Synthetic write'},options:[{optionId:'one',kind:'allow_once'},{optionId:'all',kind:'allow_always'},{optionId:'no',kind:'reject_once'}]}});return;}
   if(requestKind==='terminal permission'){send({id:991,method:'session/request_permission',params:{sessionId,toolCall:{kind:'execute',name:'run_command',rawInput:{CommandLine:'printf test'}},options:[{optionId:'all',kind:'allow_always'},{optionId:'one',kind:'allow_once'}]}});return;}
   if(requestKind.startsWith('mcp permission ')){
     const toolCall=JSON.parse(requestKind.slice('mcp permission '.length));
     const {options=[{optionId:'no',kind:'reject_once'},{optionId:'one',kind:'allow_once'}],...tool}=toolCall;
     send({id:991,method:'session/request_permission',params:{sessionId,toolCall:tool,options}});return;
   }
   if(requestKind.startsWith('file read ')){
     const path=requestKind.slice('file read '.length);
     const nativePath=require('node:path').resolve(process.env.ACP_TEST_CWD,path);
     const toolCall={kind:'read',name:'read_file',title:'File '+path,rawInput:{Path:nativePath},locations:[{path:nativePath}]};
     send({id:991,method:'session/request_permission',params:{sessionId,toolCall,options:[{optionId:'one',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]}});return;
   }
   if(/^worktree (edit|write|batch|delete|move|ambiguous) /.test(requestKind)){
     const [,operation,rest]=/^worktree (\S+) (.*)$/.exec(requestKind);
     const paths=rest.split('|'),path=paths[0],writing=operation==='write';
     const toolCall={kind:operation==='delete'||operation==='move'?operation:'edit',name:writing?'write_file':operation==='delete'?'delete_file':operation==='move'?'rename_file':'edit_file',
       title:'File '+path,rawInput:writing?{Path:path,Content:'after'}:{Path:path,Target:'before',Replacement:'after'},
       ...(operation==='ambiguous'?{input:{Path:paths[1]}}:{}),
       locations:paths.map(path=>({path})),content:(operation==='ambiguous'?[path]:paths)
         .map(path=>({type:'diff',path,...(writing?{}:{oldText:'before'}),newText:operation==='delete'?null:'after'}))};
     send({id:991,method:'session/request_permission',params:{sessionId,toolCall,options:[{optionId:'one',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]}});return;
   }
   if(requestKind.startsWith('project edit ')){
     const shape=requestKind.slice('project edit '.length);
     const cwd=process.env.ACP_TEST_CWD;
     const file=shape==='private' ? cwd+'/.private/config.json' : cwd+'/sample.ts';
     const outside=cwd+'-outside/sample.ts';
     const path=shape==='outside' ? outside : file;
     const toolCall={
       kind:shape==='create' ? 'other' : shape==='delete' ? 'delete' : 'edit',
       name:shape==='create' ? 'write_file' : shape==='delete' ? 'delete_file' : 'edit_file',
       title:'File '+path,
       rawInput:{file_path:shape==='mismatch' ? outside : path},
       locations:[{path}],
       content:[{type:'diff',path,oldText:shape==='create' ? null : 'before',newText:'after'}],
     };
     const options=[{optionId:'all',kind:'allow_always'},{optionId:'no',kind:'reject_once'}];
     if(shape!=='always only')options.push({optionId:'one',kind:'allow_once'});
     send({id:991,method:'session/request_permission',params:{sessionId,toolCall,options}});return;
   }
   if(requestKind.startsWith('grok-plan')){send({id:991,method:'_x.ai/exit_plan_mode',params:{sessionId,toolCallId:'plan-1',planContent:requestKind==='grok-plan-large'?'x'.repeat(64001):requestKind==='grok-plan-empty'?null:'# Proposed plan\n\nCreate hello.txt only after approval.'}});return;}
   if(requestKind==='grok-question'){send({id:991,method:'_x.ai/ask_user_question',params:{sessionId,toolCallId:'question-1',mode:'plan',questions:[{question:'Which database?',options:[{label:'SQLite',description:'Local'}]}]}});return;}
   if(requestKind==='grok-question-null'){send({id:991,method:'_x.ai/ask_user_question',params:{sessionId,toolCallId:'question-null',questions:[{question:'Which database?',multi_select:null,multiSelect:null,options:[{label:'SQLite',description:'Local'}]}]}});return;}
   if(requestKind==='grok-question-multi'){send({id:991,method:'_x.ai/ask_user_question',params:{sessionId,toolCallId:'question-2',questions:[{question:'Which databases?',multi_select:true,options:[{label:'SQLite',description:'Local'},{label:'Postgres',description:'Server'}]}]}});return;}
   if(requestKind==='grok-question-preview'){send({id:991,method:'_x.ai/ask_user_question',params:{sessionId,toolCallId:'question-3',questions:[{question:'Preview?',options:[{label:'A',preview:'hidden'}]}]}});return;}
   if(requestKind==='grok-form'){send({id:991,method:'_x.ai/mcp/elicit',params:{sessionId,serverName:'test-mcp',toolCallId:'form-1',mode:'form',message:'Confirm choice',requestedSchema:{type:'object',properties:{enabled:{type:'boolean'}},required:['enabled']}}});return;}
   if(requestKind==='question'){send({id:991,method:'cursor/ask_question',params:{toolCallId:'q',questions:[{id:'q1',prompt:'Choose',options:[{id:'a',label:'Alpha'},{id:'b',label:'Beta'}]}]}});return;}
   if(requestKind==='burst'){
     for(let i=0;i<200;i++) send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'t'+i,title:'T'+i,kind:'execute',status:'in_progress',rawInput:{command:'echo '+i}}}});
     send({id:m.id,result:{stopReason:'end_turn'}});return;
   }
   if(requestKind==='grok-native'){
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'read',title:'read_file',rawInput:{target_file:'sample.txt'}}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'read',status:'completed',rawOutput:{type:'ReadFile',FileContent:{content:'synthetic'}},content:[{type:'content',content:{type:'text',text:'synthetic file contents'}}]}}});
     send({method:'_x.ai/session_notification',params:{sessionId,update:{sessionUpdate:'retry_state',type:'retrying',attempt:1,max_retries:3,reason:'secret native error must not be forwarded'}}});
     send({method:'_x.ai/session_notification',params:{sessionId,update:{sessionUpdate:'turn_completed',stop_reason:'end_turn'}}});
     return;
   }
   if(requestKind==='progress'){
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'before tool'}}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'edit',title:'Edit',status:'completed',content:[{type:'diff',path:'sample.ts',oldText:'const a=1;',newText:'const a=2;'}]}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'working'}}}});
     return;
   }
   if(requestKind==='tools'){
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'bash',title:'Bash',kind:'execute',status:'in_progress',rawInput:{command:'npm test'}}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'bash',status:'in_progress',rawOutput:'partial'}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'bash',status:'in_progress',rawOutput:'replaced'}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'bash',status:'completed',rawOutput:'replaced'}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'plan',entries:[{status:'pending',content:'check tests'}]}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'thinking'}}}});
     send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
     send({id:m.id,result:{stopReason:'end_turn',usage:{input_tokens:3,output_tokens:2,total_tokens:5}}});return;
   }
   send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Hello '}}}});
   send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'世界'}}}});
   send({id:m.id,result:{stopReason:'end_turn'}});break;
 case 'session/cancel':send({id:promptId,result:{stopReason:'cancelled'}});break;
 }
});`;
async function fixture(t: TestContext,provider: typeof ACP_PROVIDER_IDS[number]='qwen',images=false,exitDelay=0,version=provider==='grok'?'grok 1.0.70 (synthetic)':provider==='antigravity'?'1.5.18':'synthetic-1.0.0', overrides:ConstructorParameters<typeof AcpRuntime>[3]={}, initialName?:string) {
 const dir=await mkdtemp(join(tmpdir(),'acp-test-'));const file=join(dir,'peer.cjs');await writeFile(file,peer);
 const resolutions:Array<{id:string|number;reason:string|undefined}>=[];const events:AppEvent[]=[];const batches:AppEvent[][]=[];const volatiles:VolatileAppEvent[]=[];const approvals:ApprovalRecord[]=[];const exits:string[]=[];const launches:string[][]=[];const batchWatchers:Array<()=>void>=[];
 const info=await stat(dir);
 const project:ProjectRecord={id:'project-test',alias:'synthetic',provider,root:dir,device:String(info.dev),inode:String(info.ino),identityVersion:1,addedAt:new Date().toISOString()};
 let thread:ManagedThread|undefined;
 const callbacks:AppServerCallbacks={findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,findProject:()=>project,onEvent:async e=>{events.push(e);},onEvents:async batch=>{batches.push(batch);events.push(...batch);for(const watch of batchWatchers)watch();},onVolatile:e=>{volatiles.push(e);},onApproval:async a=>{approvals.push(a);},onApprovalResolved:async(id,_epoch,reason)=>{resolutions.push({id,reason});},onExit:async()=>{},onThreadExit:async id=>{exits.push(id);}};
 const counts={connections:0,modelReads:0};const requests:Array<{method:string;params:Record<string,unknown>}>=[];
 let antigravityRows:import('../src/antigravity-sessions.js').AntigravityLocalSession[]=[];
 let terminalRows:import('../src/cursor-sessions.js').CursorTerminalSession[]=[];const prepared:string[]=[];const environments:Array<NodeJS.ProcessEnv|undefined>=[];
 let ownershipFailure:AgentError|undefined;
 const children:AcpConnection[]=[];
 let authError:AgentError|undefined;let authChecks=0;
 const hostModels=[{value:'grok-4.6',name:'Native test'}];
 const runtime=new AcpRuntime(provider,callbacks,'epoch-test',{...overrides,readAntigravityModels:async()=>{counts.modelReads++;return [...hostModels];},checkDevinAuth:async()=>{authChecks++;if(authError)throw authError;},antigravitySessions:async()=>antigravityRows,cursorSessions:async()=>terminalRows,prepareCursor:async row=>{prepared.push(row.id);},readGrokUsage:async()=>undefined,readCursorQuota:async()=>undefined,detect:async()=>({executable:process.execPath,prefix:[file],version}),unoccupied:async(_provider,owned)=>{
   if(ownershipFailure)throw ownershipFailure;
   // Model the actual OS process scan, including children still exiting.
   for(const connection of children)if(connection.pid&&!owned.has(connection.pid)){
     let alive=false;try{process.kill(connection.pid,0);alive=true;}catch{}
     if(alive)throw new AgentError('PROVIDER_NATIVE_BUSY','Owned child was forgotten before process exit');
   }
 },connection:options=>{environments.push(options.env);counts.connections++;launches.push(options.args);const child=new AcpConnection({...options,env:{...process.env,ACP_TEST_PROVIDER:provider,ACP_TEST_CWD:project.root,ACP_TEST_IMAGES:images?'yes':'no',ACP_TEST_EXIT_DELAY:String(exitDelay)}});const originalNotify=child.notify.bind(child);child.notify=(method,params)=>{requests.push({method,params});originalNotify(method,params);};const original=child.call.bind(child);child.call=(method,params,timeout)=>{requests.push({method,params});return original(method,params,timeout);};children.push(child);return child;}});
 t.after(async()=>{await runtime.stop();await rm(dir,{recursive:true,force:true});});
 await runtime.start();const created=await runtime.createThread(project, undefined, initialName);
 thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'epoch-test',policyVersion:'remote-restricted-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;
 return {hostModels,authChecks:()=>authChecks,setAuthError:(e:AgentError|undefined)=>{authError=e;},setAntigravityRows:(rows:typeof antigravityRows)=>{antigravityRows=rows;},runtime,thread,project,requests,resolutions,prepared,environments,setTerminalRows:(rows:typeof terminalRows)=>{terminalRows=rows;},events,batches,batchWatchers,volatiles,approvals,exits,counts,launches,children,setOwnershipFailure:(error:AgentError|undefined)=>{ownershipFailure=error;}};
}
test('Antigravity keeps the creation name through the first prompt and reads explicit renames over ACP summaries', async t => {
  const name = '项目交接';
  const annotations = new Map<string, string>();
  const f = await fixture(t, 'antigravity', false, 0, '1.5.24', {
    readAntigravityTitle: async id => annotations.get(id),
    writeAntigravityTitle: async (id, name) => { annotations.set(id, name); },
  }, name);
  assert.equal(annotations.get('synthetic-session'), name);
  Object.assign(f.thread, { origin: 'agentfleet', title: name, titleSource: 'name' });
  await f.runtime.startTurn(f.thread, f.project, 'hello');
  await until(() => f.events.some(e => e.type === 'turn.completed'));
  const listed = async () => (await f.runtime.listThreads()).find(row => row.nativeThreadId === f.thread.nativeThreadId)!;
  assert.equal((await listed()).title, name);
  annotations.delete('synthetic-session'); // Older panel-created sessions have no native annotation.
  assert.equal((await listed()).title, name);
  annotations.set('synthetic-session', '手动改名');
  assert.equal((await listed()).title, '手动改名');
  await assert.rejects(f.runtime.threadAction(f.thread, f.project, 'rename', '覆盖', name), { code: 'THREAD_NAME_CONFLICT' });
});

test('Antigravity reports native rename across compatible patch releases', async t => {
  for (const version of ['1.5.21', '1.5.22', '1.5.23', '1.5.24', '1.5.24-beta.1', '1.6.0']) {
    await t.test(version, async sub => {
      const f = await fixture(sub, 'antigravity', false, 0, version);
      assert.equal(f.runtime.availability.capabilities.rename, ['1.5.22', '1.5.23', '1.5.24'].includes(version));
    });
  }
});
test('closing catalog children stay owned and cannot cause a false external-writer refusal',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t,'grok',false,250);
 await f.runtime.listThreads();
 assert.equal(f.children[1]?.closing,true);
 await f.runtime.startTurn(f.thread,f.project,'hello');
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);
});
test('writer release and concurrent resume wait for confirmed process exit',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t,'grok',false,250);const old=f.children[0]!;
 let released=false;
 const release=f.runtime.unsubscribeThread(f.thread.nativeThreadId).then(()=>{released=true;});
 const resume=f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 await new Promise(r=>setTimeout(r,40));
 assert.equal(released,false);assert.equal(f.counts.connections,1);assert.equal(old.closing,true);
 await Promise.all([release,resume]);
 assert.equal(old.closing,false);assert.equal(f.counts.connections,2);
 assert.equal(f.events.some(e=>e.type==='turn.completed'),false,'Resume never replays a task');
});
test('release timeout retains the closing process until exit and can be safely awaited again',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t,'grok',false,250);const connection=f.children[0]!;
 await assert.rejects(connection.closeAndWait(5),{code:'PROVIDER_RELEASE_PENDING'});
 assert.equal(connection.closing,true);
 await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.equal(connection.closing,false);assert.equal(f.counts.connections,2);
 assert.equal(f.events.length,0,'No prompt is replayed after waiting for exit');
});
for(const provider of ACP_PROVIDER_IDS)for(const code of ['PROVIDER_NATIVE_BUSY','PROVIDER_OWNERSHIP_UNKNOWN'])test(`${provider}: ${code} rejects even an open session before dispatch`,async t=>{
 const f=await fixture(t,provider);const before=f.counts.connections;
 f.setOwnershipFailure(new AgentError(code,'Ownership preflight refused'));
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello'),{code});
 assert.equal(f.counts.connections,before);assert.equal(f.events.length,0);
 f.setOwnershipFailure(undefined);
 await f.runtime.startTurn(f.thread,f.project,'hello');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);
});
async function until(predicate:()=>boolean){const end=Date.now()+10000;while(!predicate()){if(Date.now()>end)throw new Error('Synthetic protocol timed out');await new Promise(r=>setTimeout(r,5));}}
for(const provider of ACP_PROVIDER_IDS)test(`${provider}: native ID, streamed text, completion and history round trip`,async t=>{
 const f=await fixture(t,provider);const catalog=await f.runtime.listThreads();assert.equal(catalog[0]?.nativeThreadId,f.thread.nativeThreadId);
 const turn=await f.runtime.startTurn(f.thread,f.project,'hello');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='Hello 世界'));
 assert.equal(f.events.at(-1)?.nativeTurnId,turn.nativeTurnId);
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 const resumed=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);assert.equal(resumed.history.items[0]?.item?.text,'Retained history');
 assert.equal(resumed.history.itemIdStability,'snapshot','ACP replay must not advertise stable native item IDs');
});
test('native permission accepts once, rejects stale replies and never selects allow-always',async t=>{
 const f=await fixture(t);await f.runtime.startTurn(f.thread,f.project,'permission');await until(()=>f.approvals.length===1);
 await assert.rejects(f.runtime.respondApproval({...f.approvals[0]!,appServerEpoch:'old'},'accept'),/no longer current/);
 await f.runtime.respondApproval(f.approvals[0]!,'accept');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"one"')));
 await assert.rejects(f.runtime.respondApproval(f.approvals[0]!,'accept'),/no longer current/);
});
test('Cursor questions without sessionId remain bound to their owned connection',async t=>{
 const f=await fixture(t,'cursor');await f.runtime.startTurn(f.thread,f.project,'question');await until(()=>f.approvals.length===1);
 await f.runtime.respondInput(f.approvals[0]!,{q1:{answers:['Beta']}});await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"selectedOptionIds":["b"]')));
});
test('cancel waits for native completion and a dropped connection never reports success or replays',async t=>{
 const f=await fixture(t);let turn=await f.runtime.startTurn(f.thread,f.project,'wait');assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 await new Promise(r=>setTimeout(r,20));await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal((f.events.at(-1)?.payload.turn as {status:string}).status,'interrupted');
 turn=await f.runtime.startTurn(f.thread,f.project,'disconnect');await until(()=>f.exits.length===1);
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);assert.equal(await f.runtime.readTurnOutcome(f.thread.nativeThreadId,turn.nativeTurnId),null);
});
test('tool calls, plans and reported usage stream before the turn result',async t=>{
 const f=await fixture(t);await f.runtime.startTurn(f.thread,f.project,'tools');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const completed=f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {command?:string})?.command==='npm test');
 assert.equal(completed.length,1);assert.equal((completed[0]!.payload.item as {aggregatedOutput?:string}).aggregatedOutput,'replaced');
 assert.equal(f.events.filter(e=>e.type==='item.started'&&(e.payload.item as {command?:string})?.command==='npm test').length,1);
 const deltas=f.volatiles.filter(e=>e.type==='command_output.delta');
 assert.deepEqual(deltas.map(e=>e.payload.delta),['partial','replaced']);assert.equal(deltas[1]?.payload.replace,true);
 assert.equal(f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {type?:string}).type==='plan').length,1);
 assert.ok(f.events.some(e=>(e.payload.item as {text?:string})?.text==='done'));
 assert.ok(f.events.some(e=>(e.payload.item as {text?:string})?.text==='thinking'));
 const usage=f.events.find(e=>e.type==='thread.usage');
 assert.equal((usage?.payload.usage as {total:{inputTokens:number;totalTokens:number}}).total.inputTokens,3);
 assert.equal((usage?.payload.usage as {total:{totalTokens:number}}).total.totalTokens,5);
});
test('a large completion flush yields to timers and keeps the terminal event last',async t=>{
 const f=await fixture(t);
 let during=false;
 // setInterval(0) is clamped to about 1ms, so a synchronous callback finishes the flush first.
 // This immediate is queued as the first chunk is saved and runs before flush continues.
 f.batchWatchers.push(()=>setImmediate(()=>{if(f.batches.length>0&&!f.events.some(e=>e.type==='turn.completed'))during=true;}));
 await f.runtime.startTurn(f.thread,f.project,'burst');
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(during,true);
 assert.equal(f.batches.length,Math.ceil(200/32));
 assert.ok(f.batches.every(batch=>batch.length<=32));
 const completed=f.events.filter(e=>e.type==='item.completed'&&String(e.nativeItemId).includes(':tool:'));
 assert.equal(completed.length,200);
 assert.deepEqual(completed.map(e=>e.nativeItemId),completed.map((_,i)=>`${f.events.find(e=>e.type==='turn.completed')!.nativeTurnId}:tool:t${i}`));
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);
 assert.equal(f.events.at(-1)?.type,'turn.completed');
 assert.equal(f.launches.length,1);
});
test('grok confirms model and switches real task mode without inventing a config option',async t=>{
 const f=await fixture(t,'grok');
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{model:'grok-4.6',effort:'high',permissionMode:'always',mode:'plan'});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const args=f.launches.at(-1)!;
 assert.ok(args.includes('--model')&&args.includes('grok-4.6')&&args.includes('--always-approve'));
 assert.ok(args.indexOf('--model')<args.lastIndexOf('stdio'));
 const options=(f.events.find(e=>e.type==='turn.completed')?.payload.configOptions??[]) as Array<{id:string;current?:string}>;
 assert.equal(options.find(o=>o.id==='model')?.current,'grok-4.6');
 assert.equal(options.find(o=>o.id==='reasoning_effort')?.current,'high');
 assert.equal(options.some(o=>o.id==='mode'),false);
 assert.ok(f.requests.some(r=>r.method==='session/set_mode'&&r.params.modeId==='plan'));
 assert.equal((f.events.find(e=>e.type==='turn.completed')?.payload.grokState as {mode:string}).mode,'plan');
 assert.ok(args.includes('--no-leader'));
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{model:'grok-4.6',sandbox:'danger'} as never),/plain text/);
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{model:'grok-4.6'},['data:image/png;base64,aaaa']),/图片格式或大小无效/);
});
test('unsupported inputs fail before native work',async t=>{
 const f=await fixture(t);await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{model:'other'}),/plain text/);assert.equal(f.events.length,0);
});
test('transport fences malformed stdout and never retries timed out requests',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'acp-wire-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 let exits=0;const c=new AcpConnection({executable:process.execPath,args:['-e',"process.stdin.on('data',()=>process.stdout.write('not-json\\n'))"],cwd:dir,notification:()=>{},request:async()=>null,exit:()=>{exits++;}});c.start();t.after(()=>c.close());
 await assert.rejects(c.call('initialize',{},5000),/invalid JSON/);assert.equal(exits,1);
});

test('native ownership uncertainty refuses a writer before spawning it',async()=>{
 let spawned=0;
 const runtime=new AcpRuntime('qwen',{findManagedThread:()=>undefined,findProject:()=>undefined,onEvent:async()=>{},onVolatile:()=>{},onApproval:async()=>{},onApprovalResolved:async()=>{},onExit:async()=>{}},'epoch-test',{
  detect:async()=>({executable:process.execPath,prefix:[],version:'fixture-1.0.0'}),
  unoccupied:async()=>{throw new Error('Ownership unknown');},connection:()=>{spawned++;throw new Error('Must not spawn');},
 });
 await runtime.start();await assert.rejects(runtime.createThread({id:'synthetic',root:tmpdir()} as ProjectRecord),/Ownership unknown/);assert.equal(spawned,0);await runtime.stop();
});
test('transport timeout does not replay the request or accept its late result',async t=>{
 const source="let count=0;require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='slow'){count++;setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:'late'})+'\\n'),100);}else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:count})+'\\n');});";
 const c=new AcpConnection({executable:process.execPath,args:['-e',source],cwd:tmpdir(),notification:()=>{},request:async()=>null,exit:()=>{}});c.start();t.after(()=>c.close());
 await assert.rejects(c.call('slow',{},10),/do not replay/);await new Promise(r=>setTimeout(r,200));assert.equal(await c.call('count',{},5000),1);
});

test('concurrent history restore and claim share one native session writer',async t=>{
 const f=await fixture(t);await f.runtime.unsubscribeThread(f.thread.nativeThreadId);const before=f.counts.connections;
 await Promise.all([f.runtime.resumeThread(f.thread.nativeThreadId,f.project),f.runtime.readThread(f.thread.nativeThreadId)]);
 assert.equal(f.counts.connections-before,1);
});

const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
for(const provider of ACP_PROVIDER_IDS)test(`${provider}: images use ACP blocks and survive history, including image-only prompts`,async t=>{
 const f=await fixture(t,provider,true);assert.equal(f.runtime.availability.capabilities.images,true);
 for(const prompt of ['images','']) {
  const before=f.events.filter(e=>e.type==='turn.completed').length;
  await f.runtime.startTurn(f.thread,f.project,prompt,undefined,provider==='grok'?{permissionMode:'default'}:undefined,[png,png]);
  await until(()=>f.events.filter(e=>e.type==='turn.completed').length===before+1);
  const reply=f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='agentMessage').at(-1)!;
  const blocks=JSON.parse(String((reply.payload.item as {text:string}).text));
  assert.deepEqual(blocks,[{type:'text',text:prompt},...acpImageBlocks([png,png])]);
  const history=await f.runtime.readThread(f.thread.nativeThreadId);
  assert.deepEqual(history.items.filter(e=>e.item?.type==='userMessage').at(-1)!.item!.content,[{type:'text',text:prompt},{type:'image',url:png},{type:'image',url:png}]);
 }
});
test('unsupported or malformed images are rejected without starting a turn; another handshake cannot override session capability',async t=>{
 const f=await fixture(t);assert.equal(f.runtime.availability.capabilities.images,false);
 f.runtime.availability.capabilities.images=true;
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'images',undefined,undefined,[png]),{code:'AGENT_IMAGE_UNSUPPORTED'});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'images',undefined,undefined,['file:///private/test.png']));
 assert.equal(f.events.length,0);
 assert.equal((await f.runtime.readThread(f.thread.nativeThreadId)).executionState,'idle');
});
test('Grok image workaround is restricted to the verified native version and identity',()=>{
 const init={agentCapabilities:{promptCapabilities:{image:false}},_meta:{grokShell:true}};
 assert.equal(acpImageInput('grok','grok 1.0.62 (fixture) [stable]',init),true);
 for(const version of ['grok 1.0.63','grok 1.0.620','synthetic-1.0.62','grok 0.2.87'])assert.equal(acpImageInput('grok',version,init),false);
 assert.equal(acpImageInput('qwen','grok 1.0.62',init),false);
 assert.equal(acpImageInput('grok','grok 1.0.62',{agentCapabilities:{}}),false);
 for(const provider of ACP_PROVIDER_IDS)assert.equal(acpImageInput(provider,'new-version',{agentCapabilities:{promptCapabilities:{image:true}}}),true);
});

test('native image history remains visible after releasing and restoring a session',async t=>{
 const f=await fixture(t,'grok',true);
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 const restored=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 const user=restored.history.items.find(i=>i.item?.type==='userMessage');
 assert.deepEqual(user?.item?.content,[{type:'text',text:''},{type:'image',url:png}]);
});

test('Grok catalog is available before a prompt, unsupported config is rejected before sending',async t=>{
 const f=await fixture(t,'grok');
 assert.deepEqual(f.runtime.availability.models,[{id:'grok-4',name:'Grok test',efforts:['low','high'],contextWindows:[256000,500000]}]);
 assert.equal(f.runtime.availability.capabilities.models,true);
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'do not send',undefined,{model:'missing'}),{code:'GROK_OPTION_UNAVAILABLE'});
 assert.equal(f.events.length,0);
});
test('intermediate replies, reasoning and code changes appear before a long-running prompt completes',async t=>{
 const f=await fixture(t,'grok');
 const turn=await f.runtime.startTurn(f.thread,f.project,'progress');
 await until(()=>f.events.some(e=>e.type==='item.started'&&(e.payload.item as {text?:string})?.text==='working'));
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='before tool'));
 const change=f.events.find(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='fileChange');
 assert.ok(JSON.stringify(change?.payload).includes('+const a=2;'));
 assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'not sent',undefined,{model:'missing'}),{code:'PROVIDER_TURN_ACTIVE'});
 await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='before tool').length,1);
});

test('Grok native nested output and extension progress remain visible without falsely completing',async t=>{
 const f=await fixture(t,'grok');
 await f.runtime.listThreads();
 assert.equal(f.runtime.availability.quota?.windows[0]?.remainingPercent,75);
 const turn=await f.runtime.startTurn(f.thread,f.project,'grok-native');
 await until(()=>f.events.some(e=>(e.payload.item as {text?:string})?.text?.includes('正在重试')));
 const tool=f.events.find(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='commandExecution');
 assert.equal((tool?.payload.item as {aggregatedOutput?:string}).aggregatedOutput,'synthetic file contents');
 assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 assert.ok(!JSON.stringify(f.events).includes('secret native error'));
 assert.equal((await f.runtime.readTurnOutcome(f.thread.nativeThreadId,turn.nativeTurnId))?.status,'inProgress');
 await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='commandExecution').length,1);
});


test('Grok native interject targets the existing turn, rejects stale input and preserves its writer',async t=>{
 const f=await fixture(t,'grok');
 assert.equal(f.runtime.availability.capabilities.steer,true);
 const turn=await f.runtime.startTurn(f.thread,f.project,'wait');
 // Give the asynchronous original session/prompt a chance to reach the native fixture.
 await new Promise(r=>setTimeout(r,30));
 const count=f.counts.connections;
 await assert.rejects(f.runtime.steerTurn(f.thread,'stale','finish'),/changed/);
 await assert.rejects(f.runtime.steerTurn(f.thread,turn.nativeTurnId,'reject'),{code:'AGENT_CAPABILITY_UNAVAILABLE'});
 const receipt=await f.runtime.steerTurn(f.thread,turn.nativeTurnId,'finish','unique-input');
 assert.equal(receipt.status,'queued');assert.equal(receipt.nativeTurnId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const users=f.events.filter(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='userMessage');
 assert.deepEqual(users.map(e=>(e.payload.item as {content:Array<{text:string}>}).content[0]?.text),['wait','finish']);

 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,1);
 assert.equal(f.counts.connections,count);
 await assert.rejects(f.runtime.steerTurn(f.thread,turn.nativeTurnId,'late'),/changed/);
});
test('Antigravity hands off the running prompt and cancels the same Fleet turn',async t=>{
 const f=await fixture(t,'antigravity');
 assert.equal(f.runtime.availability.capabilities.steer,true);
 const turn=await f.runtime.startTurn(f.thread,f.project,'wait');
 await until(()=>f.requests.some(r=>r.method==='session/prompt'));
 await assert.rejects(f.runtime.steerTurn(f.thread,'stale','never sent'),{code:'TURN_PRECONDITION_FAILED'});
 for(let i=0;i<2;i++){
   const receipt=await f.runtime.steerTurn(f.thread,turn.nativeTurnId,'steer this turn');
   assert.equal(receipt.nativeTurnId,turn.nativeTurnId);
   assert.equal(receipt.status,'accepted');
   assert.equal((await f.runtime.readTurnOutcome(f.thread.nativeThreadId,turn.nativeTurnId))?.status,'inProgress');
   assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 }
 assert.deepEqual(f.requests.filter(r=>r.method==='session/prompt').map(r=>r.params),['wait','steer this turn','steer this turn'].map(text=>({sessionId:'synthetic-session',prompt:[{type:'text',text}]})));
 assert.equal(f.requests.some(r=>r.method==='_x.ai/interject'),false);
 await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const terminal=f.events.filter(e=>e.type==='turn.completed');
 assert.equal(terminal.length,1);
 assert.equal(terminal[0]?.nativeTurnId,turn.nativeTurnId);
 assert.equal((terminal[0]?.payload.turn as {status:string}).status,'interrupted');
 await assert.rejects(f.runtime.steerTurn(f.thread,turn.nativeTurnId,'late'),{code:'TURN_PRECONDITION_FAILED'});
});

for (const supportsImages of [false, true]) test(`Antigravity image steering follows the active connection capability (${supportsImages})`,async t=>{
 const f=await fixture(t,'antigravity',supportsImages);
 const turn=await f.runtime.startTurn(f.thread,f.project,'wait');
 await until(()=>f.requests.some(r=>r.method==='session/prompt'));
 const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
 const steer=f.runtime.steerTurn(f.thread,turn.nativeTurnId,'steer this turn','image-message',['data:image/png;base64,'+data]);
 if(supportsImages){
   assert.equal((await steer).nativeTurnId,turn.nativeTurnId);
   assert.deepEqual(f.requests.filter(r=>r.method==='session/prompt').at(-1)?.params,{
     sessionId:'synthetic-session',prompt:[{type:'text',text:'steer this turn'},{type:'image',mimeType:'image/png',data}],
   });
 }else{
   await assert.rejects(steer,{code:'AGENT_IMAGE_UNSUPPORTED'});
   assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,1);
 }
 assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
});
test('other ACP providers cannot borrow Grok native steering',async t=>{
 const f=await fixture(t,'qwen');assert.equal(f.runtime.availability.capabilities.steer,false);
 await assert.rejects(f.runtime.steerTurn(f.thread,'turn','hello'),/unavailable/);
});

test('Cursor terminal discovery, takeover and continuation keep provider, native ID and config root',async t=>{
 const f=await fixture(t,'cursor');await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 f.setTerminalRows([{id:'synthetic-session',cwd:f.project.root,title:'Terminal Cursor session',root:f.project.root,directory:f.project.root,database:join(f.project.root,'native.db'),updatedAt:1}]);
 const rows=await f.runtime.listThreads();assert.equal(rows.find(r=>r.nativeThreadId===f.thread.nativeThreadId)?.title,'Terminal Cursor session');
 assert.equal(f.prepared.length,0,'Discovery is read-only');
 f.setOwnershipFailure(new AgentError('PROVIDER_NATIVE_BUSY','Native terminal still open'));
 await assert.rejects(f.runtime.resumeThread(f.thread.nativeThreadId,f.project),{code:'PROVIDER_NATIVE_BUSY'});assert.equal(f.prepared.length,0);
 f.setOwnershipFailure(undefined);
 const resumed=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.equal(resumed.nativeThreadId,f.thread.nativeThreadId);assert.ok(JSON.stringify(resumed.history.items).includes('Retained history'));
 assert.equal(f.environments.at(-1)?.CURSOR_CONFIG_DIR,f.project.root);assert.deepEqual(f.prepared,['synthetic-session']);
 await f.runtime.startTurn(f.thread,f.project,'hello');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.every(e=>e.nativeThreadId===f.thread.nativeThreadId));
});


test('Cursor native config survives resume, applies before prompt, and never borrows Grok settings',async t=>{
 const f=await fixture(t,'cursor');
 await f.runtime.listThreads();
 assert.equal(f.runtime.availability.cursorModels?.[0]?.name,'Cursor test model');
 const resumed=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.ok((resumed.rawSummary?.cursorOptions as unknown[])?.length);
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'cursor-settings',undefined,{options:{model:'unknown'}}),{code:'CURSOR_OPTION_UNAVAILABLE'});
 assert.equal(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='userMessage'),false);
 await f.runtime.startTurn(f.thread,f.project,'cursor-settings',undefined,{options:{model:'grok-4',mode:'plan'}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const options=f.events.find(e=>e.type==='turn.completed')?.payload.cursorOptions as Array<{id:string;current:string}>;
 assert.equal(options.find(o=>o.id==='mode')?.current,'plan');
 assert.equal(f.events.some(e=>e.type==='thread.usage'),false);
});

test('Cursor per-session allow uses one-time native permissions; resets on next turn',async t=>{
 const f=await fixture(t,'cursor');
 await f.runtime.startTurn(f.thread,f.project,'permission',undefined,{permissionMode:'always'});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.approvals.length,0);
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"one"')));
 assert.ok(!f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"all"')));
 await f.runtime.startTurn(f.thread,f.project,'permission');
 await until(()=>f.approvals.length===1);
 await f.runtime.respondApproval(f.approvals[0]!,'decline');
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
});


test('Cursor flat per-turn usage accumulates actual counts instead of losing equal consecutive turns',async t=>{
 const f=await fixture(t,'cursor');
 for(let i=1;i<=2;i++){
  await f.runtime.startTurn(f.thread,f.project,'tools');
  await until(()=>f.events.filter(e=>e.type==='turn.completed').length===i);
 }
 const usage=f.events.filter(e=>e.type==='thread.usage').map(e=>e.payload.usage as {total:{totalTokens:number};last:{totalTokens:number}});
 assert.deepEqual(usage.map(u=>u.total.totalTokens),[5,10]);
 assert.deepEqual(usage.map(u=>u.last.totalTokens),[5,5]);
});

test('Cursor quota cache survives only same-credential account-query outages and clears on native auth failure',async()=>{
 let identity='a',outage=false,authFailure=false;
 const quota={observedAt:new Date().toISOString(),windows:[]};
 const runtime=new AcpRuntime('cursor',{} as AppServerCallbacks,'quota-audit',{
  detect:async()=>({executable:process.execPath,prefix:[],version:'mock'}),
  readCursorQuota:async options=>{options?.onIdentity?.(identity);if(outage)throw Error('offline');return quota;},
  connection:()=>({start(){},close(){},call:async(method:string)=>{if(authFailure)throw new AgentError('ACP_REMOTE_ERROR','Native request rejected (-32000)');return method==='initialize'?{protocolVersion:1,agentCapabilities:{}}:{models:[]};}} as unknown as AcpConnection)
 });
 await runtime.listThreads();assert.equal(runtime.availability.cursorQuota,quota);
 outage=true;Reflect.set(runtime,'quotaCheckedAt',0);await runtime.listThreads();assert.equal(runtime.availability.cursorQuota,quota);
 identity='b';Reflect.set(runtime,'quotaCheckedAt',0);await runtime.listThreads();assert.equal(runtime.availability.cursorQuota,undefined);
 outage=false;Reflect.set(runtime,'quotaCheckedAt',0);await runtime.listThreads();assert.equal(runtime.availability.cursorQuota,quota);
 authFailure=true;await assert.rejects(runtime.listThreads());assert.equal(runtime.availability.state,'login_required');assert.equal(runtime.availability.cursorQuota,undefined);
});

test('Grok management binds native identity and cwd; input history and memory use native spelling',async t=>{
 const f=await fixture(t,'grok');
 await f.runtime.manageGrok(f.thread,f.project,{operation:'history.list',arguments:{}});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/prompt_history')?.params,{cwd:f.project.root,filter_session_id:'synthetic-session'});
 await f.runtime.manageGrok(f.thread,f.project,{operation:'memory.flush',arguments:{},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/memory/flush')?.params,{session_id:'synthetic-session'});
 await f.runtime.manageGrok(f.thread,f.project,{operation:'session.fork',arguments:{},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/session/fork')?.params,{sourceSessionId:'synthetic-session',sourceCwd:f.project.root,newCwd:f.project.root});
});
test('Grok stop cannot target an unlisted task or another parent subagent',async t=>{
 const f=await fixture(t,'grok');
 await f.children[0]!.call('_test/background',{active:true});
 for(const [operation,args] of [['task.stop',{taskId:'unknown'}],['subagent.stop',{subagentId:'other-child'}]] as const)await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation,arguments:args,confirmed:true}),{code:'GROK_TARGET_CHANGED'});
 assert.equal(f.requests.some(r=>r.method==='_x.ai/task/kill'||r.method==='_x.ai/subagent/cancel'),false);
 await f.runtime.manageGrok(f.thread,f.project,{operation:'subagent.stop',arguments:{subagentId:'owned-child'},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/subagent/cancel')?.params,{subagentId:'owned-child'});
});
test('Grok memory deletion requires a complete current preview and is single use',async t=>{
 const f=await fixture(t,'grok');
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'memory.forget',arguments:{path:'/native-memory.md',expectedContentHash:'0'.repeat(64)},confirmed:true}),{code:'GROK_MEMORY_PREVIEW_REQUIRED'});
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'memory.preview',arguments:{path:'/other-secret'}}),{code:'GROK_TARGET_CHANGED'});
 const result=await f.runtime.manageGrok(f.thread,f.project,{operation:'memory.preview',arguments:{path:'/native-memory.md'}});
 const hash=/expectedContentHash: ([a-f0-9]{64})/.exec(result.rows[0]!.detail)![1]!;
 const op={operation:'memory.forget',arguments:{path:'/native-memory.md',expectedContentHash:hash},confirmed:true};
 await f.runtime.manageGrok(f.thread,f.project,op);
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,op),{code:'GROK_MEMORY_PREVIEW_REQUIRED'});
 assert.equal(f.requests.filter(r=>r.method==='_x.ai/memory/forget').length,1);
});
test('Grok rewind respects checkpoint scope and never forces file conflicts',async t=>{
 const f=await fixture(t,'grok');
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'rewind.execute',arguments:{targetPromptIndex:1,mode:'all'},confirmed:true}),{code:'GROK_TARGET_CHANGED'});
 await f.runtime.manageGrok(f.thread,f.project,{operation:'rewind.execute',arguments:{targetPromptIndex:1,mode:'conversation_only'},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/rewind/execute')?.params,{sessionId:'synthetic-session',targetPromptIndex:1,mode:'conversation_only',force:false});
});
test('Grok MCP form waits for explicit input and returns the native primitive result',async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,'grok-form');
 await until(()=>f.approvals.length===1);assert.equal(f.events.some(e=>e.type==='turn.completed'),false);
 assert.equal(f.approvals[0]?.method,'item/tool/requestUserInput');
 await f.runtime.respondInput(f.approvals[0]!,{enabled:{answers:['false']}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const item=f.events.find(e=>e.type==='item.completed'&&(e.payload.item as {type?:string}|undefined)?.type==='agentMessage')?.payload.item as {text?:string}|undefined;assert.deepEqual(JSON.parse(String(item?.text)),{outcome:'accept',content:{enabled:false}});
});

test('Grok native background work fences environment changes even after the foreground turn ends',async t=>{
 const f=await fixture(t,'grok');await f.children[0]!.call('_test/background',{active:true});
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'session.compact',arguments:{},confirmed:true}),{code:'HOST_BUSY'});
 assert.equal(f.requests.some(r=>r.method==='_x.ai/compact_conversation'),false);
 await f.runtime.manageGrok(f.thread,f.project,{operation:'task.stop',arguments:{taskId:'owned-task'},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/task/kill')?.params,{sessionId:'synthetic-session',taskId:'owned-task'});
});

test('Grok goals wait for the new handshake and context windows use the selected native model',async t=>{
 const f=await fixture(t,'grok');await f.runtime.unsubscribeThread(f.thread.nativeThreadId);f.runtime.availability.commands=[];
 await f.runtime.startTurn(f.thread,f.project,'do the task',undefined,{model:'grok-4',contextWindow:500000},undefined,{goal:'Finish the synthetic task'});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.deepEqual(f.requests.find(r=>r.method==='session/set_model')?.params,{sessionId:'synthetic-session',modelId:'grok-4',_meta:{contextWindow:500000}});
 assert.deepEqual((f.requests.find(r=>r.method==='session/prompt')?.params as {prompt:unknown}).prompt,[{type:'text',text:'/goal Finish the synthetic task\ndo the task'}]);
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'do not send',undefined,{model:'grok-4',contextWindow:123456}),{code:'GROK_OPTION_UNAVAILABLE'});
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,1);
});
test('Grok startup settings apply to new sessions and never overwrite a resumed native session',async t=>{
 const f=await fixture(t,'grok');await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 await f.runtime.createThread(f.project,undefined,undefined,{rules:'Keep changes focused',agentProfile:'reviewer'});
 const creations=f.requests.filter(r=>r.method==='session/new');assert.deepEqual((creations.at(-1)?.params as {_meta:unknown})._meta,{rules:'Keep changes focused',agentProfile:'reviewer'});
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{rules:'Never replace existing instructions'});await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(Object.hasOwn(f.requests.find(r=>r.method==='session/load')?.params as object,'_meta'),false);
});

test('worktree operations bind native ownership and project root; merges never overwrite conflicts',async t=>{
 const f=await fixture(t,'grok'),path=join(f.project.root,'worktree');await mkdir(path);
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'worktrees.apply',arguments:{worktreePath:'/another/project'},confirmed:true}),{code:'GROK_TARGET_CHANGED'});
 assert.equal(f.requests.some(r=>r.method==='_x.ai/git/worktree/apply'),false);
 await f.runtime.manageGrok(f.thread,f.project,{operation:'worktrees.diff',arguments:{worktreePath:path}});
 assert.equal((f.requests.find(r=>r.method==='_x.ai/git/diffs')?.params as {gitRoot:string}).gitRoot,path);
 await f.runtime.manageGrok(f.thread,f.project,{operation:'worktrees.apply',arguments:{worktreePath:path},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/git/worktree/apply')?.params,{sessionId:'synthetic-session',worktreePath:path,mode:'merge'});
 await f.runtime.manageGrok(f.thread,f.project,{operation:'git.commit',arguments:{message:'Explicit synthetic commit'},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/git/commit')?.params,{sessionId:'synthetic-session',message:'Explicit synthetic commit',amend:false,push:false,sync:false,signoff:false});
});
test('subagent results cannot disclose another parent session',async t=>{
 const f=await fixture(t,'grok');
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'subagent.get',arguments:{subagentId:'another-child'}}),{code:'GROK_TARGET_CHANGED'});
 const result=await f.runtime.manageGrok(f.thread,f.project,{operation:'subagent.get',arguments:{subagentId:'owned-child'}});
 assert.equal(result.rows[0]?.status,'completed');assert.match(result.rows[0]!.detail,/output: result/);
});

test('Grok prompts preserve native search defaults unless the user explicitly changes or clears them',async t=>{
 const f=await fixture(t,'grok');
 for(const settings of [undefined,{xSearch:{fromDate:'2026-10-01'}},{xSearch:null}]){
  const n=f.events.filter(e=>e.type==='turn.completed').length;
  await f.runtime.startTurn(f.thread,f.project,'hello',undefined,settings);await until(()=>f.events.filter(e=>e.type==='turn.completed').length===n+1);
 }
 const params=f.requests.filter(r=>r.method==='session/prompt').map(r=>r.params as Record<string,unknown>);
 assert.equal(params[0]!._meta,undefined);
 assert.deepEqual(params[1]!._meta,{toolOverrides:{xSearch:{dateBound:{fromDate:'2026-10-01'}}}});
 assert.deepEqual(params[2]!._meta,{toolOverrides:{xSearch:null}});
});


test('Grok restores auto permissions on each new connection and explicit default clears them',async t=>{
 const f=await fixture(t,'grok');
 for(const mode of ['auto','default'] as const){
  await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
  await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{permissionMode:mode,mode:'default'});
  await until(()=>f.events.filter(e=>e.type==='turn.completed').length===(mode==='auto'?1:2));
  const request=f.requests.filter(r=>r.method==='_x.ai/yolo_mode_changed').at(-1)!;
  assert.deepEqual(request.params,{yolo_mode:false,auto_mode:mode==='auto',permission_mode:mode==='auto'?'auto':'ask'});
  assert.ok(f.launches.at(-1)?.includes('--no-leader'));
  const state=f.events.filter(e=>e.type==='turn.completed').at(-1)?.payload.grokState as Record<string,unknown>;
  assert.equal(state.permissionRequested,mode);assert.equal(state.permissionStatus,'requested');assert.equal(state.mode,'default');
 }
 assert.ok(f.requests.filter(r=>r.method==='session/load').every(r=>!r.params._meta));
});
test('verified Grok permission changes reconnect only when crossing always-allow',async t=>{
 const f=await fixture(t,'grok');
 const base=f.counts.connections;
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{permissionMode:'auto'});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 const kept=f.counts.connections;
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{permissionMode:'default'});
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
 assert.equal(f.counts.connections,kept);
 assert.equal(f.counts.connections,base);
 const notices=f.requests.filter(r=>r.method==='_x.ai/yolo_mode_changed');
 assert.deepEqual(notices.map(r=>r.params.permission_mode),['auto','ask']);
 const beforeAlways=f.counts.connections;
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{permissionMode:'always'});
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===3);
 assert.ok(f.counts.connections>beforeAlways);
 assert.ok(f.launches.at(-1)?.includes('--always-approve'));
 const beforeUnset=f.counts.connections;
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{mode:'default'});
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===4);
 assert.ok(f.counts.connections>beforeUnset);
 assert.equal(f.launches.at(-1)?.includes('--always-approve'),false);
 const notified=f.requests.filter(r=>r.method==='_x.ai/yolo_mode_changed').length;
 await f.runtime.startTurn(f.thread,f.project,'hello');
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===5);
 assert.equal(f.requests.filter(r=>r.method==='_x.ai/yolo_mode_changed').length,notified);
 assert.equal(f.counts.connections,beforeUnset+1);
});
test('Grok never sends a prompt after an unconfirmed model or rejected plan switch',async t=>{
 const f=await fixture(t,'grok');
 await f.children[0]!.call('_test/control',{ignoreConfig:true});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{model:'grok-4.6'}),{code:'GROK_CONFIG_UNCONFIRMED'});
 await f.children[0]!.call('_test/control',{invalidMode:true});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{mode:'plan'}),{code:'GROK_CONFIG_UNCONFIRMED'});
 await f.children[0]!.call('_test/control',{rejectMode:true});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'hello',undefined,{mode:'plan'}),{code:'ACP_REMOTE_ERROR'});
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
});
test('Grok extended controls bind listed skills, MCP servers and tools to the owned session',async t=>{
 const f=await fixture(t,'grok');
 const manage=(operation:string,args:Record<string,string>)=>f.runtime.manageGrok(f.thread,f.project,{operation,arguments:args,confirmed:true});
 await manage('skills.disable',{skillName:'owned-skill'});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/skills/toggle')?.params,{cwd:f.project.root,name:'owned-skill',enabled:false});
 await assert.rejects(manage('skills.enable',{skillName:'foreign'}),{code:'GROK_TARGET_CHANGED'});
 await manage('mcp.disable',{serverName:'owned-server'});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/mcp/toggle')?.params,{session_id:'synthetic-session',server_name:'owned-server',enabled:false});
 await manage('mcp.tool.enable',{serverName:'owned-server',toolName:'owned-tool'});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/mcp/toggle_tool')?.params,{session_id:'synthetic-session',server_name:'owned-server',tool_name:'owned-tool',enabled:true});
 await assert.rejects(manage('mcp.tool.disable',{serverName:'owned-server',toolName:'foreign'}),{code:'GROK_TARGET_CHANGED'});
 await assert.rejects(manage('mcp.disable',{serverName:'foreign'}),{code:'GROK_TARGET_CHANGED'});
 const workflows=await f.runtime.manageGrok(f.thread,f.project,{operation:'workflows.list',arguments:{}});
 assert.ok(workflows.rows.some(r=>r.name==='review'));
});
test('Grok staging never stages a directory or an implicit whole repository',async t=>{
 const f=await fixture(t,'grok');await writeFile(join(f.project.root,'one.txt'),'one');await mkdir(join(f.project.root,'directory'));
 await f.runtime.manageGrok(f.thread,f.project,{operation:'git.stage',arguments:{filePath:'one.txt'},confirmed:true});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/git/stage')?.params,{sessionId:'synthetic-session',gitRoot:f.project.root,paths:['one.txt']});
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'git.stage',arguments:{filePath:'directory'},confirmed:true}),{code:'GROK_TARGET_CHANGED'});
});
test('Grok file inspection bounds native pages and rejects symlinks outside the workspace',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t,'grok');await writeFile(join(f.project.root,'note.txt'),'note');
 await symlink(tmpdir(),join(f.project.root,'outside'));
 await f.runtime.manageGrok(f.thread,f.project,{operation:'files.list',arguments:{filePath:'.',offset:50}});
 assert.deepEqual(f.requests.find(r=>r.method==='_x.ai/fs/list')?.params,{sessionId:'synthetic-session',path:f.project.root,offset:50,depth:1,limit:50,followSymlinks:false,respectGitIgnore:true});
 await f.runtime.manageGrok(f.thread,f.project,{operation:'files.read',arguments:{filePath:'note.txt',offset:0}});
 assert.equal(f.requests.find(r=>r.method==='_x.ai/fs/read_file')?.params.maxBytes,4000);
 await assert.rejects(f.runtime.manageGrok(f.thread,f.project,{operation:'files.list',arguments:{filePath:'outside',offset:0}}),{code:'GROK_TARGET_CHANGED'});
});

test('image interjections are verified for 1.0.70 without enabling unknown versions',async t=>{
 assert.equal(grokImageInterjection('grok 1.0.70 (build)',true),true);
 assert.equal(grokImageInterjection('grok 1.0.62 (build)',true),true);
 assert.equal(grokImageInterjection('grok 1.0.71 (build)',true),false);
 assert.equal(grokImageInterjection('grok 1.0.70 (build)',false),false);
 const f=await fixture(t,'grok',true);
 const turn=await f.runtime.startTurn(f.thread,f.project,'wait');
 const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
 await f.runtime.steerTurn(f.thread,turn.nativeTurnId,'image','image-message',[image]);
 assert.equal((f.requests.filter(r=>r.method==='_x.ai/interject').at(-1)?.params.content as {type:string}[])[1]?.type,'image');
 await f.runtime.steerTurn(f.thread,turn.nativeTurnId,'finish');await until(()=>f.events.some(e=>e.type==='turn.completed'));
});

for(const [answer,result] of [
 ['批准计划并开始执行',{outcome:'approved'}],['暂不执行，继续计划',{outcome:'cancelled'}],
 ['放弃本次计划',{outcome:'abandoned'}],['Add error handling',{outcome:'cancelled',feedback:'Add error handling'}],
] as const)test(`Grok plan review requires explicit consent: ${answer}`,async t=>{
 const f=await fixture(t,'grok');
 await f.runtime.startTurn(f.thread,f.project,'grok-plan',undefined,{mode:'plan',permissionMode:'always'});
 await until(()=>f.approvals.length===1);
 const approval=f.approvals[0]!;
 assert.equal(approval.method,'item/tool/requestUserInput');assert.match(String(approval.params.planContent),/Create hello.txt/);
 assert.equal(f.events.some(e=>e.type==='turn.completed'),false,'Always-approve must not approve implementation');
 await assert.rejects(f.runtime.respondApproval(approval,'accept'),{code:'INPUT_REQUIRED'});
 await assert.rejects(f.runtime.respondInput({...approval,actionHash:'changed'},{grok_plan_review:{answers:[answer]}}),{code:'APPROVAL_STALE'});
 await f.runtime.respondInput(approval,{grok_plan_review:{answers:[answer]}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string}|undefined)?.text===JSON.stringify(result)));
 assert.equal((f.events.find(e=>e.type==='turn.completed')?.payload.grokState as {mode?:string}).mode,answer==='批准计划并开始执行'||answer==='放弃本次计划'?'default':'plan');
 await assert.rejects(f.runtime.respondInput(approval,{grok_plan_review:{answers:[answer]}}),{code:'APPROVAL_STALE'});
});
for(const prompt of ['grok-plan-large','grok-plan-empty'])test(`Grok refuses approval without a complete bounded plan: ${prompt}`,async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,prompt);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.approvals.length,0);
 assert.ok(f.events.some(e=>e.type==='item.completed'&&String((e.payload.item as {text?:string}|undefined)?.text).includes('"outcome":"cancelled"')));
});
test('Grok plan cancellation returns native cancelled and invalidates pending consent',async t=>{
 const f=await fixture(t,'grok');const turn=await f.runtime.startTurn(f.thread,f.project,'grok-plan');
 await until(()=>f.approvals.length===1);await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 await assert.rejects(f.runtime.respondInput(f.approvals[0]!,{grok_plan_review:{answers:['批准计划并开始执行']}}),{code:'APPROVAL_STALE'});
});

for(const [answer,result] of [['SQLite',{outcome:'accepted',answers:{'Which database?':['SQLite']}}],['Postgres',{outcome:'accepted',answers:{'Which database?':['Other']},annotations:{'Which database?':{notes:'Postgres'}}}]] as const)test(`Grok interview preserves native question keys and freeform annotations: ${answer}`,async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,'grok-question',undefined,{permissionMode:'auto'});
 await until(()=>f.approvals.length===1);
 await f.runtime.respondInput(f.approvals[0]!,{grok_question_0:{answers:[answer]}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text===JSON.stringify(result)));
});
test('Grok interview treats a null multi-select flag as unset and still shows the question',async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,'grok-question-null');
 await until(()=>f.approvals.length===1);
 assert.equal((f.approvals[0]!.params.questions as Array<{multi?:boolean}>)[0]?.multi,undefined);
 await f.runtime.respondInput(f.approvals[0]!,{grok_question_0:{answers:['SQLite']}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text===JSON.stringify({outcome:'accepted',answers:{'Which database?':['SQLite']}})));
});
test('Grok multi-select interview returns chosen labels and one free-text note',async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,'grok-question-multi');
 await until(()=>f.approvals.length===1);
 assert.equal((f.approvals[0]!.params.questions as Array<{multi?:boolean}>)[0]?.multi,true);
 await f.runtime.respondInput(f.approvals[0]!,{grok_question_0:{answers:['SQLite','Postgres','My own database']}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text===JSON.stringify({outcome:'accepted',answers:{'Which databases?':['SQLite','Postgres','Other']},annotations:{'Which databases?':{notes:'My own database'}}})));
});
test('Grok interview option previews are cancelled instead of answered',async t=>{
 const f=await fixture(t,'grok');await f.runtime.startTurn(f.thread,f.project,'grok-question-preview');
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.approvals.length,0);
 assert.ok(f.events.some(e=>e.type==='item.completed'&&String((e.payload.item as {text?:string}|undefined)?.text).includes('"outcome":"cancelled"')));
});

test('unverified Grok versions cannot silently ignore explicit auto or ask-mode requests',async t=>{
 const f=await fixture(t,'grok',false,0,'grok 1.0.71 (unverified)');
 for(const permissionMode of ['default','auto'] as const)await assert.rejects(f.runtime.startTurn(f.thread,f.project,'must not run',undefined,{permissionMode}),{code:'GROK_PERMISSION_UNAVAILABLE'});
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
 await f.runtime.startTurn(f.thread,f.project,'hello');await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.requests.some(r=>r.method==='_x.ai/yolo_mode_changed'),false,'No native-setting override is inferred');
});

test('Grok accepts a successful mode acknowledgement before its asynchronous mode notification',async t=>{
 const f=await fixture(t,'grok');await f.children[0]!.call('_test/control',{deferredMode:true});
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{mode:'default'});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.requests.some(r=>r.method==='session/set_mode'&&r.params.modeId==='default'));
 assert.equal((f.events.find(e=>e.type==='turn.completed')?.payload.grokState as {mode:string}).mode,'default');
});

test('Antigravity uses official ACP, confirms native options and preserves permission prompts',async t=>{
 const f=await fixture(t,'antigravity');
 assert.deepEqual(f.launches[0]?.slice(1),['acp']);
 const init=f.requests.find(r=>r.method==='initialize')!;
 assert.deepEqual(init.params.clientCapabilities,{});
 assert.equal((init.params.clientInfo as {name:string}).name,'agentfleets');
 assert.equal(f.requests.some(r=>r.method==='authenticate'),false);
 const resumed=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.ok(Array.isArray(resumed.rawSummary.antigravityOptions));
 assert.equal(f.runtime.availability.capabilities.models,true);
 await f.runtime.startTurn(f.thread,f.project,'cursor-settings',undefined,{options:{model:'grok-4.6',reasoning_effort:'high'}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.deepEqual(f.requests.filter(r=>r.method==='session/set_config_option').map(r=>r.params.configId),['model','reasoning_effort']);
 assert.ok(Array.isArray(f.events.find(e=>e.type==='turn.completed')?.payload.antigravityOptions));
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'never send',undefined,{options:{model:'not-advertised'}}),{code:'ACP_OPTION_UNAVAILABLE'});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'never send',undefined,{permissionMode:'always'}),{code:'PROVIDER_INPUT_UNAVAILABLE'});
 await f.runtime.startTurn(f.thread,f.project,'permission');await until(()=>f.approvals.length===1);
 await f.runtime.respondApproval(f.approvals[0]!,'accept');await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"one"')));
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 const restored=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.equal(restored.history.items[0]?.item?.text,'Retained history');
 assert.equal(f.requests.some(r=>r.method==='session/resume'),false,'history must be loaded, not silently omitted');
});

test('Antigravity changes the terminal sandbox on the same session and retains native approval', {skip:process.platform!=='linux'}, async t=>{
 let sandboxRequired=false;
 const f=await fixture(t,'antigravity',false,0,undefined,{
  readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:sandboxRequired}),
 });
 const settings={terminalSandbox:'off',options:{mode:'auto'}} as const;
 await f.runtime.startTurn(f.thread,f.project,'permission',undefined,settings);
 await until(()=>f.approvals.length===1);
 assert.deepEqual(f.launches.at(-1)?.slice(1),['acp','--sandbox=false']);
 assert.ok(f.requests.some(r=>r.method==='session/resume'&&r.params.sessionId==='synthetic-session'));
 const beforePrompt=f.requests.findIndex(r=>r.method==='session/prompt');
 assert.equal(f.requests.slice(0,beforePrompt).find(r=>r.method==='session/set_config_option')?.params.value,'default');
 await f.runtime.respondApproval(f.approvals[0]!,'accept');
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===1);

 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,settings);
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
 assert.equal(f.launches.length,2,'Retain the writer while its launch setting is unchanged');
 await f.runtime.startTurn(f.thread,f.project,'hello',undefined,{options:{mode:'auto'}});
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===3);
 assert.deepEqual(f.launches.at(-1)?.slice(1),['acp']);
 assert.equal(f.requests.filter(r=>r.method==='session/set_config_option').at(-1)?.params.value,'auto');

 sandboxRequired=true;
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'not sent',undefined,settings),{code:'ANTIGRAVITY_SANDBOX_REQUIRED'});
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,3);
 assert.equal(f.launches.length,3);

 sandboxRequired=false;
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 await f.runtime.createThread(f.project,undefined,undefined,settings);
 await f.runtime.startTurn(f.thread,f.project,'first prompt',undefined,settings);
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===4);
 assert.deepEqual(f.launches.at(-1)?.slice(1),['acp','--sandbox=false']);
 assert.equal(f.launches.length,4,'Use the desired launch arguments from the first prompt');
});

test('Antigravity launches Turbo explicitly and drops its native permission flag on the same conversation', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{
  readAntigravitySandboxSettings:async()=>'{}',
 });
 const off={terminalSandbox:'off'} as const;
 const turbo={...off,toolPermission:'always-proceed'} as const;
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 await f.runtime.createThread(f.project,undefined,undefined,turbo);
 const turboArgs=['acp','--sandbox=false','--dangerously-skip-permissions'];
 assert.deepEqual(f.launches.at(-1)?.slice(1),turboArgs);
 for(const [settings,args] of [[turbo,turboArgs],[off,['acp','--sandbox=false']],[turbo,turboArgs],[{options:{mode:'auto'}},['acp']]] as const){
   const turn=await f.runtime.startTurn(f.thread,f.project,'hello',undefined,settings);
   await until(()=>f.events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
   assert.deepEqual(f.launches.at(-1)?.slice(1),args);
 }
});

test('native Request Review and Default apply isolated CLI settings and refresh changed host rules', {skip:process.platform!=='linux'}, async t=>{
 const root=await mkdtemp(join(tmpdir(),'agy-host-settings-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'settings.json');
 const host={toolPermission:'always-proceed',permissions:{deny:['command(example)']}};
 await writeFile(file,JSON.stringify(host));
 let sandbox=true;
 const f=await fixture(t,'antigravity',false,0,undefined,{
   createAntigravityPermissionProfile:policy=>createAntigravityPermissionProfile(policy,root),
   linuxSandboxAvailable:async()=>sandbox,readAntigravitySandboxSettings:async()=>'{}',
 });
 const review={terminalSandbox:'off',toolPermission:'request-review'} as const;
 const defaults={toolPermission:'proceed-in-sandbox'} as const;
 for(const settings of [review,defaults]){
   const turn=await f.runtime.startTurn(f.thread,f.project,'hello',undefined,settings);
   await until(()=>f.events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
   const args=f.launches.at(-1)!;
   assert.ok(args.includes(settings===review?'--sandbox=false':'--sandbox'));
   assert.ok(!args.includes('--dangerously-skip-permissions'));
   const config=JSON.parse(await readFile(join(root,args[args.indexOf('--cli_dir_name')+1]!,'settings.json'),'utf8'));
   assert.equal(config.toolPermission,settings.toolPermission);
   assert.deepEqual(config.permissions,host.permissions);
   assert.equal(config.enableTerminalSandbox,settings===defaults);
 }
 assert.deepEqual(JSON.parse(await readFile(file,'utf8')),host);
 const before=f.launches.length;
 await writeFile(file,JSON.stringify({...host,permissions:{ask:['command(example)']}}));
 const turn=await f.runtime.startTurn(f.thread,f.project,'hello',undefined,defaults);
 await until(()=>f.events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
 assert.equal(f.launches.length,before+1);
 sandbox=false;
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'must not send',undefined,defaults),{code:'ANTIGRAVITY_SANDBOX_UNAVAILABLE'});
});

test('Antigravity can approve an unsandboxed command once only after an explicit session opt-in', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{
  readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false}),
 });
 const off={terminalSandbox:'off'} as const;
 const optedIn={...off,autoApproveUnsandboxed:true} as const;
 await f.runtime.startTurn(f.thread,f.project,'terminal permission',undefined,optedIn);
 await until(()=>f.approvals.length===1);
 const command=f.approvals[0]!;
 assert.equal(command.params.assistedAutoTurnId,command.nativeTurnId);
 assert.equal(command.params.assistedAutoSandboxOff,true);
 assert.equal(command.params.command,'printf test');
 await f.runtime.respondApproval(command,'accept',true);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"one"')));

 for (const [prompt,settings] of [['permission',optedIn],['terminal permission',off]] as const) {
  const count=f.approvals.length;
  await f.runtime.startTurn(f.thread,f.project,prompt,undefined,settings);
  await until(()=>f.approvals.length===count+1);
  const request=f.approvals.at(-1)!;
  assert.equal(request.params.assistedAutoTurnId,undefined);
  await assert.rejects(f.runtime.respondApproval(request,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
  await f.runtime.respondApproval(request,'accept');
  await until(()=>f.events.filter(e=>e.type==='turn.completed').length===count+1);
 }
});

test('Antigravity times only read-only Shopify MCP requests from the native dispatcher when sandbox-off auto approval is enabled', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false})});
 const off={terminalSandbox:'off'} as const;
 const optedIn={...off,autoApproveUnsandboxed:true} as const;
 const input={ServerName:'shopify-toolkit_shopify-store-mcp',ToolName:'shopify_admin_graphql',Arguments:{query:'{ shop { name } }'}};
 const tool={toolCallId:'mcp-test',kind:'execute',name:'call_mcp_tool',title:'MCP Tool shopify_admin_graphql',rawInput:input};
 for(const [request,settings,eligible] of [
   [tool,optedIn,true],
   [{...tool,rawInput:{...input,Arguments:{query:'# comment\nquery Read { shop { ...Name } } fragment Name on Shop { name }'}}},optedIn,true],
   [{...tool,rawInput:{...input,Arguments:{query:'mutation Write { write }'}}},optedIn,false],
   [{...tool,rawInput:{...input,Arguments:{query:'query Read { shop { name } } mutation Write { write }'}}},optedIn,false],
   [{...tool,rawInput:{...input,Arguments:{query:'query Broken {'}}},optedIn,false],
   [{...tool,rawInput:{...input,ServerName:'unrelated-server'}},optedIn,false],
   [{...tool,rawInput:{...input,ToolName:'another_tool'}},optedIn,false],
   [{...tool,rawInput:{...input,CommandLine:'echo unexpected'}},optedIn,false],
   [{title:tool.title},optedIn,false],
   [{...tool,options:[{optionId:'all',kind:'allow_always'}]},optedIn,false],
   [tool,off,false],
 ] as const) {
  const count=f.approvals.length;
  const turn=await f.runtime.startTurn(f.thread,f.project,`mcp permission ${JSON.stringify(request)}`,undefined,settings);
  await until(()=>f.approvals.length===count+1);
  const approval=f.approvals[count]!;
  assert.equal(approval.params.assistedAutoShopifyQuery,eligible?true:undefined);
  assert.equal(approval.params.assistedAutoTurnId,eligible?turn.nativeTurnId:undefined);
  assert.equal(JSON.stringify(approval.params).includes('shop {'),false,'Keep GraphQL arguments out of approval events');
  if(eligible) await f.runtime.respondApproval(approval,'accept',true);
  else {
   await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
   await f.runtime.respondApproval(approval,'cancel');
  }
  await until(()=>f.events.filter(e=>e.type==='turn.completed').length===count+1);
  const reply=eligible?'"optionId":"one"':'"outcome":"cancelled"';
  assert.ok(f.events.some(e=>e.nativeTurnId===turn.nativeTurnId&&String((e.payload.item as {text?:string})?.text).includes(reply)));
 }
});

test('Antigravity times one-time approval for verified writes and edits in the project', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false})});
 const settings={terminalSandbox:'off',autoApproveUnsandboxed:true} as const;
 const path=join(f.project.root,'sample.ts');
 for (const operation of ['create','existing']) {
  if(operation==='existing')await writeFile(path,'before');
  const count=f.approvals.length;
  const turn=await f.runtime.startTurn(f.thread,f.project,'project edit '+operation,undefined,settings);
  await until(()=>f.approvals.length===count+1);
  const approval=f.approvals[count]!;
  assert.equal(approval.params.assistedAutoTurnId,turn.nativeTurnId);
  assert.equal(approval.params.assistedAutoProjectEdit,true);
  assert.deepEqual(approval.params.paths,[path]);
  await f.runtime.respondApproval(approval,'accept',true);
  await until(()=>f.events.filter(event=>event.type==='turn.completed').length===count+1);
  assert.ok(f.events.some(event=>event.nativeTurnId===turn.nativeTurnId&&String((event.payload.item as {text?:string})?.text).includes('"optionId":"one"')));
 }
 const count=f.approvals.length;
 const turn=await f.runtime.startTurn(f.thread,f.project,'project edit existing',undefined,settings);
 await until(()=>f.approvals.length===count+1);
 const approval=f.approvals[count]!;
 await rm(path);
 await symlink(join(f.project.root,'peer.cjs'),path);
 await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'ANTIGRAVITY_EDIT_TARGET_CHANGED'});
 await until(()=>f.events.filter(event=>event.type==='turn.completed').length===count+1);
 assert.ok(f.events.some(event=>event.nativeTurnId===turn.nativeTurnId&&String((event.payload.item as {text?:string})?.text).includes('"outcome":"cancelled"')));
});

test('Antigravity times one-time approval for ordinary reads in the project and tracked reads in a Git worktree', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false})});
 const settings={terminalSandbox:'off',autoApproveUnsandboxed:true} as const;
 const root=f.project.root;
 const sibling=root+'-release';
 const unrelated=root+'-outside';
 t.after(async()=>{await Promise.all([rm(sibling,{recursive:true,force:true}),rm(unrelated,{recursive:true,force:true})]);});
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
 git('init','-q');
 await writeFile(join(root,'sample.ts'),'fixture');
 await writeFile(join(root,'.env'),'fixture');
 git('add','-f','--','sample.ts','.env');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 git('worktree','add','--detach','-q',sibling);
 await writeFile(join(sibling,'untracked.ts'),'fixture');
 await mkdir(unrelated);
 await writeFile(join(unrelated,'sample.ts'),'fixture');
 await symlink(join(unrelated,'sample.ts'),join(root,'link.ts'));
 const request=async (path:string)=>{
  const count=f.approvals.length;
  const turn=await f.runtime.startTurn(f.thread,f.project,'file read '+path,undefined,settings);
  await until(()=>f.approvals.length===count+1);
  return {turn,approval:f.approvals[count]!};
 };
 const complete=async (turnId:string)=>until(()=>f.events.some(event=>event.type==='turn.completed'&&event.nativeTurnId===turnId));

 for(const path of [join(root,'sample.ts'),join(sibling,'sample.ts')]){
  const {turn,approval}=await request(path);
  assert.equal(approval.params.assistedAutoTurnId,turn.nativeTurnId);
  assert.equal(approval.params.assistedAutoProjectRead,true);
  assert.deepEqual(approval.params.paths,[path]);
  await f.runtime.respondApproval(approval,'accept',true);
  await complete(turn.nativeTurnId);
 }
 for(const path of [join(root,'.env'),join(sibling,'.env'),join(sibling,'untracked.ts'),join(unrelated,'sample.ts'),join(root,'link.ts')]){
  const {turn,approval}=await request(path);
  assert.equal(approval.params.assistedAutoTurnId,undefined,path);
  await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
  await f.runtime.respondApproval(approval,'decline');
  await complete(turn.nativeTurnId);
 }
 const target=join(sibling,'sample.ts');
 const {turn,approval}=await request(target);
 await rm(target);
 await symlink(join(unrelated,'sample.ts'),target);
 await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'ANTIGRAVITY_READ_TARGET_CHANGED'});
 await complete(turn.nativeTurnId);
});

test('Antigravity times ordinary file edits and creation on linked branches and rechecks each target at delivery', {skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false})});
 const settings={terminalSandbox:'off',autoApproveUnsandboxed:true} as const;
 const root=f.project.root, linked=root+'-linked', unrelated=root+'-unrelated';
 t.after(async()=>{await Promise.all([rm(linked,{recursive:true,force:true}),rm(unrelated,{recursive:true,force:true})]);});
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
 git('init','-q','-b','main');
 for(const name of ['sample.ts','second.ts','.env','deleted.ts'])await writeFile(join(root,name),'before');
 await writeFile(join(root,'.gitignore'),'ignored/\n');
 git('add','-f','--','sample.ts','second.ts','.env','deleted.ts','.gitignore');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 git('worktree','add','-q','-b','feature',linked);
 await writeFile(join(linked,'untracked.ts'),'before');
 await rm(join(linked,'deleted.ts'));
 await mkdir(unrelated);
 await writeFile(join(unrelated,'sample.ts'),'before');

 const request=async (path:string,operation='edit')=>{
  const count=f.approvals.length;
  const turn=await f.runtime.startTurn(f.thread,f.project,'worktree '+operation+' '+path,undefined,settings);
  await until(()=>f.approvals.length===count+1);
  return {turn,approval:f.approvals[count]!};
 };
 const complete=(turnId:string)=>until(()=>f.events.some(event=>event.type==='turn.completed'&&event.nativeTurnId===turnId));
 const manual=async(path:string,operation='edit')=>{
  const {turn,approval}=await request(path,operation);
  assert.equal(approval.params.assistedAutoTurnId,undefined,path);
  await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
  await f.runtime.respondApproval(approval,'decline');
  await complete(turn.nativeTurnId);
 };
 const target=join(linked,'sample.ts');
 const first=await request(target);
 assert.equal(first.approval.params.assistedAutoTurnId,first.turn.nativeTurnId);
 assert.equal(first.approval.params.assistedAutoProjectEdit,true);
 assert.deepEqual(first.approval.params.paths,[target]);
 await f.runtime.respondApproval(first.approval,'accept',true);
 await complete(first.turn.nativeTurnId);

 for(const path of [join(linked,'.env'),join(linked,'untracked.ts'),join(linked,'deleted.ts'),join(unrelated,'sample.ts')])await manual(path);
 for(const path of ['new.ts','new-folder/child.ts']){
  const created=await request(join(linked,path),'write');
  assert.equal(created.approval.params.assistedAutoTurnId,created.turn.nativeTurnId);
  await f.runtime.respondApproval(created.approval,'accept',true);
  await complete(created.turn.nativeTurnId);
 }
 const second=join(linked,'second.ts');
 const batch=await request([target,second].join('|'),'batch');
 assert.deepEqual(batch.approval.params.paths,[target,second]);
 assert.equal(batch.approval.params.assistedAutoTurnId,batch.turn.nativeTurnId);
 await f.runtime.respondApproval(batch.approval,'accept',true);
 await complete(batch.turn.nativeTurnId);
 for(const path of ['ignored/new.ts','secret.pem','untracked.ts','deleted.ts'])await manual(join(linked,path),'write');
 await manual(target,'delete');
 await manual([target,join(linked,'renamed.ts')].join('|'),'move');
 await manual([target,second].join('|'),'ambiguous');
 await manual([target,join(unrelated,'sample.ts')].join('|'),'batch');
 const collision=await request(join(linked,'collision.ts'),'write');
 assert.equal(collision.approval.params.assistedAutoTurnId,collision.turn.nativeTurnId);
 await writeFile(join(linked,'collision.ts'),'another operation created this file');
 await assert.rejects(f.runtime.respondApproval(collision.approval,'accept',true),{code:'ANTIGRAVITY_EDIT_TARGET_CHANGED'});
 await complete(collision.turn.nativeTurnId);
 const pending=await request(target);
 assert.equal(pending.approval.params.assistedAutoTurnId,pending.turn.nativeTurnId);
 git('-C',linked,'branch','-m','other-feature');
 await assert.rejects(f.runtime.respondApproval(pending.approval,'accept',true),{code:'ANTIGRAVITY_EDIT_TARGET_CHANGED'});
 await complete(pending.turn.nativeTurnId);
 git('-C',linked,'switch','--detach','-q');
 await manual(target);
});

test('Antigravity leaves other native requests available for a manual decision', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'antigravity',false,0,undefined,{readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false})});
 const off={terminalSandbox:'off'} as const;
 const settings={...off,autoApproveUnsandboxed:true} as const;
 const path=join(f.project.root,'sample.ts');
 for (const [shape,selected] of [
  ['outside',settings],['mismatch',settings],['delete',settings],['private',settings],['always only',settings],
  ['existing',off],['linked',settings],
 ] as const) {
  if(shape==='linked')await symlink(join(f.project.root,'peer.cjs'),path);
  const count=f.approvals.length;
  await f.runtime.startTurn(f.thread,f.project,'project edit '+shape,undefined,selected);
  await until(()=>f.approvals.length===count+1);
  const request=f.approvals[count]!;
  assert.equal(request.params.assistedAutoTurnId,undefined,shape);
  await assert.rejects(f.runtime.respondApproval(request,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
  await f.runtime.respondApproval(request,'decline');
  await until(()=>f.events.filter(event=>event.type==='turn.completed').length===count+1);
 }
});

test('Antigravity refuses unconfirmed configuration before sending a prompt',async t=>{
 const f=await fixture(t,'antigravity');
 await f.children[0]!.call('_test/control',{ignoreConfig:true});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'not sent',undefined,{options:{model:'grok-4.6'}}),{code:'ACP_CONFIG_UNCONFIRMED'});
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
});

for(const failure of ['auth','credentials','region','timeout'])test(`Antigravity ${failure} does not immediately repeat failed background probes and supports explicit rescan`,async()=>{
 let connections=0,fail=true;const methods:string[]=[];
 const runtime=new AcpRuntime('antigravity',{} as AppServerCallbacks,'auth-fixture',{
  antigravitySessions:async()=>[],detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.4'}),unoccupied:async()=>{},
  connection:()=>{connections++;return {start(){},close(){},call:async(method:string)=>{
   methods.push(method);
   if(method==='initialize')return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}};
   if(fail)throw failure==='timeout'?new AgentError('ACP_TIMEOUT','Timed out'):new AgentError('ACP_REMOTE_ERROR','Native request rejected (-32000)',failure==='credentials'||failure==='region'?{accessReason:failure}:undefined);
   return {sessions:[]};
  }} as unknown as AcpConnection;}
 });
 await assert.rejects(runtime.listThreads());
 assert.equal(runtime.availability.state,failure==='credentials'?'login_required':failure==='timeout'?'unverified':'ready');
 for(let i=0;i<10;i++)await runtime.listThreads();
 assert.equal(connections,1,'failed probes must not keep reconnecting');
 fail=false;runtime.retryDiscovery();await runtime.listThreads();
 assert.equal(connections,2);assert.equal(runtime.availability.state,'ready');
 assert.equal(methods.some(m=>m==='authenticate'||m==='session/new'||m==='session/prompt'),false);
});


test('Antigravity region rejection is shown in the turn while the provider remains selectable',async t=>{
 const f=await fixture(t,'antigravity');
 await f.children[0]!.call('_test/control',{accessError:{code:-32000,message:'Authentication required',data:{message:'Account ineligible: Your current account is not eligible for Antigravity, because it is not currently available in your location. token=private-fixture'}}});
 const turn=await f.runtime.startTurn(f.thread,f.project,'try once');
 for(let i=0;i<100&&!f.events.some(e=>e.type==='turn.completed');i++)await new Promise(r=>setTimeout(r,10));
 const completed=f.events.find(e=>e.type==='turn.completed');assert.ok(completed);
 assert.equal(completed.nativeTurnId,turn.nativeTurnId);
 assert.equal((completed.payload.turn as {status:string}).status,'failed');
 assert.equal(completed.payload.message,'Antigravity 暂不支持当前账号所在地区。');
 assert.equal(JSON.stringify(completed).includes('private-fixture'),false);
 assert.equal(f.runtime.availability.state,'ready');assert.equal(f.runtime.availability.capabilities.prompt,true);
 assert.equal(f.exits.length,0,'a confirmed rejection must not freeze the session as an unknown result');
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,1,'no automatic retry');
 await f.children[0]!.call('_test/control',{});
 await f.runtime.startTurn(f.thread,f.project,'cursor-settings');
 for(let i=0;i<100&&f.events.filter(e=>e.type==='turn.completed').length<2;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(f.events.filter(e=>e.type==='turn.completed').length,2,'another user message can still be sent');
});

test('Antigravity initial auth_required without detail does not claim logout or readiness',async()=>{
 let connections=0;
 const runtime=new AcpRuntime('antigravity',{} as AppServerCallbacks,'unknown-auth',{
  antigravitySessions:async()=>[],detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.9'}),unoccupied:async()=>{},
  connection:()=>{connections++;return {start(){},close(){},call:async()=>{throw new AgentError('ACP_REMOTE_ERROR','Native request rejected (-32000)');}} as unknown as AcpConnection;}
 });
 await assert.rejects(runtime.listThreads(),{code:'ANTIGRAVITY_AUTH_OR_ACCESS'});
 assert.equal(runtime.availability.state,'unverified');
 assert.equal(runtime.availability.capabilities.prompt,false);
 await runtime.listThreads();assert.equal(connections,1);
});


test('Antigravity merges local empty sessions with ACP, deduplicates and removes deleted summaries',async t=>{
 const f=await fixture(t,'antigravity');
 f.setAntigravityRows([{id:'empty-native',cwd:f.project.root,title:'Antigravity'},{id:'synthetic-session',cwd:f.project.root,title:'Stale title'}]);
 let rows=await f.runtime.listThreads();
 assert.equal(rows.length,2);
 assert.equal(rows.find(r=>r.title==='Synthetic')?.cwd,f.project.root,'ACP summary takes priority over the local summary');
 assert.equal(rows.find(r=>r.title==='Synthetic')?.titleSource,'preview');
 assert.equal(rows.find(r=>r.title==='Antigravity')?.executionState,'idle','a successful native ownership check confirms empty sessions are idle');
 assert.equal(f.requests.some(r=>r.method==='session/prompt'||r.method==='session/load'),false,'discovery never reads history or calls a model');
 await f.runtime.listThreads();assert.equal((await f.runtime.listThreads()).length,2);
 f.setAntigravityRows([]);rows=await f.runtime.listThreads();assert.equal(rows.length,1);
});

test('Antigravity local/ACP workspace conflicts are not silently reassigned',async t=>{
 const f=await fixture(t,'antigravity');
 f.setAntigravityRows([{id:'synthetic-session',cwd:join(f.project.root,'other'),title:'Wrong workspace'}]);
 await assert.rejects(f.runtime.listThreads(),{code:'ANTIGRAVITY_SESSION_CONFLICT'});
 await assert.rejects(f.runtime.listThreads(),{code:'ANTIGRAVITY_SESSION_CONFLICT'});
});

test('Antigravity local discovery survives offline ACP and recovers automatically after a timeout',async t=>{
 let connections=0;
 let now=Date.now(), offline=true;
 t.mock.method(Date,'now',()=>now);
 const local=[{id:'empty-native',cwd:process.cwd(),title:'Antigravity'}];
 const runtime=new AcpRuntime('antigravity',{findManagedThread: () => undefined} as unknown as AppServerCallbacks,'offline-local',{
  antigravitySessions:async()=>local,detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.9'}),
  connection:()=>{connections++;return {start(){},close(){},call:async(method:string)=>{
   if(offline)throw new AgentError('ACP_TIMEOUT','Timed out');
   if(method==='initialize')return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}};
   assert.equal(method,'session/list');
   return {sessions:[]};
  }} as unknown as AcpConnection;}
 });
 assert.equal((await runtime.listThreads()).length,1);
 assert.equal(runtime.availability.state,'unverified');assert.equal(runtime.availability.capabilities.prompt,false);
 local.push({id:'second-native',cwd:process.cwd(),title:'Second'});
 for(let i=0;i<5;i++)assert.equal((await runtime.listThreads()).length,2);
 local.pop();assert.equal((await runtime.listThreads()).length,1,'removed local summaries disappear even while offline');
 assert.equal(connections,1);
 offline=false;now+=59_999;
 await runtime.listThreads();assert.equal(connections,1);
 now+=1;
 assert.equal((await runtime.listThreads()).length,1);
 assert.equal(connections,2);
 assert.equal(runtime.availability.state,'ready');
 assert.equal(runtime.availability.capabilities.create,true);
 assert.equal(runtime.availability.error,undefined);
});


test('Antigravity local discovery follows host ownership instead of permanently reporting unknown',async t=>{
 const f=await fixture(t,'antigravity');
 f.setAntigravityRows([{id:'empty-native',cwd:f.project.root,title:'Empty'}]);
 f.setOwnershipFailure(new AgentError('PROVIDER_NATIVE_BUSY','Native CLI is running'));
 assert.equal((await f.runtime.listThreads()).find(r=>r.title==='Empty')?.executionState,'unknown');
 f.setOwnershipFailure(undefined);
 assert.equal((await f.runtime.listThreads()).find(r=>r.title==='Empty')?.executionState,'idle','after Ctrl+C and process exit the next scan clears unknown');
});

test('Devin uses official ACP, confirms native options and preserves permission prompts',async t=>{
 const f=await fixture(t,'devin');
 assert.deepEqual(f.launches[0]?.slice(1),['acp','--process-model','in-process']);
 const init=f.requests.find(r=>r.method==='initialize')!;
 assert.deepEqual(init.params.clientCapabilities,{});
 assert.equal((init.params.clientInfo as {name:string}).name,'agentfleets');
 assert.equal(f.requests.some(r=>r.method==='authenticate'),false);
 const resumed=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.ok(Array.isArray(resumed.rawSummary.devinOptions));
 assert.equal(f.runtime.availability.capabilities.models,true);
 await f.runtime.startTurn(f.thread,f.project,'cursor-settings',undefined,{options:{model:'grok-4.6',reasoning_effort:'high'}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.deepEqual(f.requests.filter(r=>r.method==='session/set_config_option').map(r=>r.params.configId),['model','reasoning_effort']);
 assert.ok(Array.isArray(f.events.find(e=>e.type==='turn.completed')?.payload.devinOptions));
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'never send',undefined,{options:{model:'not-advertised'}}),{code:'ACP_OPTION_UNAVAILABLE'});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'never send',undefined,{permissionMode:'always'}),{code:'PROVIDER_INPUT_UNAVAILABLE'});
 await f.runtime.startTurn(f.thread,f.project,'permission');await until(()=>f.approvals.length===1);
 await f.runtime.respondApproval(f.approvals[0]!,'accept');await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('"optionId":"one"')));
 await f.runtime.unsubscribeThread(f.thread.nativeThreadId);
 const restored=await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.equal(restored.history.items[0]?.item?.text,'Retained history');
 assert.equal(f.requests.some(r=>r.method==='session/resume'),false,'history must be loaded, not silently omitted');
});

test('Devin refuses unconfirmed configuration before sending a prompt',async t=>{
 const f=await fixture(t,'devin');
 await f.children[0]!.call('_test/control',{ignoreConfig:true});
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'not sent',undefined,{options:{model:'grok-4.6'}}),{code:'ACP_CONFIG_UNCONFIRMED'});
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
});

for(const failure of ['auth','timeout'])test(`Devin ${failure} stops background probes until explicit rescan`,async()=>{
 let connections=0,fail=true;const methods:string[]=[];
 const runtime=new AcpRuntime('devin',{} as AppServerCallbacks,'auth-fixture',{
  checkDevinAuth:async()=>{},detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.4'}),unoccupied:async()=>{},
  connection:()=>{connections++;return {start(){},close(){},call:async(method:string)=>{
   methods.push(method);
   if(method==='initialize')return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}};
   if(fail)throw failure==='timeout'?new AgentError('ACP_TIMEOUT','Timed out'):new AgentError('ACP_REMOTE_ERROR','Native request rejected (-32000)',undefined);
   return {sessions:[]};
  }} as unknown as AcpConnection;}
 });
 await assert.rejects(runtime.listThreads());
 assert.equal(runtime.availability.state,'unverified');
 for(let i=0;i<10;i++)await runtime.listThreads();
 assert.equal(connections,1,'failed probes must not keep reconnecting');
 fail=false;runtime.retryDiscovery();await runtime.listThreads();
 assert.equal(connections,2);assert.equal(runtime.availability.state,'ready');
 assert.equal(methods.some(m=>m==='authenticate'||m==='session/new'||m==='session/prompt'),false);
});



test('Devin pauses failed auth probes, retries explicitly, and never prompts while browsing',async t=>{
 const f=await fixture(t,'devin');
 await f.runtime.listThreads();await f.runtime.listThreads();
 assert.equal(f.authChecks(),1,'successful auth is cached across discovery');
 f.runtime.retryDiscovery();f.setAuthError(new AgentError('DEVIN_LOGIN_REQUIRED','login needed'));
 const before=f.counts.connections;
 await assert.rejects(f.runtime.listThreads(),{code:'DEVIN_LOGIN_REQUIRED'});
 assert.equal(f.runtime.availability.state,'login_required');
 for(let i=0;i<10;i++)await f.runtime.listThreads();
 assert.equal(f.authChecks(),2);assert.equal(f.counts.connections,before);
 f.setAuthError(undefined);f.runtime.retryDiscovery();await f.runtime.listThreads();
 assert.equal(f.runtime.availability.state,'ready');assert.equal(f.authChecks(),3);
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
 assert.equal(f.requests.filter(r=>r.method==='session/new').length,1,'discovery never creates probe sessions');
});

test('Devin cancellation and recovery preserve the native session without replaying a prompt',async t=>{
 const f=await fixture(t,'devin');
 const turn=await f.runtime.startTurn(f.thread,f.project,'wait');
 await until(()=>f.requests.some(r=>r.method==='session/prompt'));
 await f.runtime.interruptTurn(f.thread.nativeThreadId,turn.nativeTurnId);
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal((f.events.at(-1)?.payload.turn as {status:string}).status,'interrupted');
 await f.runtime.startTurn(f.thread,f.project,'disconnect');await until(()=>f.exits.length>0);
 const count=f.requests.filter(r=>r.method==='session/prompt').length;
 await f.runtime.resumeThread(f.thread.nativeThreadId,f.project);
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,count);
 assert.equal(f.requests.filter(r=>r.method==='session/new').length,1);
 assert.equal(f.requests.filter(r=>r.method==='session/load').at(-1)?.params.sessionId,'synthetic-session');
});

test('Devin empty native model catalog cannot become a writable session or a repeated probe',async()=>{
 const methods:string[]=[];let closed=0;
 const runtime=new AcpRuntime('devin',{} as AppServerCallbacks,'empty-models',{
  checkDevinAuth:async()=>{},detect:async()=>({executable:process.execPath,prefix:[],version:'devin 3000.13.4'}),unoccupied:async()=>{},
  connection:()=>({start(){},close(){closed++;},call:async(method:string)=>{
   methods.push(method);
   if(method==='initialize')return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}};
   return {sessionId:'empty-native',configOptions:[{id:'model',category:'model',currentValue:'swe-native',options:[]}]};
  }} as unknown as AcpConnection),
 });
 await assert.rejects(runtime.createThread({root:process.cwd(),provider:'devin'} as ProjectRecord),{code:'DEVIN_MODELS_UNAVAILABLE'});
 assert.equal(runtime.availability.state,'unverified');assert.equal(runtime.availability.capabilities.prompt,false);
 for(let i=0;i<5;i++)await runtime.listThreads();
 assert.deepEqual(methods,['initialize','session/new']);assert.equal(closed,1);
});


test('Antigravity quota collection never delays discovery and publishes a completed snapshot',async t=>{
 const f=await fixture(t,'antigravity');
 let resolve!:(q:import('../src/antigravity-quota.js').AntigravityQuota)=>void;
 t.mock.method(AntigravityQuotaReader.prototype,'read',()=>new Promise(r=>{resolve=r;}));
 await f.runtime.listThreads();
 assert.equal(f.runtime.availability.antigravityQuota,undefined);
 resolve({observedAt:new Date().toISOString(),windows:[{bucket:'antigravity-gemini',window:'5h',windowMinutes:300,remainingPercent:80,usedPercent:20,resetsAt:1900000000}]});
 await new Promise(r=>setImmediate(r));
 assert.equal((f.runtime.availability.antigravityQuota as import('../src/antigravity-quota.js').AntigravityQuota|undefined)?.windows[0]?.remainingPercent,80);
 assert.equal(f.runtime.availability.capabilities.usage,true);
 assert.equal(f.requests.some(r=>r.method==='session/prompt'),false);
});

for(const provider of ['antigravity','devin','qwen','kimi','codebuddy','grok','cursor'] as const)test(`${provider}: approval expiry is interruption even when native returns end_turn; next turn is independent`,async t=>{
 const f=await fixture(t,provider);
 const realTimeout=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',((fn:Parameters<typeof setTimeout>[0],ms?:number,...args:unknown[])=>realTimeout(fn,ms===600000?30:ms,...args)) as typeof setTimeout);
 await f.runtime.startTurn(f.thread,f.project,'permission');
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.equal(f.resolutions[0]?.reason,'expired');
 const result=f.events.find(e=>e.type==='turn.completed')!;
 assert.equal(result.payload.stopReason,'end_turn','Keep original native evidence');
 assert.deepEqual(result.payload.turn,{id:result.nativeTurnId,status:'interrupted',error:{code:'APPROVAL_EXPIRED',message:'审批等待超时，本轮未确认完成。请检查实际结果后再继续，系统不会自动重发任务。'}});
 assert.ok(f.events.some(e=>String((e.payload.item as {text?:string})?.text).includes('cancelled')),'Native receives cancellation, never approval');
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,1,'No automatic retry');
 await assert.rejects(f.runtime.respondApproval(f.approvals[0]!,'accept'),{code:'APPROVAL_STALE'});
 await f.runtime.startTurn(f.thread,f.project,'hello');
 await until(()=>f.events.filter(e=>e.type==='turn.completed').length===2);
 assert.equal((f.events.filter(e=>e.type==='turn.completed')[1]!.payload.turn as {status:string}).status,'completed');
});

test('only an explicitly selected and confirmed Antigravity Auto turn marks one-time permissions for assistance',async t=>{
 const f=await fixture(t,'antigravity');
 for(const mode of ['auto','default']){
   const turn=await f.runtime.startTurn(f.thread,f.project,'permission',undefined,{options:{mode}});
   await until(()=>f.approvals.some(a=>a.nativeTurnId===turn.nativeTurnId));
   const approval=f.approvals.find(a=>a.nativeTurnId===turn.nativeTurnId)!;
   assert.equal(approval.params.assistedAutoTurnId,mode==='auto'?turn.nativeTurnId:undefined);
   if(mode==='default')await assert.rejects(f.runtime.respondApproval(approval,'accept',true),{code:'APPROVAL_MODE_CHANGED'});
   await f.runtime.respondApproval(approval,'accept',mode==='auto');
   await until(()=>f.events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
 }
});

test('Antigravity model discovery is bounded and creates no session or prompt',async t=>{
 const f=await fixture(t,'antigravity');
 const start=f.requests.length;
 await f.runtime.listThreads();await f.runtime.listThreads();
 assert.deepEqual(f.runtime.availability.antigravityModels,[{value:'grok-4.6',name:'Native test'}]);
 assert.equal(f.runtime.availability.capabilities.models,true);
 assert.equal(f.counts.modelReads,1);
 assert.ok(!f.requests.slice(start).some(r=>['session/new','session/load','session/prompt'].includes(r.method)));
 f.runtime.retryDiscovery();await f.runtime.listThreads();assert.equal(f.counts.modelReads,2);
});
test('refreshing models on an open ACP session reads only the catalog and coalesces clicks',async t=>{
 for(const provider of ['antigravity','cursor'] as const){
   const f=await fixture(t,provider);
   const start=f.requests.length;
   const [first,second]=await Promise.all([f.runtime.refreshModelChoices(),f.runtime.refreshModelChoices()]);
   assert.equal(first,second);
   assert.equal(f.runtime.availability.modelCatalogReadAt,first);
   const methods=f.requests.slice(start).map(r=>r.method);
   assert.deepEqual(methods,provider==='cursor'?['initialize','cursor/list_available_models']:[]);
   if(provider==='antigravity')assert.equal(f.counts.modelReads,1);
 }
});
test('an existing Antigravity writer confirms a newly reported family before its next prompt',async t=>{
 const f=await fixture(t,'antigravity');
 f.hostModels.push({value:'gemini-4-neon',name:'Gemini 4 Neon'});
 await f.runtime.refreshModelChoices();
 const start=f.requests.length;
 await f.runtime.startTurn(f.thread,f.project,'cursor-settings',undefined,{options:{model:'gemini-4-neon',mode:'auto'}});
 await until(()=>f.events.some(e=>e.type==='turn.completed'));
 assert.deepEqual(f.requests.slice(start).map(r=>r.method),['session/set_config_option','session/set_config_option','session/prompt']);
 await f.children[0]!.call('_test/control',{ignoreConfig:true});
 const before=f.requests.filter(r=>r.method==='session/prompt').length;
 await assert.rejects(f.runtime.startTurn(f.thread,f.project,'never send',undefined,{options:{model:'gemini-4-neon'}}),{code:'ACP_CONFIG_UNCONFIRMED'});
 assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,before);
});
test('agy models groups multiple native efforts and preserves standalone IDs',()=>{
 const rows=antigravityModels('Fetching...\nalpha-high\tAlpha (High)\nalpha-low\tAlpha (Low)\nsolo-high\tSolo (High)\nsolo-high\tSolo (High)\nagent\tOrchestrator (Argon)\n');
 assert.deepEqual(rows,[{value:'alpha',name:'Alpha',configOptions:[{id:'thought_level',category:'thought_level',name:'Thinking Level',values:[{value:'high',name:'High'},{value:'low',name:'Low'}]}]},{value:'solo-high',name:'Solo (High)'},{value:'agent',name:'Orchestrator (Argon)'}]);
});

test('end_turn preserves outstanding native commands for durable reconciliation',async t=>{
  const f=await fixture(t,'antigravity');
  const turn=await f.runtime.startTurn(f.thread,f.project,'background');
  await until(()=>f.events.some(e=>e.type==='turn.completed'));
  const ids=['a','b','c'].map(id=>turn.nativeTurnId+':tool:'+id);
  assert.deepEqual(f.events.find(e=>e.type==='turn.completed')?.payload.pendingCommandIds,ids);
  assert.deepEqual(f.events.filter(e=>e.payload.backgroundResultPending===true).map(e=>e.nativeItemId),ids);
});


for(const mode of ['success','interrupted','cancel','consumed'] as const) {
 test('Antigravity delegated task remains in original turn: '+mode,async t=>{
   let ready=mode==='consumed';
   const f=await fixture(t,'antigravity',false,0,undefined,{
     findAntigravityChild:()=>({id:'12345678-1234-1234-1234-123456789abc',stepIndex:41,acknowledged:mode==='consumed',image:true}),
     readAntigravityChild:()=>ready ? {status:mode==='interrupted'?'interrupted':'completed',aggregatedOutput:'child report'} : undefined
   });
   const {nativeTurnId}=await f.runtime.startTurn(f.thread,f.project,'delegate');
   if(mode!=='consumed') {
     await until(()=>f.events.some(e=>e.payload.backgroundResultPending===true));
     assert.ok(!f.events.some(e=>e.type==='turn.completed'));
     assert.equal((await f.runtime.readTurnOutcome(f.thread.nativeThreadId,nativeTurnId))?.status,'inProgress');
     if(mode==='cancel') await f.runtime.interruptTurn(f.thread.nativeThreadId,nativeTurnId);
     ready=true;
   }
   await until(()=>f.events.some(e=>e.type==='turn.completed'));
   const terminal=f.events.find(e=>e.type==='turn.completed')!;
   assert.equal(terminal.nativeTurnId,nativeTurnId);
   assert.equal((terminal.payload.turn as {status:string}).status,mode==='cancel'?'interrupted':mode==='interrupted'?'failed':'completed');
   assert.equal(f.requests.filter(r=>r.method==='session/prompt').length,mode==='success'?2:1);
   if (mode==='success'||mode==='interrupted') assert.equal(f.events.filter(e=>e.payload.backgroundResultReceipt===true).length,1);
 });
}


test('Antigravity keeps a late history replay off the connection used for live prompts',async t=>{
  const f=await fixture(t,'antigravity');
  const id=f.thread.nativeThreadId;
  await f.runtime.unsubscribeThread(id);
  const resumed=await f.runtime.resumeThread(id,f.project);
  assert.ok(resumed.history.items.some(entry=>entry.item?.text==='Retained history'));
  const reader=f.children.at(-1);
  await f.runtime.startTurn(f.thread,f.project,'status after restore');
  await until(()=>f.events.some(event=>event.type==='turn.completed'));
  assert.notEqual(f.children.at(-1),reader);
  assert.deepEqual(f.requests.filter(r=>['session/load','session/resume','session/prompt'].includes(r.method)).map(r=>r.method),
    ['session/load','session/resume','session/prompt']);
  assert.equal(f.events.filter(e=>(e.payload.item as {type?:string})?.type==='userMessage').length,1);
  assert.equal(f.events.some(e=>e.payload.backgroundResultPending || e.nativeItemId?.includes('old-delegation')),false);
  assert.equal((f.events.at(-1)?.payload.turn as {status:string}).status,'completed');
  await f.runtime.unsubscribeThread(id);
  f.thread.historySyncInitialized=true;
  await f.runtime.resumeThread(id,f.project);
  assert.equal(f.requests.at(-1)?.method,'session/resume');
});

test('Antigravity rejects a replayed launch from before this prompt even if it arrives on the writer',async t=>{
  let checked=0;
  const f=await fixture(t,'antigravity',false,0,undefined,{
    antigravityLastStep:()=>42,
    findAntigravityChild:()=>({id:'12345678-1234-1234-1234-123456789abc',stepIndex:42,acknowledged:false,image:true}),
    readAntigravityChild:()=>{checked++;return {status:'interrupted',aggregatedOutput:'old child'};}
  });
  await f.runtime.startTurn(f.thread,f.project,'delegate');
  await until(()=>f.events.some(e=>e.type==='turn.completed'));
  assert.equal(checked,0);
  assert.equal((f.events.at(-1)?.payload.turn as {status:string}).status,'completed');
  assert.equal(f.events.some(e=>e.payload.backgroundResultPending || e.payload.backgroundResultReceipt),false);
});

test('Antigravity reuses idle live session for discovery and sends session/close when supported',async t=>{
  const calls:string[]=[];let spawns=0;let closeCalled=0;let closedCount=0;
  let notifyFn:((method:string,params:Record<string,unknown>)=>Promise<void>|void)|undefined;
  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:()=>undefined,findProject:()=>undefined,
    onEvent:async()=>{},onVolatile:()=>{},onApproval:async()=>{},onApprovalResolved:async()=>{},onExit:async()=>{},
  },'close-reuse',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[{value:'gemini-4',name:'Gemini 4'}],
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      spawns++;notifyFn=opts.notification;
      const conn={
        closing:false,
        start(){},
        close(){closedCount++;},
        closeAndWait:async()=>{closedCount++;},
        notify(){},
        call:async(method:string)=>{
          calls.push(method);
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new')return {sessionId:'sess-1',configOptions:[]};
          if(method==='session/list')return {sessions:[{sessionId:'sess-1',cwd:process.cwd(),title:'Warm'}]};
          if(method==='session/close'){closeCalled++;return {};}
          return {stopReason:'end_turn'};
        },
      } as unknown as AcpConnection;
      return conn;
    },
  });
  t.after(async()=>{await runtime.stop();});
  void notifyFn;
  await runtime.start();
  const created=await runtime.createThread({id:'p',alias:'p',provider:'antigravity',root:process.cwd(),device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()});
  assert.equal(spawns,1);
  const rows=await runtime.listThreads();
  assert.equal(rows.length,1);
  assert.equal(spawns,1,'listThreads must reuse the idle open Antigravity connection instead of spawning a duplicate');
  assert.ok(calls.includes('session/list'));
  await runtime.unsubscribeThread(created.nativeThreadId);
  assert.equal(closeCalled,1,'unsubscribeThread sends session/close when supported');
  assert.ok(closedCount>=1);
});

test('Antigravity handles 1.5.12 notifications, embeddedContext attachments, and structured approval/tool details',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'agy-rich-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const txtFile=join(dir,'note.md');await writeFile(txtFile,'# Context note\nhello world');
  const pdfFile=join(dir,'spec.pdf');await writeFile(pdfFile,'%PDF-1.4\n%%EOF');
  const events:AppEvent[]=[];const approvals:ApprovalRecord[]=[];const promptPayloads:Array<Record<string,unknown>>=[];
  const project:ProjectRecord={id:'proj-agy',alias:'agy',provider:'antigravity',root:dir,device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  let requestFn!:((method:string,params:Record<string,unknown>)=>Promise<unknown>);
  let includeEmbedded=true;

  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:()=>{},
    onApproval:async a=>{approvals.push(a);},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-rich',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      requestFn=opts.request;
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},notify(){},
        call:async(method:string,params:Record<string,unknown>)=>{
          if(method==='initialize')return {
            protocolVersion:1,
            agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},
            _meta:{availableCommands:[{name:'usage',description:'Inspect usage'}]},
            agentCapabilities:{
              _meta:{antigravity:{tier:true,systemPrompt:{append:true}}},
              loadSession:true,
              promptCapabilities:{image:true,embeddedContext:includeEmbedded},
              sessionCapabilities:{list:{},resume:{},close:{}},
            },
          };
          if(method==='session/new')return {sessionId:'sess-rich',configOptions:[{id:'mode',options:['auto','default'],currentValue:'default'}]};
          if(method==='session/prompt'){
            promptPayloads.push(params);
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'plan',description:'Plan mode',hint:'mode'}]}});
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'current_mode_update',currentModeId:'auto'}});
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'session_info_update',title:'Renamed by Antigravity'}});
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'usage_update',used:1250,size:1000000}});
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'tool_call',toolCallId:'cmd-1',name:'run_command',status:'in_progress',rawInput:{CommandLine:'npm test -- --run'},locations:[{path:txtFile}]}});
            const permPromise=requestFn('session/request_permission',{sessionId:'sess-rich',toolCall:{toolCallId:'cmd-1',name:'run_command',rawInput:{CommandLine:'npm test -- --run',Path:txtFile}},options:[{optionId:'allow-once',kind:'allow_once'}]});
            await until(()=>approvals.length===1);
            assert.equal(approvals[0]!.params.command,'npm test -- --run');
            assert.deepEqual(approvals[0]!.params.paths,[txtFile]);
            assert.equal(typeof approvals[0]!.params.assistedAutoTurnId,'string','current_mode_update(auto) enables assistedAuto');
            assert.match(String(approvals[0]!.params.reason),/npm test/);
            await runtime.respondApproval(approvals[0]!,'accept',true);
            await permPromise;
            await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'tool_call_update',toolCallId:'cmd-1',status:'completed',rawOutput:'ok'}});
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-rich',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;
  assert.equal(runtime.availability.capabilities.files,true);

  const turn=await runtime.startTurn(thread,project,'Inspect files',undefined,undefined,undefined,{
    attachments:[{name:'note.md',path:txtFile},{name:'spec.pdf',path:pdfFile}],
  });
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));

  const promptBlocks=promptPayloads[0]!.prompt as Array<Record<string,unknown>>;
  assert.ok(promptBlocks.some(b=>b.type==='resource'&&(b.resource as {text:string}).text.includes('# Context note')));
  assert.ok(promptBlocks.some(b=>b.type==='resource_link'&&b.mimeType==='application/pdf'&&b.name==='spec.pdf'));

  const titleUpdate=events.find(e=>e.type==='thread.updated');
  assert.equal(titleUpdate?.payload.title,'Renamed by Antigravity');
  assert.equal(titleUpdate?.payload.titleSource,'preview');
  // Once a thread already has a title, subsequent session_info_update notifications must not emit thread.updated overwrites.
  thread={...thread,title:'User Custom Title',titleSource:'name'};
  const beforeTitleEvents=events.filter(e=>e.type==='thread.updated').length;
  await notifyFn('session/update',{sessionId:'sess-rich',update:{sessionUpdate:'session_info_update',title:'AI Model Identity Inquiry'}});
  assert.equal(events.filter(e=>e.type==='thread.updated').length,beforeTitleEvents);
  const cmdItem=events.find(e=>e.type==='item.completed'&&(e.payload.item as {type?:string})?.type==='commandExecution')?.payload.item as {command?:string;paths?:string[]};
  assert.equal(cmdItem.command,'npm test -- --run');
  assert.deepEqual(cmdItem.paths,[txtFile]);
  const usageEvent=events.find(e=>e.type==='thread.usage');
  assert.deepEqual((usageEvent?.payload.usage as {modelContextWindow?:number;total:{totalTokens:number}}),{
    total:{inputTokens:0,outputTokens:0,cachedInputTokens:0,reasoningOutputTokens:0,totalTokens:1250},
    last:{inputTokens:0,outputTokens:0,cachedInputTokens:0,reasoningOutputTokens:0,totalTokens:1250},
    modelContextWindow:1000000,
  });
  const completed=events.find(e=>e.type==='turn.completed')!;
  assert.deepEqual(completed.payload.antigravityCommands,[{name:'plan',description:'Plan mode',hint:'mode'}]);
  assert.equal(runtime.availability.capabilities.usage,true);

  includeEmbedded=false;
  await runtime.unsubscribeThread(created.nativeThreadId);
  await assert.rejects(runtime.startTurn(thread,project,'No files',undefined,undefined,undefined,{attachments:[{name:'note.md',path:txtFile}]}),{code:'AGENT_FILE_UNSUPPORTED'});
});

test('Antigravity deduplicates native delegated wakeups and forwards post-turn background updates without auto-approval',async t=>{
  const events:AppEvent[]=[];const volatiles:VolatileAppEvent[]=[];const approvals:ApprovalRecord[]=[];
  const project:ProjectRecord={id:'proj-post',alias:'post',provider:'antigravity',root:process.cwd(),device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  let requestFn!:((method:string,params:Record<string,unknown>)=>Promise<unknown>);
  let promptCalls=0;let childReady=false;
  const nativeReceipts=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();

  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:v=>{volatiles.push(v);},
    onApproval:async a=>{approvals.push(a);},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-wakeup',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    antigravityLastStep:()=>10,
    findAntigravityChild:()=>({id:'12345678-1234-1234-1234-123456789abc',stepIndex:12,acknowledged:false,image:false}),
    readAntigravityChild:()=>childReady?{status:'completed',aggregatedOutput:'child finished'}:undefined,
    readBackgroundResults:async(_nativeId,commands)=>{
      const out=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();
      for(const c of commands){
        const r=nativeReceipts.get(c.itemId);
        if(r)out.set(c.itemId,r);
      }
      return out;
    },
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      requestFn=opts.request;
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},notify(){},
        call:async(method:string)=>{
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new')return {sessionId:'sess-wake',configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/set_config_option')return {configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/prompt'){
            promptCalls++;
            await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call',toolCallId:'sub-call',name:'invoke_subagent',status:'completed'}});
            await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call',toolCallId:'bg-cmd',name:'run_command',status:'in_progress',rawInput:{CommandLine:'sleep 1 && echo done'}}});
            await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call',toolCallId:'bg-cancel',name:'run_command',status:'in_progress',rawInput:{CommandLine:'sleep 10'}}});
            await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call',toolCallId:'bg-fail',name:'run_command',status:'in_progress',rawInput:{CommandLine:'false'}}});
            // Simulate native wakeup activity arriving after initial session/prompt resolves while waiting on child DB.
            setTimeout(()=>{
              void notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Handled natively after child'}}});
              childReady=true;
            },30);
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-wakeup',logicalSessionId:'log-wake',executionSegmentId:'seg-wake',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;

  const turn=await runtime.startTurn(thread,project,'Run delegated + bg',undefined,{options:{mode:'auto'}});
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
  assert.equal(promptCalls,1,'native parent wakeup must suppress duplicate synthetic continuation prompt');
  assert.ok(events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
  assert.equal((await runtime.readThread(created.nativeThreadId,true)).executionState,'running','pending background commands keep readThread executionState running');

  // Simulate post-turn background updates on the warm session after turn.completed.
  nativeReceipts.set(`${turn.nativeTurnId}:tool:bg-cmd`,{status:'completed',exitCode:0,aggregatedOutput:'done'});
  nativeReceipts.set(`${turn.nativeTurnId}:tool:bg-cancel`,{status:'interrupted',aggregatedOutput:'Antigravity: cancelled'});
  nativeReceipts.set(`${turn.nativeTurnId}:tool:bg-fail`,{status:'failed',exitCode:1,aggregatedOutput:'Exit code 1'});
  await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-cmd',status:'completed',rawOutput:'done'}});
  // ACP reports cancelled commands as 'failed' and non-zero exit (DONE step) as 'completed'; native DB receipts must win.
  await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-cancel',status:'failed',rawOutput:'Command was terminated'}});
  await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-fail',status:'completed',rawOutput:'Exit code 1'}});
  await notifyFn('session/update',{sessionId:'sess-wake',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Background check finished.'}}});
  const postPerm=requestFn('session/request_permission',{sessionId:'sess-wake',toolCall:{title:'Post-turn notify'},options:[{optionId:'allow-post',kind:'allow_once'}]});
  await until(()=>approvals.length===1);
  assert.equal(approvals[0]!.nativeTurnId,turn.nativeTurnId);
  assert.equal(approvals[0]!.params.assistedAutoTurnId,undefined,'post-turn permissions must never auto-approve');
  await runtime.respondApproval(approvals[0]!,'accept');
  await postPerm;
  assert.ok(events.some(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-cmd`&&(e.payload.item as {status?:string})?.status==='completed'));
  assert.ok(events.some(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-cancel`&&(e.payload.item as {status?:string})?.status==='interrupted'));
  const failReceipt=events.find(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-fail`);
  assert.equal((failReceipt?.payload.item as {status?:string})?.status,'failed');
  assert.equal((failReceipt?.payload.item as {exitCode?:number})?.exitCode,1);
  assert.ok(volatiles.some(v=>v.nativeTurnId===turn.nativeTurnId&&v.payload.delta==='Background check finished.'));
  // Unsubscribe flushes buffered post-turn text immediately without waiting 300ms.
  await runtime.unsubscribeThread(created.nativeThreadId);
  assert.ok(events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='Background check finished.'));
});

test('Antigravity detects kind=execute commandLine tools, settles across turns, and registers post-turn SQLite background tasks',async t=>{
  const events:AppEvent[]=[];
  const project:ProjectRecord={id:'proj-bg-1512',alias:'bg1512',provider:'antigravity',root:process.cwd(),device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  const receipts=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();
  let bgTaskChecks=0;
  let turnIndex=0;

  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:()=>{},
    onApproval:async()=>{},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-bg-1512',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    antigravityLastStep:()=>undefined,
    hasAntigravityBackgroundTask:(_nativeId,call)=>{
      if(call!=='bg-post-1')return false;
      bgTaskChecks++;
      return bgTaskChecks>=3;
    },
    readBackgroundResults:async(_nativeId,commands)=>{
      const out=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();
      for(const c of commands){
        const r=receipts.get(c.itemId);
        if(r)out.set(c.itemId,r);
      }
      return out;
    },
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},notify(){},
        call:async(method:string)=>{
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new')return {sessionId:'sess-1512',configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/prompt'){
            turnIndex++;
            if(turnIndex===1){
              await notifyFn('session/update',{sessionId:'sess-1512',update:{sessionUpdate:'tool_call',toolCallId:'bg-agy-1',kind:'execute',title:'Run command',status:'in_progress',rawInput:{commandLine:'echo main'}}});
              return {stopReason:'end_turn'};
            }
            // Cross-turn settlement for bg-agy-1 while turn 2 runs.
            await notifyFn('session/update',{sessionId:'sess-1512',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-agy-1',kind:'execute',status:'completed',rawOutput:'ok'}});
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-bg-1512',logicalSessionId:'log-1512',executionSegmentId:'seg-1512',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;

  const turn1=await runtime.startTurn(thread,project,'Run main bg');
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn1.nativeTurnId));
  const pending1=events.find(e=>e.type==='item.completed'&&e.nativeItemId===`${turn1.nativeTurnId}:tool:bg-agy-1`);
  assert.equal(pending1?.payload.backgroundResultPending,true,'kind=execute + commandLine must mark backgroundResultPending on end_turn');
  assert.equal((pending1?.payload.item as {command?:string})?.command,'echo main');

  receipts.set(`${turn1.nativeTurnId}:tool:bg-agy-1`,{status:'completed',exitCode:0,aggregatedOutput:'main-done'});
  const turn2=await runtime.startTurn(thread,project,'Followup turn');
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn2.nativeTurnId));
  const receipt1=events.find(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn1.nativeTurnId}:tool:bg-agy-1`);
  assert.equal(receipt1?.nativeTurnId,turn1.nativeTurnId);
  assert.deepEqual(receipt1?.payload.item,{id:`${turn1.nativeTurnId}:tool:bg-agy-1`,type:'commandExecution',command:'echo main',tool:'Run command',cwd:project.root,nativeRunCommand:true,status:'completed',exitCode:0,aggregatedOutput:'main-done',outputTruncated:false});

  // Post-turn run_command without RawOutput background text: transitions to background via SQLite check after reschedule.
  await notifyFn('session/update',{sessionId:'sess-1512',update:{sessionUpdate:'tool_call',toolCallId:'bg-post-1',kind:'execute',title:'Run post',status:'in_progress',rawInput:{commandLine:'echo post'}}});
  await until(()=>events.some(e=>e.payload.backgroundResultPending===true&&e.nativeItemId===`${turn2.nativeTurnId}:tool:bg-post-1`));
  assert.ok(bgTaskChecks>=3,'post-turn flush reschedules until hasAntigravityBackgroundTask flips true');

  receipts.set(`${turn2.nativeTurnId}:tool:bg-post-1`,{status:'completed',exitCode:0,aggregatedOutput:'post-done'});
  await notifyFn('session/update',{sessionId:'sess-1512',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-post-1',kind:'execute',status:'completed',rawOutput:'done'}});
  const receipt2=events.find(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn2.nativeTurnId}:tool:bg-post-1`);
  assert.equal((receipt2?.payload.item as {status?:string;exitCode?:number})?.status,'completed');
  assert.equal((receipt2?.payload.item as {status?:string;exitCode?:number})?.exitCode,0);
});

test('Antigravity keeps turn open across chained background commands until reactive wakeup completes, while ignoring IsDaemon commands',async t=>{
  const events:AppEvent[]=[];
  const volatiles:VolatileAppEvent[]=[];
  const approvals:ApprovalRecord[]=[];
  const project:ProjectRecord={id:'proj-bg-open',alias:'bgopen',provider:'antigravity',root:process.cwd(),device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  let requestFn!:((method:string,params:Record<string,unknown>)=>Promise<unknown>);
  const receipts=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();
  const bgTasks=new Set<string>(['bg-build','bg-deploy','bg-daemon']);
  let liveBuildLog='[+] Building 5.0s (10/74)';
  let turnState={activeStep:false,pendingSystemMessage:true,pendingToolCalls:false};
  let checkedNativeHandoff=false;
  let lastStep=10;

  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:v=>{volatiles.push(v);},
    onApproval:async approval=>{approvals.push(approval);},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-bg-open',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    antigravityLastStep:()=>lastStep,
    hasAntigravityBackgroundTask:(_nativeId,call)=>bgTasks.has(call),
    readAntigravityBackgroundLog:(_nativeId,call)=>call==='bg-build'?liveBuildLog:undefined,
    readAntigravityTurnState:()=>{checkedNativeHandoff=true;return turnState;},
    backgroundWaitTiming:{pollMs:20,logPollMs:10,wakeupGraceMs:120,quietMs:60,handoffGraceMs:300},
    readBackgroundResults:async(_nativeId,commands)=>{
      const out=new Map<string,{status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}>();
      for(const c of commands){
        const r=receipts.get(c.itemId);
        if(r)out.set(c.itemId,r);
      }
      return out;
    },
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      requestFn=opts.request;
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},notify(){},
        call:async(method:string)=>{
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new')return {sessionId:'sess-bg-open',configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/set_config_option')return {configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/prompt'){
            await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'tool_call',toolCallId:'bg-daemon',kind:'execute',title:'Dev server',status:'in_progress',rawInput:{CommandLine:'vite',IsDaemon:true}}});
            await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Building image...'}}});
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-bg-open',logicalSessionId:'log-bg-open',executionSegmentId:'seg-bg-open',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;

  const turn=await runtime.startTurn(thread,project,'Build and deploy',undefined,{options:{mode:'auto'}});
  await until(()=>checkedNativeHandoff||events.some(e=>e.type==='turn.completed'));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'native handoff must keep the Auto turn open before the build tool starts');
  await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'tool_call',toolCallId:'bg-build',kind:'execute',title:'Build',status:'in_progress',rawInput:{CommandLine:'prepare-panel-release.py'}}});
  await until(()=>events.some(e=>e.payload.backgroundResultPending===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-build`));
  assert.equal(runtime.hasActiveWork(),true,'hasActiveWork must stay true while waiting on background command');
  await until(()=>volatiles.some(v=>v.type==='command_output.delta'&&v.nativeItemId===`${turn.nativeTurnId}:tool:bg-build`&&String(v.payload.delta).includes('10/74')));
  liveBuildLog='[+] Building 5.0s (10/74)\n[+] Building 40.0s (73/74)';
  await until(()=>volatiles.some(v=>v.type==='command_output.delta'&&v.nativeItemId===`${turn.nativeTurnId}:tool:bg-build`&&String(v.payload.delta).includes('73/74')));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'turn must stay open while non-daemon background build runs');
  assert.ok(events.some(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='Building image...'),'progress text flushes before waiting');

  // Step 1 finishes -> reactive wakeup runs a chained background deploy command.
  receipts.set(`${turn.nativeTurnId}:tool:bg-build`,{status:'completed',exitCode:0,aggregatedOutput:'image built'});
  turnState={activeStep:true,pendingSystemMessage:false,pendingToolCalls:false};
  lastStep=12;
  await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-build',kind:'execute',status:'completed',rawOutput:'image built'}});
  await until(()=>events.some(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-build`));
  const permission=requestFn('session/request_permission',{
    sessionId:'sess-bg-open',toolCall:{title:'Deploy'},options:[{optionId:'allow-deploy',kind:'allow_once'}],
  });
  await until(()=>approvals.length===1);
  assert.equal(approvals[0]!.params.assistedAutoTurnId,turn.nativeTurnId);
  await runtime.respondApproval(approvals[0]!,'accept',true);
  assert.deepEqual(await permission,{outcome:{outcome:'selected',optionId:'allow-deploy'}});
  await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'tool_call',toolCallId:'bg-deploy',kind:'execute',title:'Deploy',status:'in_progress',rawInput:{CommandLine:'deploy-control-plane.py'}}});
  await until(()=>events.some(e=>e.payload.backgroundResultPending===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-deploy`));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'turn must remain open for chained background deploy command');

  // Step 2 finishes -> handoff persists longer than quietMs before planner streams final answer.
  receipts.set(`${turn.nativeTurnId}:tool:bg-deploy`,{status:'completed',exitCode:0,aggregatedOutput:'published'});
  turnState={activeStep:false,pendingSystemMessage:false,pendingToolCalls:true};
  await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'tool_call_update',toolCallId:'bg-deploy',kind:'execute',status:'completed',rawOutput:'published'}});
  await until(()=>events.some(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-deploy`));
  await new Promise(resolve=>setTimeout(resolve,90));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'turn must stay open while handoff persists past quietMs');
  turnState={activeStep:false,pendingSystemMessage:false,pendingToolCalls:false};
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'handoff transition must still grant full quietMs grace before closing');
  turnState={activeStep:true,pendingSystemMessage:false,pendingToolCalls:false};
  await new Promise(resolve=>setTimeout(resolve,90));
  assert.ok(!events.some(e=>e.type==='turn.completed'),'active generating step must keep turn open even without ACP chunks');
  await notifyFn('session/update',{sessionId:'sess-bg-open',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Build and deploy succeeded.'}}});
  turnState={activeStep:false,pendingSystemMessage:false,pendingToolCalls:false};

  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
  assert.equal(runtime.hasActiveWork(),false,'hasActiveWork flips false once background turn and reactive wakeup finish');
  assert.equal(events.filter(e=>e.type==='turn.completed').length,1,'entire chained workflow completes in a single turn');
  const finalReplyIndex=events.findIndex(e=>e.type==='item.completed'&&(e.payload.item as {text?:string})?.text==='Build and deploy succeeded.');
  const completedIndex=events.findIndex(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId);
  assert.ok(finalReplyIndex>=0 && completedIndex>finalReplyIndex,'turn.completed must appear after the final reply');
  assert.equal(events.filter(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-build`).length,1,'no duplicate receipts');
  assert.equal(events.filter(e=>e.payload.backgroundResultReceipt===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-deploy`).length,1,'no duplicate receipts');
});

test('Antigravity interruptTurn cancels immediately while waiting on a background command',async t=>{
  const events:AppEvent[]=[];
  const project:ProjectRecord={id:'proj-bg-cancel',alias:'bgcancel',provider:'antigravity',root:process.cwd(),device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  let cancelNotified=false;

  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:()=>{},
    onApproval:async()=>{},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-bg-cancel',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    antigravityLastStep:()=>10,
    hasAntigravityBackgroundTask:(_nativeId,call)=>call==='bg-long',
    readAntigravityTurnState:()=>({activeStep:true,pendingSystemMessage:false,pendingToolCalls:false}),
    backgroundWaitTiming:{pollMs:20,wakeupGraceMs:120,quietMs:60,handoffGraceMs:300},
    readBackgroundResults:async()=>new Map(),
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.12'}),unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},
        notify:(method:string)=>{if(method==='session/cancel')cancelNotified=true;},
        call:async(method:string)=>{
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.12'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new')return {sessionId:'sess-bg-cancel',configOptions:[{id:'mode',options:['auto','default'],currentValue:'auto'}]};
          if(method==='session/prompt'){
            await notifyFn('session/update',{sessionId:'sess-bg-cancel',update:{sessionUpdate:'tool_call',toolCallId:'bg-long',kind:'execute',title:'Long task',status:'in_progress',rawInput:{CommandLine:'sleep 999'}}});
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-bg-cancel',logicalSessionId:'log-bg-cancel',executionSegmentId:'seg-bg-cancel',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;

  const turn=await runtime.startTurn(thread,project,'Run long command');
  await until(()=>events.some(e=>e.payload.backgroundResultPending===true&&e.nativeItemId===`${turn.nativeTurnId}:tool:bg-long`));
  await runtime.interruptTurn(created.nativeThreadId,turn.nativeTurnId);
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
  assert.equal(cancelNotified,true);
  const completed=events.find(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId);
  assert.equal((completed?.payload.turn as {status?:string})?.status,'interrupted');
});

test('Antigravity preserves Plan and Accept edits across execution permission presets and keeps unsandboxed 5s approval compatible', {skip:process.platform!=='linux'}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-mode-perm-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'settings.json'),'{}');
  const events:AppEvent[]=[];
  const approvals:ApprovalRecord[]=[];
  const setConfigCalls:Array<{configId:string;value:string}>=[];
  const project:ProjectRecord={id:'proj-mode-perm',alias:'mp',provider:'antigravity',root,device:'d',inode:'i',identityVersion:1,addedAt:new Date().toISOString()};
  let thread:ManagedThread|undefined;
  let notifyFn!:((method:string,params:Record<string,unknown>)=>Promise<void>);
  let requestFn!:((method:string,params:Record<string,unknown>)=>Promise<unknown>);
  let currentMode='default';
  let currentModel='gemini-4';

  const modeConfig=()=>[
    {id:'model',category:'model',currentValue:currentModel,options:['gemini-4','gemini-4.6']},
    {id:'mode',currentValue:currentMode,options:['default','accept-edits','plan','auto']},
  ];
  const runtime=new AcpRuntime('antigravity',{
    findManagedThread:id=>thread?.nativeThreadId===id?thread:undefined,
    findProject:()=>project,
    onEvent:async e=>{events.push(e);},
    onVolatile:()=>{},
    onApproval:async a=>{approvals.push(a);},
    onApprovalResolved:async()=>{},
    onExit:async()=>{},
  },'agy-mode-perm',{
    antigravitySessions:async()=>[],readAntigravityModels:async()=>[],
    createAntigravityPermissionProfile:policy=>createAntigravityPermissionProfile(policy,root),
    linuxSandboxAvailable:async()=>true,
    readAntigravitySandboxSettings:async()=>JSON.stringify({enableTerminalSandbox:false}),
    detect:async()=>({executable:process.execPath,prefix:[],version:'1.5.22'}),
    unoccupied:async()=>{},
    connection:opts=>{
      notifyFn=async(m,p)=>{await opts.notification(m,p);};
      requestFn=opts.request;
      return {
        closing:false,start(){},close(){},closeAndWait:async()=>{},notify(){},
        call:async(method:string,params:Record<string,unknown>)=>{
          if(method==='initialize')return {protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.22'},agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{},close:{}}}};
          if(method==='session/new'||method==='session/resume')return {sessionId:'sess-mp',configOptions:modeConfig()};
          if(method==='session/set_config_option'){
            setConfigCalls.push({configId:String(params.configId),value:String(params.value)});
            if(params.configId==='mode')currentMode=String(params.value);
            if(params.configId==='model')currentModel=String(params.value);
            return {configOptions:modeConfig()};
          }
          if(method==='session/prompt'){
            const text=String((params.prompt as Array<{text?:string}>)[0]?.text??'');
            if(text==='check-perm'){
              const p=requestFn('session/request_permission',{sessionId:'sess-mp',toolCall:{kind:'execute',name:'run_command',rawInput:{CommandLine:'echo hi'}},options:[{optionId:'one',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]});
              await until(()=>approvals.length>0);
              const latest=approvals.at(-1)!;
              await runtime.respondApproval(latest,'accept');
              await p;
            }
            return {stopReason:'end_turn'};
          }
          return {};
        },
      } as unknown as AcpConnection;
    },
  });
  t.after(async()=>{await runtime.stop();});
  await runtime.start();
  const created=await runtime.createThread(project);
  thread={nativeThreadId:created.nativeThreadId,projectId:project.id,appServerEpoch:'agy-mode-perm',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:'legacy'} as ManagedThread;

  for(const [settings,expectedMode] of [
    [{terminalSandbox:'off',toolPermission:'request-review',options:{model:'gemini-4.6',mode:'plan'}},'plan'],
    [{toolPermission:'proceed-in-sandbox',options:{mode:'accept-edits'}},'accept-edits'],
    [{terminalSandbox:'off',toolPermission:'always-proceed',options:{mode:'plan'}},'plan'],
  ] as const){
    setConfigCalls.length=0;
    const turn=await runtime.startTurn(thread,project,'hi',undefined,settings);
    await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===turn.nativeTurnId));
    assert.equal(setConfigCalls.at(-1)?.configId,'mode');
    assert.equal(setConfigCalls.at(-1)?.value,expectedMode);
    assert.equal(currentMode,expectedMode);
  }

  // Mid-session current_mode_update ('plan') is preserved on next turn when options.mode is unset under launchPolicy !== 'inherit'.
  await notifyFn('session/update',{sessionId:'sess-mp',update:{sessionUpdate:'current_mode_update',currentModeId:'plan'}});
  setConfigCalls.length=0;
  const planWait=await runtime.startTurn(thread,project,'check-perm',undefined,{terminalSandbox:'off',autoApproveUnsandboxed:true});
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===planWait.nativeTurnId));
  assert.equal(currentMode,'plan');
  assert.equal(setConfigCalls.some(c=>c.configId==='mode'),false,'plan from /plan must not be overwritten with default');
  assert.equal(approvals.at(-1)?.params.assistedAutoTurnId,undefined,'plan mode stays manual review even when 5s approval is enabled');

  // Unsandboxed 5s auto-approval remains active in accept-edits mode.
  const acceptTurn=await runtime.startTurn(thread,project,'check-perm',undefined,{terminalSandbox:'off',autoApproveUnsandboxed:true,options:{mode:'accept-edits'}});
  await until(()=>events.some(e=>e.type==='turn.completed'&&e.nativeTurnId===acceptTurn.nativeTurnId));
  assert.equal(currentMode,'accept-edits');
  assert.equal(approvals.at(-1)?.params.assistedAutoTurnId,acceptTurn.nativeTurnId);
  assert.equal(approvals.at(-1)?.params.assistedAutoSandboxOff,true);
});
