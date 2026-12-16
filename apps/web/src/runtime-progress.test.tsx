// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RuntimeProgress } from './components/RuntimeProgress';
import { api } from './lib/api';
import type { SessionProgress } from './lib/types';
vi.mock('./lib/api',()=>({api:{sessionProgress:vi.fn()}}));
const progress:SessionProgress={sessionId:'session-a',nativeTurnId:'turn-a',state:'running',source:'codex_app_server_events',freshness:'live',updatedAt:'2026-01-01T00:00:00Z',contentAvailable:true,waitingForApproval:false,limited:false,items:[{id:'command',kind:'commandExecution',status:'running',title:'npm test',output:'checking module 1',updatedAt:'2026-01-01T00:00:00Z'}]};
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});
it('shows partial progress before completion, marks failed polls stale and stops when inactive',async()=>{
  vi.useFakeTimers();vi.mocked(api.sessionProgress).mockResolvedValue(progress);
  const view=render(<RuntimeProgress sessionId="session-a" active/>);
  await act(async()=>{});
  expect(screen.getByText('checking module 1')).toBeTruthy();
  expect(view.container.querySelector('summary')?.textContent).toContain('实时更新');
  const disclosure = view.container.querySelector('details')!;
  expect(disclosure.open).toBe(false);
  fireEvent.click(disclosure.querySelector('summary')!);
  expect(disclosure.open).toBe(true);
  fireEvent.keyDown(disclosure, {key:'Escape'});
  expect(disclosure.open).toBe(false);
  vi.mocked(api.sessionProgress).mockRejectedValueOnce(new Error('offline'));
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000);});
  expect(view.container.querySelector('summary')?.textContent).toContain('进度暂时无法更新');
  expect(screen.getByText('checking module 1')).toBeTruthy();
  view.rerender(<RuntimeProgress sessionId="session-a" active={false}/>);
  await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
  expect(api.sessionProgress).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText('运行进度')).toBeNull();
});
it('aborts the old session request and rejects a response for another session',async()=>{
  let complete!:(value:SessionProgress)=>void;
  vi.mocked(api.sessionProgress).mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;})).mockResolvedValue(progress);
  const view=render(<RuntimeProgress sessionId="session-a" active/>);
  const signal=vi.mocked(api.sessionProgress).mock.calls[0][1]!;
  view.rerender(<RuntimeProgress sessionId="session-b" active/>);
  await act(async()=>{complete(progress);});
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText('checking module 1')).toBeNull();
});

it('shares one poll per visible session, pauses in background and reconciles once on return', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    vi.mocked(api.sessionProgress).mockResolvedValue(progress);
    const view = render(<><RuntimeProgress sessionId="session-a" active/><RuntimeProgress sessionId="session-a" active/></>);
    await act(async () => {});
    expect(screen.getAllByText('checking module 1')).toHaveLength(2);
    expect(api.sessionProgress).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTimeAsync(30000).then(() => {}));
    expect(api.sessionProgress).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(api.sessionProgress).toHaveBeenCalledTimes(2);
    view.rerender(<RuntimeProgress sessionId="session-a" active/>);
    await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => {}));
    expect(api.sessionProgress).toHaveBeenCalledTimes(3);
  } finally { visibility.mockRestore(); }
});

it('uses the existing live summary until the first polling interval', async () => {
  vi.useFakeTimers();
  vi.mocked(api.sessionProgress).mockResolvedValue(progress);
  render(<RuntimeProgress sessionId="session-a" active initial={progress}/>);
  expect(screen.getByText('checking module 1')).toBeTruthy();
  expect(api.sessionProgress).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => {}));
  expect(api.sessionProgress).toHaveBeenCalledTimes(1);
});
