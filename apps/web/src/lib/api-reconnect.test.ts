// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, subscribeToFleet } from './api';
import type { FleetSession } from './types';

class Socket extends EventTarget {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  close = vi.fn(() => { this.readyState = 3; }); // Deliberately no close event: a dead network can delay it.
  send(value: string) { this.sent.push(JSON.parse(value)); }
  constructor(public url: string) { super(); Socket.instances.push(this); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
}
let stop: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers(); Socket.instances = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function start() {
  const onChange = vi.fn(), onConnection = vi.fn(), onVolatile = vi.fn();
  let sequence = 3;
  stop = subscribeToFleet(() => [{id:'session-a',sessionSeq:sequence,projectionEpoch:1} as FleetSession], onChange, onConnection, onVolatile);
  return { onChange, onConnection, onVolatile, advanceSequence: () => { sequence = 9; } };
}
it('retires a silent OPEN connection and resumes from the current event cursor without sending commands', () => {
  const state = start(); const old = Socket.instances[0]; old.open();
  expect(old.sent.map(x => x.type)).toEqual(['subscribe','ping']);
  state.advanceSequence();
  vi.advanceTimersByTime(10_001);
  expect(old.close).toHaveBeenCalledOnce();
  expect(Socket.instances).toHaveLength(2);
  const current = Socket.instances[1]; current.open(); current.message({type:'pong'});
  expect(current.sent[0]).toMatchObject({type:'subscribe',lastAppliedSeq:9});
  expect(state.onChange).toHaveBeenCalledTimes(2);
  expect(state.onConnection.mock.calls.map(([value])=>value)).toEqual([true,false,true]);
  expect([...old.sent,...current.sent].every(x=>['subscribe','ping'].includes(String(x.type)))).toBe(true);
});
it('answered heartbeats keep a healthy connection open', () => {
  start(); const socket = Socket.instances[0]; socket.open(); socket.message({type:'pong'});
  for(let i=0;i<4;i++){ vi.advanceTimersByTime(25_000); socket.message({type:'pong'}); }
  expect(Socket.instances).toHaveLength(1); expect(socket.close).not.toHaveBeenCalled();
});
it('a stalled handshake is bounded and retried', () => {
  start(); const socket = Socket.instances[0];
  vi.advanceTimersByTime(10_500);
  expect(socket.close).toHaveBeenCalledOnce(); expect(Socket.instances).toHaveLength(2);
});
it('pauses while offline and reconnects immediately when the network returns', () => {
  const state = start(); Socket.instances[0].open();
  window.dispatchEvent(new Event('offline'));
  vi.advanceTimersByTime(120_000); expect(Socket.instances).toHaveLength(1);
  window.dispatchEvent(new Event('online')); vi.advanceTimersByTime(1);
  expect(Socket.instances).toHaveLength(2); expect(state.onConnection).toHaveBeenLastCalledWith(false);
});
it('probes on foreground/focus without indefinitely extending an outstanding heartbeat', () => {
  start(); const socket = Socket.instances[0]; socket.open(); socket.message({type:'pong'});
  window.dispatchEvent(new Event('focus'));
  vi.advanceTimersByTime(5_000); document.dispatchEvent(new Event('visibilitychange'));
  expect(socket.sent.filter(x=>x.type==='ping')).toHaveLength(2);
  vi.advanceTimersByTime(5_001); expect(Socket.instances).toHaveLength(2);
});
it('late old-socket events cannot affect its replacement or replay stale output', () => {
  const state = start(); const old = Socket.instances[0]; old.open();
  vi.advanceTimersByTime(10_001); const current = Socket.instances[1]; current.open();current.message({type:'pong'});
  old.dispatchEvent(new Event('close')); old.dispatchEvent(new Event('error')); old.dispatchEvent(new Event('open'));
  old.message({type:'event'});
  old.message({type:'volatile',eventType:'agent_message.delta',logicalSessionId:'session-a',nativeTurnId:'turn',payload:{delta:'stale'}});
  expect(state.onChange).toHaveBeenCalledTimes(2); expect(state.onVolatile).not.toHaveBeenCalled();
  expect(current.close).not.toHaveBeenCalled(); expect(state.onConnection).toHaveBeenLastCalledWith(true);
});
it('unsubscribe removes all retry timers and browser event listeners', () => {
  const state = start(); Socket.instances[0].open();stop!();stop=undefined;
  state.onConnection.mockClear();
  for(const name of ['online','offline','focus','pageshow'])window.dispatchEvent(new Event(name));
  document.dispatchEvent(new Event('visibilitychange'));vi.advanceTimersByTime(120_000);
  expect(Socket.instances).toHaveLength(1);expect(state.onConnection).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
});
it('switching focus unsubscribes the previous session and hidden pages stop history subscriptions', () => {
  let id = 'a';
  const focused = vi.fn(() => [{id,sessionSeq:3,projectionEpoch:1} as FleetSession]);
  const subscription = subscribeToFleet(focused, vi.fn(), vi.fn());
  stop = subscription;
  const socket = Socket.instances[0]; socket.open(); socket.message({type:'pong'});
  vi.advanceTimersByTime(5000);
  expect(focused).toHaveBeenCalledTimes(1);
  id = 'b'; subscription.syncSubscriptions(); subscription.syncSubscriptions();
  expect(socket.sent.filter(frame=>frame.type==='subscribe')).toHaveLength(2);
  expect(socket.sent).toContainEqual({type:'unsubscribe',logicalSessionId:'a'});
  expect(socket.sent).toContainEqual({type:'subscribe',logicalSessionId:'b',lastAppliedSeq:3,projectionEpoch:1,notificationsOnly:true,snapshot:"revision-v1"});
  vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(socket.sent.at(-1)).toEqual({type:'unsubscribe',logicalSessionId:'b'});
});
it('machine notifications carry state without masquerading as history refreshes', () => {
  const {onChange} = start(); const socket=Socket.instances[0];socket.open();socket.message({type:'pong'});
  socket.message({type:'machine.changed',machine:{machineId:'host',reachability:'online'}});
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({type:'machine.changed',machine:expect.objectContaining({id:'host'})}));
  const calls=onChange.mock.calls.length;
  socket.message({type:'event',event:{logicalSessionId:'not-focused'}});
  expect(onChange).toHaveBeenCalledTimes(calls);
});

it('negotiates compact machine updates and preserves all unchanged fields', () => {
  const {onChange}=start();const socket=Socket.instances[0];socket.open();
  expect(socket.url).toContain('machineUpdates=delta-v1&visible=true');
  const codexCatalog={models:[{id:'original'}]};
  socket.message({type:'machine.changed',machine:{machineId:'host',name:'Original',reachability:'online',codexCatalog,maintenanceCapabilities:['session.reconcile'],discovery:{agentRuntimes:{claude:{installed:true}}}}});
  socket.message({type:'machine.patch',machineId:'host',changes:{capacity:'busy',lastHeartbeatAt:'now'},removed:[]});
  expect(onChange).toHaveBeenLastCalledWith({type:'machine.changed',machine:expect.objectContaining({id:'host',name:'Original',capacity:'busy',codexCatalog,maintenanceCapabilities:['session.reconcile'],agentRuntimes:{claude:{installed:true}}})});
  socket.message({type:'machine.patch',machineId:'host',changes:{codexCatalog:null,capacity:'idle'},removed:['discovery']});
  expect(onChange.mock.calls.at(-1)?.[0].machine).toMatchObject({capacity:'idle',codexCatalog:null,agentRuntimes:{}});
});
it('pauses machine traffic at the server while hidden and keeps in-flight baselines', () => {
  const {onChange}=start();const socket=Socket.instances[0];socket.open();socket.message({type:'pong'});
  vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');document.dispatchEvent(new Event('visibilitychange'));
  expect(socket.sent).toContainEqual({type:'fleet.visibility',visible:false});
  socket.message({type:'machine.changed',machine:{machineId:'host',name:'Kept',reachability:'online'}});
  vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');document.dispatchEvent(new Event('visibilitychange'));
  expect(socket.sent).toContainEqual({type:'fleet.visibility',visible:true});
  socket.message({type:'machine.patch',machineId:'host',changes:{capacity:'busy'},removed:[]});
  expect(onChange.mock.calls.at(-1)?.[0].machine).toMatchObject({name:'Kept',capacity:'busy'});
});
it('rejects baseless patches and clears old machine baselines on reconnect', () => {
  const {onChange}=start();const old=Socket.instances[0];old.open();
  old.message({type:'machine.changed',machine:{machineId:'host',name:'Old'}});
  vi.advanceTimersByTime(10_001);const current=Socket.instances[1];current.open();const count=onChange.mock.calls.length;
  current.message({type:'machine.patch',machineId:'host',changes:{capacity:'busy'},removed:[]});
  expect(onChange).toHaveBeenCalledTimes(count);
  current.message({type:'machine.changed',machine:{machineId:'host',name:'New'}});
  expect(onChange.mock.calls.at(-1)?.[0].machine.name).toBe('New');
});

it('recovers after a missed online event when a suspended mobile tab returns to foreground', () => {
  const state = start();
  Socket.instances[0].open();
  window.dispatchEvent(new Event('offline'));
  vi.advanceTimersByTime(120_000);
  expect(Socket.instances).toHaveLength(1);
  // Mobile browsers can restore connectivity while suspended without firing "online".
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(1);
  expect(Socket.instances).toHaveLength(2);
  Socket.instances[1].open();
  expect(state.onConnection).toHaveBeenLastCalledWith(true);
});

it('recovers from a stale navigator.onLine=false once a same-origin API call succeeds', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ authenticated: true, clientSessionId: 'cs1' }), { status: 200 })));
  const state = start();
  expect(Socket.instances).toHaveLength(0);
  expect(state.onConnection).toHaveBeenLastCalledWith(false);
  // Visibility alone respects navigator.onLine === false while truly offline.
  window.dispatchEvent(new Event('pageshow'));
  vi.advanceTimersByTime(1);
  expect(Socket.instances).toHaveLength(0);
  // Once HTTP traffic to the control plane succeeds, WebSocket reconnects immediately.
  await api.agentReleaseStatus();
  vi.advanceTimersByTime(1);
  expect(Socket.instances).toHaveLength(1);
  Socket.instances[0].open();
  expect(state.onConnection).toHaveBeenLastCalledWith(true);
});

it('retires a silently closed socket on pageshow and periodic probe when the close event was dropped', () => {
  const state = start();
  const first = Socket.instances[0];
  first.open();
  first.message({ type: 'pong' });
  // Simulate iOS closing the underlying socket in background without delivering a close event.
  first.readyState = 3;
  window.dispatchEvent(new Event('pageshow'));
  vi.advanceTimersByTime(1);
  expect(Socket.instances).toHaveLength(2);
  const second = Socket.instances[1];
  second.open();
  second.message({ type: 'pong' });
  second.readyState = 3;
  vi.advanceTimersByTime(25_001);
  expect(Socket.instances).toHaveLength(3);
  Socket.instances[2].open();
  expect(state.onConnection).toHaveBeenLastCalledWith(true);
});

it('skips identical initial snapshots but reconciles changed detail and real approval notices', () => {
  const changed = vi.fn();
  stop = subscribeToFleet([{id:'s',detailRevision:'same'} as FleetSession], changed, vi.fn());
  const socket = Socket.instances[0]; socket.open(); changed.mockClear();
  socket.message({type:'snapshot',logicalSessionId:'s',detailRevision:'same'});
  expect(changed).not.toHaveBeenCalled();
  socket.message({type:'snapshot',logicalSessionId:'s',detailRevision:'new'});
  socket.message({type:'approval.changed',logicalSessionId:'s'});
  socket.message({type:'snapshot',session:{logicalSessionId:'s'}});
  expect(changed.mock.calls.map(([notice])=>notice.type)).toEqual(['snapshot','approval.changed','snapshot']);
});
