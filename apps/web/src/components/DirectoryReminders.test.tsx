// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DirectoryReminders,DirectoryReminderSettings} from './DirectoryReminders';
import {api} from '../lib/api';
import type {PendingCommit} from '../lib/types';
vi.mock('../lib/api',()=>({api:{directorySessions:vi.fn(),previewDirectoryChanges:vi.fn(),readHostOperation:vi.fn(),directoryReminderSettings:vi.fn(),setDirectoryReminderEnabled:vi.fn()}}));
const item:PendingCommit={id:'m:/repo',machineId:'m',machineName:'Host',projectId:'p',projectAlias:'Project',path:'/repo',projects:[{id:'p',alias:'Project',provider:'claude',cwd:'/repo',worktree:false,canCreate:true}],checkedAt:'2026-11-10',previewSupported:true,dismissalToken:'a'.repeat(64)};
beforeEach(()=>{vi.resetAllMocks();HTMLDialogElement.prototype.showModal=function(){this.open=true;};vi.mocked(api.directorySessions).mockResolvedValue({sessions:[{id:'s',title:'Existing task',projectId:'p',provider:'claude'}]});vi.mocked(api.previewDirectoryChanges).mockResolvedValue({id:'op',type:'directory.changes',state:'succeeded',createdAt:'now',updatedAt:'now',result:{files:[{path:'file.txt',status:' M',diff:'-before\n+after'}],limited:false}});});
afterEach(cleanup);
it('loads preview only on click; explicit session choice and new conversation never send tasks',async()=>{
 const onOpen=vi.fn(),onNew=vi.fn();render(<DirectoryReminders items={[item]} onOpen={onOpen} onNew={onNew}/>);
 expect(api.previewDirectoryChanges).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'查看改动'}));
 await screen.findByText(/file.txt/);expect(api.previewDirectoryChanges).toHaveBeenCalledTimes(1);expect(onOpen).not.toHaveBeenCalled();
 expect((screen.getByRole('button',{name:'打开会话'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(screen.getByLabelText('选择会话'),{target:{value:'s'}});fireEvent.click(screen.getByRole('button',{name:'打开会话'}));expect(onOpen).toHaveBeenCalledWith('s');
 fireEvent.click(screen.getByRole('button',{name:'查看改动'}));await screen.findByText(/file.txt/);fireEvent.click(screen.getByRole('button',{name:'新建会话'}));expect(onNew).toHaveBeenCalledWith(item,item.projects[0]);
});
it('closing the preview aborts waiting rather than continuing background polling',async()=>{
 vi.mocked(api.previewDirectoryChanges).mockResolvedValue({id:'op',type:'directory.changes',state:'running',createdAt:'now',updatedAt:'now'});
 render(<DirectoryReminders items={[item]} onOpen={vi.fn()}/>);fireEvent.click(screen.getByRole('button',{name:'查看改动'}));await waitFor(()=>expect(api.previewDirectoryChanges).toHaveBeenCalled());
 const signal=vi.mocked(api.previewDirectoryChanges).mock.calls[0]![2]!;fireEvent.click(screen.getByRole('button',{name:'关闭'}));expect(signal.aborted).toBe(true);expect(api.readHostOperation).not.toHaveBeenCalled();
});
it('mute is separate from ignore and legacy hosts offer an update instead of failing a preview',async()=>{
 const onMute=vi.fn().mockResolvedValue(undefined);render(<DirectoryReminders items={[{...item,previewSupported:false,dismissalToken:undefined}]} onOpen={vi.fn()} onMute={onMute}/>);
 fireEvent.click(screen.getByRole('button',{name:'关闭此目录提醒'}));await waitFor(()=>expect(onMute).toHaveBeenCalled());expect((screen.getByRole('button',{name:'忽略当前改动'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole('button',{name:'查看改动'}));await screen.findByText(/请在更新中心升级/);expect(api.previewDirectoryChanges).not.toHaveBeenCalled();
});
it('project settings restore directory reminders persistently',async()=>{
 vi.mocked(api.directoryReminderSettings).mockResolvedValue({disabled:[{machineId:'m',path:'/repo'}]});vi.mocked(api.setDirectoryReminderEnabled).mockResolvedValue({ok:true});
 render(<DirectoryReminderSettings projectId='p'/>);fireEvent.click(await screen.findByRole('button',{name:'重新开启提醒'}));await screen.findByText('未关闭此项目的目录提醒。');expect(api.setDirectoryReminderEnabled).toHaveBeenCalledWith('m:/repo',true);
});
