// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {ProviderModelReload} from './components/ProviderModelReload';
import {api} from './lib/api';
import type {Machine,HostOperation} from './lib/types';

const host={id:'host',reachability:'live',agentVersion:'0.30.194'} as Machine;
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.useRealTimers();});

it('rereads the old session only after its own provider catalog has reached the panel',async()=>{
  vi.useFakeTimers();
  const succeeded:HostOperation={id:'operation',type:'catalog.refresh',createdAt:'2026-11-19',updatedAt:'2026-11-19',state:'succeeded',result:{catalogReported:false}};
  const start=vi.spyOn(api,'refreshHostModels').mockResolvedValue(succeeded);
  vi.spyOn(api,'readHostOperation').mockResolvedValue({...succeeded,result:{catalogReported:true}});
  const reload=vi.fn();
  render(<ProviderModelReload provider="antigravity" machine={host} onReload={reload}/>);
  const button=screen.getByRole('button');
  await act(async()=>{fireEvent.click(button);fireEvent.click(button);});
  expect(start).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith('host',expect.any(AbortSignal),'antigravity');
  expect(reload).not.toHaveBeenCalled();
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
  expect(reload).toHaveBeenCalledTimes(1);
});

it('offline and older hosts only reread the last reported preferences',()=>{
  const start=vi.spyOn(api,'refreshHostModels');
  const reload=vi.fn();
  const view=render(<ProviderModelReload provider="cursor" machine={{...host,reachability:'unreachable'}} onReload={reload}/>);
  fireEvent.click(screen.getByRole('button'));
  view.rerender(<ProviderModelReload provider="cursor" machine={{...host,agentVersion:'0.30.193'}} onReload={reload}/>);
  fireEvent.click(screen.getByRole('button'));
  expect(reload).toHaveBeenCalledTimes(2);
  expect(start).not.toHaveBeenCalled();
});
