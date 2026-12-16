// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {api} from './api';
afterEach(()=>vi.unstubAllGlobals());
it.each(['devin','codex','claude','antigravity','cursor','grok','kimi','qwen','codebuddy'])('%s discovery unknown is not an interrupted task, while real managed/result failures remain recoverable',async provider=>{
 const base={provider,executionState:'unknown',reachability:'live',historyMode:'legacy'};
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({items:[
  {...base,logicalSessionId:'external',managed:false},
  {...base,logicalSessionId:'managed',managed:true},
  {...base,logicalSessionId:'reserved',managed:false,actions:{start:{allowed:false,reasonCode:'PROJECT_OUTCOME_UNKNOWN'}}},
  {...base,logicalSessionId:'idle',managed:false,executionState:'idle'},
 ]}))));
 const {items}=await api.sessions({});
 expect(items[0].state).toMatchObject({ownership:'claimable',threadRuntime:'unknown',unknownFreeze:false});
 expect(items[1].state.unknownFreeze).toBe(true);
 expect(items[2].state.unknownFreeze).toBe(true);
 expect(items[3].state).toMatchObject({ownership:'claimable',threadRuntime:'idle',unknownFreeze:false});
});
