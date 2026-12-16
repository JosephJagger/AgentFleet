// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UpdateCenter } from './components/UpdateCenter';
import { HostUpdateStatus } from './components/HostUpdateStatus';
import { api } from './lib/api';
import type { Dashboard, HostOperation } from './lib/types';
vi.mock('./lib/api',()=>({api:{managedReleases:vi.fn().mockResolvedValue({channels:[]}),agentReleaseStatus:vi.fn(),hostOperations:vi.fn(),hostOperation:vi.fn(),release:vi.fn(),providerRuntimeOperation:vi.fn()}}));
vi.mock('./components/RuntimeReleasePanel',()=>({RuntimeReleasePanel:()=>null}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();vi.mocked(api.managedReleases).mockResolvedValue({configured:true,channels:[]});});
it('does not certify a running version without its health receipt',()=>{
  render(<HostUpdateStatus compact machine={{agentVersion:'1.2.3',reachability:'live',codexProfile:{agentUpdateState:'restarting',agentUpdateTarget:'1.2.3'}}}/>);
  expect(screen.getByText('已运行目标版本，升级健康回执待核验')).toBeTruthy();
});
it('does not confuse last reported offline status with current progress',()=>{
  render(<HostUpdateStatus compact machine={{agentVersion:'1.2.3',reachability:'unreachable',codexProfile:{agentUpdateState:'succeeded'}}}/>);
  expect(screen.getByText('离线，显示最后上报状态')).toBeTruthy();
});
it('deduplicates manual update requests and stops polling when closed',async()=>{
  vi.useFakeTimers();
  vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'1.0.1',publicVersion:'1.0.1',checkedAt:''});
  vi.mocked(api.release).mockResolvedValue({build:'test'} as never);
  vi.mocked(api.hostOperations).mockResolvedValue([]);
  let finish!:(operation:HostOperation)=>void;
  vi.mocked(api.hostOperation).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const dashboard={user:{platformAdmin:true},compatibilityProfile:{managedCodexVersion:'0.162.1',schemaHash:'',validationStatus:'verified'},machines:[{id:'test-host',name:'Synthetic host',identity:'paired',os:'linux',reachability:'live',agentVersion:'1.0.0',codexVersion:'0.162.1',maintenanceCapabilities:['agent.update'],codexProfile:{}}]} as unknown as Dashboard;
  const view=render(<UpdateCenter dashboard={dashboard}/>);
  await act(async()=>{});
  expect(view.container.querySelector('.update-center__components > div > small')).not.toBeNull();
  const button=screen.getByText('检查并更新');
  fireEvent.click(button);fireEvent.click(button);
  expect(api.hostOperation).toHaveBeenCalledTimes(1);
  await act(async()=>finish({id:'op-test',type:'agent.update',state:'accepted',updatedAt:'2026-01-01T00:00:00Z'} as HostOperation));
  expect(screen.getByRole('button',{name:'等待主机核验'}).hasAttribute('disabled')).toBe(true);
  view.unmount();
  await act(async()=>vi.advanceTimersByTimeAsync(30000));
  expect(api.agentReleaseStatus).toHaveBeenCalledTimes(1);
});

it('lets ordinary owners update their connection service without fetching admin release controls',async()=>{
  vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'1.0.1',publicVersion:'1.0.1',checkedAt:''});
  vi.mocked(api.hostOperations).mockResolvedValue([]);
  const dashboard={user:{platformAdmin:false},compatibilityProfile:{managedCodexVersion:'0.162.1',schemaHash:'',validationStatus:'verified'},machines:[{id:'test-host',name:'Synthetic host',identity:'paired',os:'linux',reachability:'live',agentVersion:'1.0.0',codexVersion:'0.162.1',maintenanceCapabilities:['agent.update'],codexProfile:{}}]} as unknown as Dashboard;
  const view=render(<UpdateCenter dashboard={dashboard}/>);
  await act(async()=>{});
  expect(view.container.textContent).toMatch(/Codex\s*\S+/);
  expect(view.container.querySelector('.update-center__components > div > small')).not.toBeNull();
  const button=screen.getByText('检查并更新').closest('button') as HTMLButtonElement;
  vi.mocked(api.hostOperation).mockResolvedValue({id:'op-owner',type:'agent.update',state:'accepted'} as HostOperation);
  expect(button.disabled).toBe(false);
  await act(async()=>{fireEvent.click(button);});
  expect(api.hostOperation).toHaveBeenCalledWith('test-host','agent.update',expect.any(String));
  expect(api.release).not.toHaveBeenCalled();
  expect(screen.queryByText(/全站托管目标与发布记录/)).toBeNull();
});

it.each([false,true])('confirms only explicitly offered host updates (platformAdmin=%s)',async(platformAdmin)=>{
  vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'1.0.1',publicVersion:'1.0.1',checkedAt:''});
  vi.mocked(api.hostOperations).mockResolvedValue([]);vi.mocked(api.release).mockResolvedValue({build:'test'} as never);
  vi.mocked(api.providerRuntimeOperation).mockResolvedValue({id:'op',type:'provider.runtime',state:'accepted'} as never);
  const host=(id:string,state:string)=>({id,name:id,identity:'paired',os:'linux',reachability:'live',agentVersion:'1.0.1',codexVersion:'0.162.1',maintenanceCapabilities:['agent.update','provider.runtime'],codexProfile:{source:'managed',runtimeUpdateState:state,runtimeUpdateTarget:'0.163.0'}});
  const dashboard={user:{platformAdmin},compatibilityProfile:{managedCodexVersion:'0.163.0',schemaHash:'',validationStatus:'verified'},machines:[host('host-a','awaiting_confirmation'),host('host-b','awaiting_confirmation'),host('host-c','preparing')]} as unknown as Dashboard;
  render(<UpdateCenter dashboard={dashboard}/>);
  await act(async()=>{});
  expect(api.providerRuntimeOperation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('确认全部 2 台主机的 Codex 更新'));
  await act(async()=>{});
  expect(api.providerRuntimeOperation).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.providerRuntimeOperation).mock.calls.map(call=>[call[0],call[1]])).toEqual([['host-a',{action:'confirm',provider:'codex',version:'0.163.0'}],['host-b',{action:'confirm',provider:'codex',version:'0.163.0'}]]);
  expect(screen.getByText('已提交 2 台主机的确认，主机会在任务和通话结束后切换。')).toBeTruthy();
});
it('offers no confirmation when no verified host update is pending',async()=>{
  vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'1.0.1',publicVersion:'1.0.1',checkedAt:''});
  vi.mocked(api.hostOperations).mockResolvedValue([]);
  const dashboard={user:{platformAdmin:false},compatibilityProfile:{managedCodexVersion:'',schemaHash:'',validationStatus:'unknown'},machines:[{id:'host-a',name:'host-a',identity:'paired',os:'linux',reachability:'live',agentVersion:'1.0.1',codexVersion:'0.162.1',codexProfile:{source:'managed'}}]} as unknown as Dashboard;
  render(<UpdateCenter dashboard={dashboard}/>);
  await act(async()=>{});
  expect(screen.queryByText('本站托管 Codex 目标')).toBeNull();expect(screen.queryByText(/确认全部/)).toBeNull();expect(screen.getByText('0.162.1')).toBeTruthy();
});

it('ordinary owners can explicitly upgrade installed Antigravity from Update Center',async()=>{
 vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'0.30.186',publicVersion:'0.30.186',checkedAt:''});
 vi.mocked(api.hostOperations).mockResolvedValue([]);
 vi.mocked(api.providerRuntimeOperation).mockResolvedValue({id:'ag-up',type:'provider.runtime',state:'accepted',updatedAt:new Date().toISOString()} as HostOperation);
 const host={id:'demo-03',name:'DEMO-03',identity:'paired',os:'linux',reachability:'live',agentVersion:'0.30.186',maintenanceCapabilities:['provider.runtime','agent.update'],agentRuntimes:{antigravity:{installed:true,version:'1.5.9'}},codexProfile:{}};
 const dashboard={user:{platformAdmin:false},compatibilityProfile:{},machines:[host]} as unknown as Dashboard;
 const view=render(<UpdateCenter dashboard={dashboard}/>);await act(async()=>{});
 expect(api.providerRuntimeOperation).not.toHaveBeenCalled();
 const button=screen.getByRole('button',{name:'检查并升级 Antigravity'});await act(async()=>{fireEvent.click(button);fireEvent.click(button);});
 expect(api.providerRuntimeOperation).toHaveBeenCalledTimes(1);expect(api.providerRuntimeOperation).toHaveBeenCalledWith('demo-03',{action:'update-native',provider:'antigravity',expectedVersion:'1.5.9'},expect.any(String));
 expect(screen.getByText('等待任务结束后更新')).toBeTruthy();expect(api.release).not.toHaveBeenCalled();
 view.rerender(<UpdateCenter dashboard={{...dashboard,machines:[{...host,reachability:'unreachable'} as never]}}/>);
 expect(screen.getByText('主机离线，连接后可升级')).toBeTruthy();expect(api.providerRuntimeOperation).toHaveBeenCalledTimes(1);
});
it('old connection services cannot receive a native Antigravity update',async()=>{
 vi.mocked(api.agentReleaseStatus).mockResolvedValue({status:'ready',expectedVersion:'0.30.186',publicVersion:'0.30.186',checkedAt:''});vi.mocked(api.hostOperations).mockResolvedValue([]);
 render(<UpdateCenter dashboard={{user:{platformAdmin:false},compatibilityProfile:{},machines:[{id:'old',name:'old',identity:'paired',reachability:'live',agentVersion:'0.30.185',maintenanceCapabilities:['provider.runtime'],agentRuntimes:{antigravity:{installed:true,version:'1.5.9'}},codexProfile:{}}]} as unknown as Dashboard}/>);await act(async()=>{});
 expect(screen.queryByRole('button',{name:'检查并升级 Antigravity'})).toBeNull();expect(api.providerRuntimeOperation).not.toHaveBeenCalled();
});
