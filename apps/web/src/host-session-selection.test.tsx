// @vitest-environment jsdom
import {useEffect} from 'react';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {hostSessionGroups,preferredHostSession,rememberHostSession,rememberedHostSession} from './lib/host-session-selection';
import {HostSessions} from './components/HostSessions';
import {setTheme,type Theme} from './lib/theme';
import type {FleetSession,Machine} from './lib/types';
vi.mock('./lib/api',()=>({api:{sessionProgress:vi.fn()}}));
const machine={id:'host',reachability:'live'} as Machine;
const session=(id:string,running=false):FleetSession=>({id,machineId:'host',title:id,projectAlias:'Project',nativeThreadId:id,lastActivityAt:'2026-01-01',activeTurnId:running?'turn-'+id:undefined,state:{ownership:'agentfleet_owned',currentTurn:running?'in_progress':'none',reachability:'live',unknownFreeze:false,waitReason:'none'}} as FleetSession);
afterEach(()=>{cleanup();sessionStorage.clear();setTheme('daylight');vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('selects one running session, remembers among several, never falls back to an idle or foreign session',()=>{
 const a=session('a',true),b=session('b',true),idle=session('idle');
 expect(preferredHostSession(hostSessionGroups([a,idle],machine),'idle')).toBe('a');
 const groups=hostSessionGroups([a,b,idle,{...a,machineId:'other'}],machine);
 expect(groups.running.map(s=>s.id)).toEqual(['a','b']);expect(groups.managed.map(s=>s.id)).toEqual(['idle']);
 expect(preferredHostSession(groups,'b')).toBe('b');expect(preferredHostSession(groups,'idle')).toBeUndefined();expect(preferredHostSession(groups,'deleted')).toBeUndefined();
 expect(preferredHostSession(hostSessionGroups([idle],machine),'idle')).toBeUndefined();
 expect(preferredHostSession(hostSessionGroups([idle],machine))).toBeUndefined();
});
it('excludes unmanaged idle and drafts; marks offline/frozen tasks as managed instead of claiming they run',()=>{
 const a=session('a',true);
 expect(hostSessionGroups([a],{...machine,reachability:'unreachable'}).running).toEqual([]);
 const frozen={...a,state:{...a.state,unknownFreeze:true}};
 expect(hostSessionGroups([frozen],machine).managed).toEqual([frozen]);
 expect(hostSessionGroups([{...a,activeTurnId:undefined,nativeThreadId:undefined,state:{...a.state,currentTurn:'none'}},{...session('x'),state:{...a.state,currentTurn:'none',ownership:'claimable'}}],machine).managed).toEqual([]);
});
it('keeps per-host browser memory isolated by owner and rejects invalid storage',()=>{
 rememberHostSession('owner-a','host','a');rememberHostSession('owner-a','other','b');
 expect(rememberedHostSession('owner-a','host')).toBe('a');expect(rememberedHostSession('owner-a','other')).toBe('b');expect(rememberedHostSession('owner-b','host')).toBeUndefined();
 sessionStorage.setItem('agentfleet.host-session:owner-a','bad json');expect(rememberedHostSession('owner-a','host')).toBeUndefined();
});
it('renders two compact rows, masks names and moves completed sessions without navigating',()=>{
 setTheme('buzhoushan');vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
 vi.stubEnv('VITE_MASK_DISPLAY_TERMS','cloudexample,gardenmoon');
 const onSelect=vi.fn(),a=session('a',true);a.title='CLOUDEXAMPLE work';a.projectAlias='gardenmoon';
 const props={machine,sessions:[a,session('idle')],onSelect,onBrowse:vi.fn(),onCreate:vi.fn(),children:<div>Selected conversation</div>};
 const view=render(<HostSessions {...props}/>);
 expect(within(within(screen.getByRole('region',{name:'Codex'})).getByRole('region',{name:'正在运行'})).getByText('c****e work',{exact:false})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/c\*\*\*\*e work/}));expect(onSelect).toHaveBeenCalledWith('a');onSelect.mockClear();
 view.rerender(<HostSessions {...props} sessions={[{...a,activeTurnId:undefined,state:{...a.state,currentTurn:'completed'}},session('idle')]}/>);
 expect(screen.queryByRole('region',{name:'正在运行'})).toBeNull();expect(within(within(screen.getByRole('region',{name:'Codex'})).getByRole('region',{name:'已接管'})).getByText('c****e work')).toBeTruthy();expect(onSelect).not.toHaveBeenCalled();
 expect(screen.getByText('Selected conversation')).toBeTruthy();expect(screen.queryByText('gardenmoon')).toBeNull();
});
it('shows explicit empty states and browse/create actions',()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});const browse=vi.fn(),create=vi.fn();
 const props={machine,sessions:[],onSelect:vi.fn(),onBrowse:browse,onCreate:create,children:<div>Conversation</div>};render(<HostSessions {...props}/>);
 expect(screen.getByText('暂无运行会话')).toBeTruthy();expect(screen.getByText('暂无已接管会话')).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'展开项目与会话'}));expect(browse).toHaveBeenCalledOnce();fireEvent.click(screen.getByRole('button',{name:'新会话'}));expect(create).toHaveBeenCalledOnce();

});

it('hides the switcher for a sole running session without remounting the conversation',()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
 const mounted=vi.fn(),unmounted=vi.fn();function Conversation(){useEffect(()=>{mounted();return unmounted;},[]);return <div>Stable conversation</div>;}
 const a=session('a',true);const props={machine,sessions:[a],selectedId:'a',onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<Conversation/>};
 const view=render(<HostSessions {...props}/>);
 expect(screen.queryByLabelText('当前主机会话切换')).toBeNull();expect(screen.getByText('Stable conversation')).toBeTruthy();
 for(const sessions of [[a,session('b',true)],[a,session('idle')]]) {
  view.rerender(<HostSessions {...props} sessions={sessions}/>);expect(screen.queryByLabelText('当前主机会话切换')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'切换会话'}));expect(screen.getByLabelText('当前主机会话切换')).toBeTruthy();
  expect(props.onBrowse).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector<HTMLButtonElement>('.buzhou-session-window')!);expect(props.onSelect).toHaveBeenCalledWith('a');
  view.rerender(<HostSessions {...props}/>);expect(screen.queryByLabelText('当前主机会话切换')).toBeNull();
 }
 expect(mounted).toHaveBeenCalledOnce();expect(unmounted).not.toHaveBeenCalled();
});

it.each<Theme>(['official','cyber','daylight','midnight','forest','eyecare','matrix','frozen','wizard','starwars','spirited','rivendell','mario','wukong','nezha','whitesnake','qingming','jiangshan','buzhoushan'])('clears manual selection independently of session data in %s',theme=>{
 setTheme(theme);
 vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
 const idle=session('idle');const props={machine,sessions:[idle],selectedId:'idle',onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<div>Conversation</div>};
 const view=render(<HostSessions {...props}/>);
 const open=()=>fireEvent.click(screen.getByRole('button',{name:'切换会话'}));
 const card=()=>document.querySelector<HTMLButtonElement>('.buzhou-session-window')!;
 open();expect(card().getAttribute('aria-pressed')).toBe('false');
 fireEvent.click(card());open();expect(card().getAttribute('aria-pressed')).toBe('true');
 view.rerender(<HostSessions {...props} sessions={[{...idle,lastActivityAt:'2026-02-01'}]}/>);expect(card().getAttribute('aria-pressed')).toBe('true');
 view.rerender(<HostSessions {...props} machine={{...machine,id:'other'}}/>);
 view.rerender(<HostSessions {...props}/>);open();expect(card().getAttribute('aria-pressed')).toBe('false');
 fireEvent.click(card());view.unmount();render(<HostSessions {...props}/>);open();expect(card().getAttribute('aria-pressed')).toBe('false');
 fireEvent.click(card());open();expect(card().getAttribute('aria-pressed')).toBe('true');
});

it('always separates Codex and Claude Code, including hosts with no Claude installation',()=>{
 vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
 const codex=session('codex-running',true),claude={...session('claude-idle'),provider:'claude' as const};
 const props={machine:{...machine,agentRuntimes:{claude:{installed:false,version:null}}},sessions:[codex,claude],onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<div/>};
 const view=render(<HostSessions {...props}/>);
 const codexGroup=within(screen.getByRole('region',{name:'Codex'})),claudeGroup=within(screen.getByRole('region',{name:'Claude Code'}));
 expect(codexGroup.getByText('codex-running')).toBeTruthy();expect(codexGroup.queryByText('claude-idle')).toBeNull();
 expect(claudeGroup.getByText('claude-idle')).toBeTruthy();expect(claudeGroup.queryByText('codex-running')).toBeNull();expect(claudeGroup.getByText('未安装')).toBeTruthy();
 view.rerender(<HostSessions {...props} sessions={[codex]}/>);
 expect(screen.queryByRole('region',{name:'Claude Code'})).toBeNull();
 view.rerender(<HostSessions {...props} sessions={[codex]} provider="claude"/>);
 expect(screen.getByText('未安装')).toBeTruthy();
 expect(screen.getByText('暂无运行会话')).toBeTruthy();
 expect(screen.getByText('暂无已接管会话')).toBeTruthy();
 expect(screen.getByRole('button',{name:/正在运行 0 · 已接管 0/})).toBeTruthy();
 view.rerender(<HostSessions {...props} provider="claude"/>);
 expect(screen.getByText('claude-idle')).toBeTruthy();
 expect(screen.queryByText('暂无已接管会话')).toBeNull();
 expect(screen.getByRole('button',{name:/正在运行 0 · 已接管 1/})).toBeTruthy();
});

it('keeps the provider picker visible with a collapsed session list and filters the open list',()=>{
 const onProviderChange=vi.fn();const sessions=[session('codex-task'),{...session('claude-task'),provider:'claude' as const}];
 const props={machine:{...machine,agentRuntimes:{claude:{installed:true}}} as Machine,sessions,selectedId:'codex-task',provider:'codex' as const,onProviderChange,onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<div>conversation</div>};
 const view=render(<HostSessions {...props}/>);
 expect(screen.queryByLabelText('当前主机会话切换')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'选择 Agent'}));
 expect(screen.getAllByRole('menuitemradio')).toHaveLength(9);
 expect(screen.queryByRole('menuitemradio',{name:/Cursor/})).toBeNull();
 fireEvent.click(screen.getByRole('menuitemradio',{name:/Claude Code/}));
 expect(onProviderChange).toHaveBeenCalledWith('claude');
 view.rerender(<HostSessions {...props} selectedId={undefined} provider="claude"/>);
 expect(screen.getByText('claude-task')).toBeTruthy();expect(screen.queryByText('codex-task')).toBeNull();
 expect(screen.getByRole('button',{name:'选择 Agent'})).toBeTruthy();
});

it('defaults to all providers and keeps all while selecting a conversation',()=>{
 const rows=[session('codex-all'),{...session('claude-all'),provider:'claude' as const},{...session('qwen-all'),provider:'qwen' as const},{...session('foreign'),machineId:'elsewhere'}];
 const props={machine,sessions:rows,onProviderChange:vi.fn(),onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<div/>};
 const view=render(<HostSessions {...props}/>);
 expect(screen.getByRole('button',{name:'选择 Agent'}).textContent).toContain('全部');
 for(const name of ['codex-all','claude-all','qwen-all'])expect(screen.getByText(name)).toBeTruthy();
 expect(screen.queryByText('foreign')).toBeNull();
 view.rerender(<HostSessions {...props} selectedId="claude-all"/>);
 expect(screen.getByRole('button',{name:'选择 Agent'}).textContent).toContain('全部');
 view.rerender(<HostSessions {...props} provider="claude"/>);
 expect(screen.queryByText('codex-all')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'选择 Agent'}));
 fireEvent.click(screen.getByRole('menuitemradio',{name:/全部/}));expect(props.onProviderChange).toHaveBeenCalledWith('all');
});

it('puts owned native sessions first, including running ones, and retains display order for ties',()=>{
 const props={machine,onSelect:vi.fn(),onBrowse:vi.fn(),onCreate:vi.fn(),children:<div/>};
 const rows=[{...session('kimi-owned',true),provider:'kimi' as const},{...session('claude-owned'),provider:'claude' as const},{...session('foreign'),machineId:'other'},{...session('unmanaged',true),provider:'cursor' as const,state:{...session('unmanaged').state,ownership:'claimable' as const,currentTurn:'in_progress' as const}}];
 const view=render(<HostSessions {...props} sessions={rows}/>);
 const names=()=>[...view.container.querySelectorAll('.buzhou-session-provider h3')].map(el=>el.textContent);
 expect(names()).toEqual(['Claude Code','Kimi Code','Cursor']);
 view.rerender(<HostSessions {...props} sessions={[]}/>);
 expect(names()).toEqual([]);
});
