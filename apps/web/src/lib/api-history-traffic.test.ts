// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { api, decodePanelBootstrap } from './api';
import { CSRF_STORAGE_KEY, forgetStoredCsrf, hasStoredCsrf, requestPanelBootstrap } from './panel-bootstrap';
afterEach(()=>vi.unstubAllGlobals());
it('revalidates operation history only within the same machine and polling lifetime', async () => {
  const tags: (string | null)[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const tag = new Headers(init.headers).get('if-none-match');
    tags.push(tag);
    if (tag) return new Response(null, {status: 304, headers: {etag: tag}});
    return Response.json({operations:[{operationId:'job', state:'running'}]}, {headers:{etag:'W/"job"'}});
  }));
  const first = new AbortController();
  const rows = await api.hostOperations('a', first.signal);
  expect(rows[0].state).toBe('running');
  expect(await api.hostOperations('a', first.signal)).toEqual(rows);
  await api.hostOperations('b', first.signal);
  first.abort();
  await api.hostOperations('a', new AbortController().signal);
  expect(tags).toEqual([null, 'W/"job"', null, null]);
});
const event=(n:number)=>({eventId:`event-${n}`,sessionSeq:n,type:'turn.completed',payload:{},occurredAt:'2026-11-02T00:00:00Z'});
it('revalidates detail without resending the body and catches up a lagging history cursor even on 304', async () => {
  const urls: string[] = [];
  const tags: (string|null)[] = [];
  const detail = {session:{logicalSessionId:'same',latestSessionSeq:2,projectionEpoch:1,contentEpoch:1},commands:[],queue:[],approvals:[],detailRevision:'stable'};
  vi.stubGlobal('fetch',vi.fn(async (url: string, init: RequestInit) => {
    urls.push(url);
    if (url.includes('/events?')) {
      const n = url.includes('afterSeq=1') ? 2 : 1;
      return Response.json({items:[event(n)],throughSeq:n,projectionEpoch:1,contentEpoch:1});
    }
    const validator = new Headers(init.headers).get('if-none-match');
    tags.push(validator);
    if (!validator) return Response.json(detail);
    expect(validator).toBe('W/"stable"');
    expect(init.cache).toBe('no-store');
    return new Response(null, {status:304,headers:{etag:validator}});
  }));
  const first = await api.session('same');
  expect(first.session.detailRevision).toBeUndefined();
  const caughtUp = await api.session('same',undefined,first);
  expect(caughtUp.session.detailRevision).toBe('stable');
  expect(caughtUp.events.map(e=>e.id)).toEqual(['event-1','event-2']);
  expect(urls).toHaveLength(4);
  const idle = await api.session('same',undefined,caughtUp);
  expect(idle.events).toEqual(caughtUp.events);
  expect(urls).toHaveLength(5);
  expect(tags).toEqual([null, 'W/"stable"', 'W/"stable"']);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{code:'ACCESS_DENIED'}},{status:403})));
  await expect(api.session('same',undefined,idle)).rejects.toMatchObject({status:403});
});
it('reuses only matching dashboard sections, retains fresh heartbeat, auth and approvals, and tolerates rollback', async () => {
  const version = `v1.${'A'.repeat(43)}.${'B'.repeat(43)}`;
  const changed = version.replace(/B+$/, 'C'.repeat(43));
  const auth = { authenticated:true,clientSessionId:'browser-dashboard',user:{userId:'owner'} };
  const catalog = { machines:[{machineId:'m',lastHeartbeatAt:'yesterday'}], projects:[{projectId:'p',machineId:'m'}], sessionCatalogs:[] };
  const sessions = { recentSessions:[{logicalSessionId:'s',machineId:'m',title:'old'}], activitySessions:['s'] };
  const full = { auth,...catalog,...sessions,approvals:[] };
  const partial = { auth,machineHeartbeats:['today'],approvals:[{approvalId:'pending',logicalSessionId:'s'}] };
  const responses = [
    full, {...full,panelSections:version}, {...partial,panelSections:version},
    {...partial,panelSections:changed,recentSessions:[{...sessions.recentSessions[0],title:'new'}],activitySessions:['s']},
    {...partial,panelSections:changed,auth:{...auth,clientSessionId:'another'}},
    full,
  ];
  const tags: (string|null)[] = [];
  vi.stubGlobal('fetch',vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('/api/dashboard?view=panel&bootstrap=1');
    tags.push(new Headers(init.headers).get('x-panel-sections'));
    return Response.json(responses.shift(), {headers:{'x-csrf-token':`token-${tags.length}`}});
  }));
  await api.dashboard();
  await api.dashboard();
  const idle = await api.dashboard();
  expect(localStorage.getItem(CSRF_STORAGE_KEY)).toBe('token-3');
  expect(idle.pendingApprovals.map(a=>a.id)).toEqual(['pending']);
  expect(idle.machines[0]).toMatchObject({lastSeenAt:'today',projects:[{id:'p'}]});
  expect(idle.sessions[0]?.title).toBe('old');
  expect((await api.dashboard()).sessions[0]?.title).toBe('new');
  await expect(api.dashboard()).rejects.toMatchObject({code:'INVALID_RESPONSE'});
  expect((await api.dashboard()).sessions[0]?.title).toBe('old');
  expect(tags.slice(1,5)).toEqual(['v1',version,version,changed]);
  expect(tags).toHaveLength(6);
});
it.each(['codex','claude','grok','cursor','gemini'])('%s refreshes append only new history, keep older pages, and reset on content deletion',async provider=>{
 let epoch=1;let last=1;const urls:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  urls.push(url);const u=new URL(url,'http://test');let data:unknown;
  if(u.pathname.endsWith('/events')) {
   if(u.searchParams.has('afterSeq')) data={items:last===1?[]:[event(2)],nextAfterSeq:null,throughSeq:last,projectionEpoch:1,contentEpoch:epoch};
   else data={items:epoch===1?[event(1)]:[],nextBeforeSeq:12,throughSeq:last,projectionEpoch:1,contentEpoch:epoch};
  }else if(u.pathname.endsWith('/approvals'))data={approvals:[]};
  else data={session:{logicalSessionId:'s',provider,projectionEpoch:1,contentEpoch:epoch},commands:[],queue:[],approvals:[]};
  return new Response(JSON.stringify(data));
 }));
 const first=await api.session('s');
 expect(first.events.map(e=>e.id)).toEqual(['event-1']);
 const idle=await api.session('s',undefined,first);
 expect(idle.events).toEqual(first.events);
 expect(urls.at(-1)).toContain('afterSeq=1');
 last=2;
 const next=await api.session('s',undefined,idle);
 expect(next.events.map(e=>e.id)).toEqual(['event-1','event-2']);
 expect(next.historyPage?.nextBeforeSeq).toBe(12);
 expect(next.historyPage?.throughSeq).toBe(2);
 epoch=2;
 const deleted=await api.session('s',undefined,next);
 expect(deleted.events).toEqual([]);
 expect(urls.at(-1)).not.toContain('afterSeq');
 expect(urls.filter(u=>u.includes('/events')).every(u=>u.includes('compact=1') && u.includes('images=links'))).toBe(true);
});
it('reconnect drains paginated deltas without skipping the cursor between pages',async()=>{
 const cursors:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  const u=new URL(url,'http://test');let data:unknown={session:{logicalSessionId:'s',projectionEpoch:1,contentEpoch:1}};
  if(u.pathname.endsWith('/events')) {
   const after=u.searchParams.get('afterSeq');cursors.push(after??'snapshot');
   data=after==='1'?{items:[event(2)],nextAfterSeq:2,throughSeq:3}:after==='2'?{items:[event(3)],nextAfterSeq:null,throughSeq:3}:{items:[event(1)],throughSeq:1,nextBeforeSeq:null,projectionEpoch:1,contentEpoch:1};
  }
  return new Response(JSON.stringify(data));
 }));
 const first=await api.session('s');const next=await api.session('s',undefined,first);
 expect(cursors).toEqual(['snapshot','1','2']);expect(next.events.map(e=>e.id)).toEqual(['event-1','event-2','event-3']);
});
it('opens history alongside details, without waiting for a slow receipt response', async()=>{
 let release!: (value: Response)=>void;const urls:string[]=[];
 vi.stubGlobal('fetch',vi.fn((url:string)=>{
  urls.push(url);
  if(url==='/api/sessions/s?receiptPayload=summary&approvals=pending')return new Promise<Response>(resolve=>{release=resolve;});
  return Promise.resolve(new Response(JSON.stringify(url.includes('/events')?{items:[event(1)],throughSeq:1,projectionEpoch:1,contentEpoch:1}:{approvals:[]})));
 }));
 const pending=api.session('s');
 await vi.waitFor(()=>expect(urls.some(url=>url.includes('/events'))).toBe(true));
 release(new Response(JSON.stringify({session:{logicalSessionId:'s',projectionEpoch:1,contentEpoch:1},commands:[]})));
 expect((await pending).events.map(event=>event.id)).toEqual(['event-1']);
});
it.each([true,false])('limits the first history page on a coarse pointer: %s',async coarse=>{
 vi.stubGlobal('matchMedia',(query:string)=>({matches:query==='(pointer: coarse)'&&coarse}));
 const queries:URLSearchParams[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  queries.push(new URL(url,'http://test').searchParams);
  return Response.json({items:[]});
 }));
 await api.history('s');
 await api.history('s',25);
 expect(queries.map(q=>q.get('limit'))).toEqual([coarse?'40':'100','100']);
 expect(queries[1]?.get('beforeSeq')).toBe('25');
 expect(queries.every(q=>q.get('compact')==='1'&&q.get('images')==='links')).toBe(true);
});
it('discards speculative history when deletion changes the content epoch',async()=>{
 let reads=0;
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>new Response(JSON.stringify(url.includes('/events')
  ? ++reads===1 ? {items:[event(1)],throughSeq:1,projectionEpoch:1,contentEpoch:1} : {items:[],throughSeq:1,projectionEpoch:1,contentEpoch:2}
  : url.includes('/approvals')?{approvals:[]}:{session:{logicalSessionId:'s',projectionEpoch:1,contentEpoch:2},commands:[]}
 ))));
 expect((await api.session('s')).events).toEqual([]);expect(reads).toBe(2);
});
it('uses recent and active dashboard sessions once, instead of another global 100-session request',async()=>{
 const urls:string[]=[];const row=(id:string)=>({logicalSessionId:id,title:id});
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  urls.push(url);return new Response(JSON.stringify(url==='/api/auth/status'?{authenticated:true,user:{userId:'owner'}}
    :url==='/api/dashboard?view=panel'?{machines:[],recentSessions:[row('recent')],activitySessions:[row('recent'),row('older-active')]}
    :{}));
 }));
 const result=await api.dashboard();
 expect(result.sessions.map(session=>session.id)).toEqual(['recent','older-active']);
 expect(urls.some(url=>url.startsWith('/api/sessions'))).toBe(false);
});

it('loads the full panel in one request and resolves activity references in order', async () => {
  const fetcher = vi.fn(async (url: string) => {
    expect(url).toBe('/api/dashboard?view=panel&bootstrap=1');
    return Response.json({
      auth:{authenticated:true,clientSessionId:'c',user:{userId:'owner'}},machines: [], projects: [], approvals: [{approvalId:'a',logicalSessionId:'old'}],
      recentSessions: [{logicalSessionId:'recent',title:'current'}],
      activitySessions: ['recent',{logicalSessionId:'old',title:'past'}],
    }, {headers:{'x-csrf-token':'session-token'}});
  });
  vi.stubGlobal('fetch',fetcher);
  const result = await api.dashboard();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(result.sessions.map(row => row.title)).toEqual(['current','past']);
  expect(result.activitySessions).toEqual(result.sessions);
  expect(result.pendingApprovals.map(row => row.id)).toEqual(['a']);
});

it('opens authenticated session detail and first history from a single visible deep-link bootstrap', async () => {
  const urls: string[] = [];
  const detail = { session: {logicalSessionId:'open', projectionEpoch:2, contentEpoch:3, latestSessionSeq:8}, detailRevision:'rev', queue:[], approvals:[], commands:[] };
  const history = { items:[event(8)],projectionEpoch:2,contentEpoch:3,throughSeq:8,nextBeforeSeq:null };
  vi.stubGlobal('fetch',vi.fn(async (url:string) => {
    urls.push(url);
    return Response.json({ auth:{authenticated:true,clientSessionId:'browser',user:{userId:'owner'}}, machines:[], projects:[], approvals:[],recentSessions:[],
      openSession:{id:'open',detail,history} },{headers:{'x-csrf-token':'csrf'}} );
  }));
  const bootstrap = await requestPanelBootstrap(undefined,'open');
  if (!bootstrap.authenticated) throw Error('expected authenticated fixture');
  await decodePanelBootstrap(bootstrap);
  const opened = await api.session('open');
  expect(opened.events.map(e => e.sessionSeq)).toEqual([8]);
  expect(opened.session.detailRevision).toBe('rev');
  expect(urls).toHaveLength(1);
  expect(new URL(urls[0]!, 'http://test').searchParams.get('openSession')).toBe('open');
  // A refresh reads fresh state rather than replaying the inline payload twice.
  await api.session('open',undefined,opened);
  expect(urls.some(url=>url.startsWith('/api/sessions/open?'))).toBe(true);
});

it('hidden deep links omit the optional transfer, and expired logins use the same response for sign-in options', async () => {
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const fetcher = vi.fn(async (_url: string) => Response.json({appleWeb:true,error:{code:'SESSION_INVALID'}},{status:401}));
  vi.stubGlobal('fetch',fetcher);
  try {
    expect(await requestPanelBootstrap(undefined,'secret')).toEqual({authenticated:false,appleWeb:true});
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(fetcher.mock.calls[0]![0]).not.toContain('openSession');
  } finally { state.mockRestore(); }
});

it.each(['expired','different session','redacted'])('validates %s inline data before showing history', async mode => {
  const urls: string[] = [];
  const detail = {session:{logicalSessionId:'open',projectionEpoch:1,contentEpoch:2},approvals:[],commands:[],queue:[]};
  const history = {items:[],projectionEpoch:1,contentEpoch:2,throughSeq:0};
  vi.stubGlobal('fetch',vi.fn(async (url:string) => {
    urls.push(url);
    if (url.startsWith('/api/dashboard')) return Response.json({
      auth:{authenticated:true,clientSessionId:'browser',user:{userId:'owner'}},machines:[],projects:[],approvals:[],recentSessions:[],
      openSession:{id:'open',detail:{...detail,session:{...detail.session,logicalSessionId:mode==='different session'?'other':'open'}},
        history:{...history,items:[event(1)],contentEpoch:mode==='redacted'?1:2}},
    },{headers:{'x-csrf-token':'csrf'}});
    return Response.json(url.includes('/events?') ? history : detail);
  }));
  const result = await requestPanelBootstrap(undefined,'open');
  if (!result.authenticated) throw Error('expected authenticated fixture');
  if (mode==='expired') result.receivedAt -= 15_001;
  await decodePanelBootstrap(result);
  const opened = await api.session('open');
  expect(opened.session.id).toBe('open');
  expect(opened.events).toEqual([]);
  expect(urls.some(url=>url.includes('/events?'))).toBe(true);
  expect(urls.some(url=>url.includes('/api/sessions/open?'))).toBe(mode!=='redacted');
});

it('polls exact command IDs in bounded batches without fetching session detail or history', async () => {
  const ids = Array.from({length: 65}, (_, index) => `cmd_${index}`);
  const batches: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const parsed = new URL(url, 'http://test');
    expect(parsed.pathname).toBe('/api/sessions/abc/receipts');
    const ids = parsed.searchParams.getAll('id');
    batches.push(ids);
    return Response.json({commands: ids.map(id => ({commandId:id, state:'applied'}))});
  }));
  expect(await api.commandReceipts('abc', [])).toEqual([]);
  const received = await api.commandReceipts('abc', [...ids, ids[0]]);
  expect(batches).toEqual([ids.slice(0,64), ids.slice(64)]);
  expect(received.map(item => item.id)).toEqual(ids);
});

it.each([[403, 'ACCESS_DENIED'], [404, 'SESSION_NOT_FOUND']])('propagates %d receipt errors without retrying detail', async (status, code) => {
  const fetcher = vi.fn(async () => Response.json({error:{code}}, {status:Number(status)}));
  vi.stubGlobal('fetch', fetcher);
  await expect(api.commandReceipts('s', ['x'])).rejects.toMatchObject({code});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('continues reading targeted receipts after a server rollback, without probing the missing route on each tick', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2000-01-01T00:00:00Z'));
  try {
    const fetcher = vi.fn(async (path: string) => path === '/api/sessions/s/receipts?id=x'
      ? Response.json({error:{code:'ROUTE_NOT_FOUND'}}, {status:404})
      : Response.json({commands:[{commandId:'x',state:'applied'},{commandId:'other',state:'queued'}]}));
    vi.stubGlobal('fetch', fetcher);
    for (let i = 0; i < 2; i++) expect((await api.commandReceipts('s', ['x'])).map(c => c.id)).toEqual(['x']);
    expect(fetcher.mock.calls.map(call => call[0])).toEqual(['/api/sessions/s/receipts?id=x', '/api/sessions/s?receiptPayload=summary', '/api/sessions/s?receiptPayload=summary']);
  } finally { vi.useRealTimers(); }
});

it('keeps history on an unchanged cursor and reads only the selected approval', async () => {
  let head = 1;
  let throughSeq = 1;
  let approvalId = 'first';
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const parsed = new URL(url, 'http://test');
    if (parsed.pathname.endsWith('/events')) {
      const after = parsed.searchParams.get('afterSeq');
      if (after) throughSeq = head;
      return Response.json({items:[event(throughSeq)], throughSeq, projectionEpoch:1, contentEpoch:1});
    }
    expect(parsed.searchParams.get('approvals')).toBe('pending');
    return Response.json({
      session:{logicalSessionId:'s', projectionEpoch:1, contentEpoch:1, latestSessionSeq:head},
      approvals:[{approvalId, logicalSessionId:'s', state:'pending', appServerEpoch:'current-writer'}],
    });
  }));
  const initial = await api.session('s');
  expect(initial.approval?.id).toBe('first');
  urls.length = 0;
  approvalId = 'new-approval';
  const idle = await api.session('s', undefined, initial);
  expect(urls).toHaveLength(1);
  expect(idle.approval?.id).toBe('new-approval');
  expect(idle.events.map(e=>e.id)).toEqual(['event-1']);
  head = 2;
  const updated = await api.session('s', undefined, idle);
  expect(urls.at(-1)).toContain('afterSeq=1');
  expect(updated.events.map(e=>e.id)).toEqual(['event-1','event-2']);
});

it.each([true,false])('bounds history recovery and keeps skipped records pageable (head known: %s)', async headKnown => {
  const urls: URL[] = [];
  let loaded = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(url,'http://test');
    if (!u.pathname.endsWith('/events')) return Response.json({
      session:{logicalSessionId:'s',projectionEpoch:1,contentEpoch:1,...(headKnown ? {latestSessionSeq:loaded?1800:1} : {})},
      approvals:[],
    });
    urls.push(u);
    const after = Number(u.searchParams.get('afterSeq'));
    if (after) return Response.json({items:[event(after+1)],nextAfterSeq:after+1,throughSeq:1800,projectionEpoch:1,contentEpoch:1});
    const seq = loaded ? 1800 : 1;
    return Response.json({items:[event(seq)],throughSeq:seq,nextBeforeSeq:loaded?1800:null,projectionEpoch:1,contentEpoch:1});
  }));
  const first = await api.session('s');
  loaded = true;
  urls.length = 0;
  const refreshed = await api.session('s',undefined,first);
  expect(urls.map(u=>u.searchParams.get('afterSeq'))).toEqual(headKnown ? [null] : ['1','2','3',null]);
  expect(urls.every(u=>u.searchParams.get('images')==='links')).toBe(true);
  expect(refreshed.events.map(e=>e.id)).toEqual(['event-1800']);
  expect(refreshed.historyPage).toMatchObject({throughSeq:1800,nextBeforeSeq:1800});
});

it('tracks and clears the stored CSRF hint for cold startup preloading', () => {
  localStorage.clear();
  expect(hasStoredCsrf()).toBe(false);
  localStorage.setItem(CSRF_STORAGE_KEY, 'token-1');
  expect(hasStoredCsrf()).toBe(true);
  forgetStoredCsrf();
  expect(hasStoredCsrf()).toBe(false);
});
