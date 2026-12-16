// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {api} from './lib/api';
import {useAntigravityPreferences,type AntigravityPreferences} from './lib/antigravity-preferences';
import {AntigravityControls,AntigravityShortcut} from './components/AntigravityControls';
vi.mock('./lib/api',()=>({api:{antigravityPreferences:vi.fn(),saveAntigravityPreferences:vi.fn(),devinPreferences:vi.fn(),saveDevinPreferences:vi.fn()}}));
const catalog:AntigravityPreferences={settings:null,revision:0,options:[{id:'model',category:'model',name:'Model',current:'gemini-native',values:[{value:'gemini-native',name:'Gemini Native'},{value:'gemini-fast',name:'Gemini Fast'}]},{id:'thinking_level',category:'thought_level',name:'Thinking level',current:'high',values:[{value:'high',name:'High'},{value:'max',name:'Max'}]}],models:[],observedAt:null,supported:true};
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});
it('does not poll an idle or failed catalog; explicit retry recovers and new events refresh bounded metadata',async()=>{
 vi.useFakeTimers();vi.mocked(api.antigravityPreferences).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(catalog);
 const view=renderHook(({seq})=>useAntigravityPreferences('s',seq),{initialProps:{seq:1}});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});expect(view.result.current.error).toBeTruthy();
 view.rerender({seq:20});await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});expect(api.antigravityPreferences).toHaveBeenCalledTimes(1);
 act(()=>view.result.current.reload());await act(async()=>{await vi.advanceTimersByTimeAsync(0);});expect(view.result.current.ready).toBe(true);expect(api.antigravityPreferences).toHaveBeenCalledTimes(2);
 await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});expect(api.antigravityPreferences).toHaveBeenCalledTimes(2);
 view.rerender({seq:21});await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(api.antigravityPreferences).toHaveBeenCalledTimes(3);
});
it('settings are scoped to the active session and stale responses cannot replace them',async()=>{
 vi.useFakeTimers();let finish!:(v:AntigravityPreferences)=>void;
 vi.mocked(api.antigravityPreferences).mockImplementationOnce(()=>new Promise(r=>{finish=r;})).mockResolvedValue(catalog);
 const view=renderHook(({id})=>useAntigravityPreferences(id,1),{initialProps:{id:'old'}});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});view.rerender({id:'new'});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});await act(async()=>{finish({...catalog,settings:{options:{model:'stale'}}});});expect(view.result.current.settings).toEqual({});
 vi.mocked(api.saveAntigravityPreferences).mockResolvedValue({...catalog,revision:1,settings:{options:{model:'gemini-fast'}}});
 await act(async()=>{await view.result.current.save({options:{model:'gemini-fast'}});});expect(api.saveAntigravityPreferences).toHaveBeenCalledWith('new',{revision:0,settings:{options:{model:'gemini-fast'}}});
});
it('renders native choices, clears dependent overrides on model change and keeps native permissions',async()=>{
 const save=vi.fn().mockResolvedValue(undefined),reload=vi.fn();
 const prefs={settings:{options:{thinking_level:'max'}},options:catalog.options,models:[],supported:true,observedAt:null,ready:true,error:'',save,reload};
 render(<AntigravityControls prefs={prefs} disabled={false}/>);
 expect(screen.getByRole('option',{name:'Gemini Fast'})).toBeTruthy();expect(screen.queryByRole('option',{name:'始终允许'})).toBeNull();
 fireEvent.change(screen.getByRole('combobox',{name:'模型'}),{target:{value:'gemini-fast'}});
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}));});expect(save).toHaveBeenCalledWith({options:{model:'gemini-fast'}});
 fireEvent.click(screen.getByRole('button',{name:'重新读取'}));expect(reload).toHaveBeenCalledOnce();
});

it.each(['auto','accept-edits',undefined])('retains the explicit Antigravity mode %s when switching or inheriting a model',async mode=>{
 const options=[...catalog.options,{id:'mode',category:'mode',name:'Mode',values:[{value:'auto',name:'Auto'},{value:'accept-edits',name:'Accept edits'}],current:'auto'}];
 const save=vi.fn().mockResolvedValue(undefined);
 const settings={options:{model:'gemini-native',thinking_level:'max',...(mode?{mode}:{})}};
 const prefs={settings,options,models:[],supported:true,observedAt:null,ready:true,error:'',save,reload:vi.fn()};
 render(<><AntigravityControls prefs={prefs} disabled={false}/><AntigravityShortcut prefs={prefs} onOpen={()=>{}}/></>);
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).toContain(`任务模式 · ${mode==='auto'?'Auto':mode==='accept-edits'?'Accept edits':'沿用原生'}`);
 for(const model of ['gemini-fast','']){
   fireEvent.change(screen.getByRole('combobox',{name:'模型'}),{target:{value:model}});
   await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}));});
   expect(save).toHaveBeenLastCalledWith({options:{...(model?{model}:{}),...(mode?{mode}:{})}});
 }
});

it('can disable the sandbox while retaining the saved Auto choice for when inheritance is restored',async()=>{
 const mode={id:'mode',name:'Mode',current:'auto',values:[{value:'default',name:'Default'},{value:'auto',name:'Auto'}]};
 const save=vi.fn().mockResolvedValue(undefined);
 const prefs={settings:{options:{mode:'auto'}},options:[catalog.options[0]!,mode],models:[],supported:true,terminalSandboxSupported:true,unsandboxedAutoApprovalSupported:true,observedAt:null,ready:true,error:'',save,reload:vi.fn()};
 const view=render(<AntigravityControls prefs={prefs} disabled={false}/>);
 fireEvent.change(screen.getByRole('combobox',{name:'终端沙盒'}),{target:{value:'off'}});
 const modeSelect=screen.getByRole<HTMLSelectElement>('combobox',{name:'任务模式'});
 expect(modeSelect.disabled).toBe(false);
 expect(Array.from(modeSelect.options,o=>o.value)).toEqual(['','default']);
 expect(modeSelect.value).toBe('');
 expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'执行权限'}).value).toBe('');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 const saved={terminalSandbox:'off',options:{mode:'auto'}} as const;
 expect(save).toHaveBeenLastCalledWith(saved);

 view.rerender(<AntigravityControls prefs={{...prefs,settings:saved}} disabled={false}/>);
 const autoApproval=screen.getByRole<HTMLInputElement>('checkbox',{name:'5 秒自动审批'});
 expect(autoApproval.checked).toBe(false);
 fireEvent.click(autoApproval);
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 const withSandboxOff={...prefs,settings:{...saved,autoApproveUnsandboxed:true} as const};
 expect(save).toHaveBeenLastCalledWith(withSandboxOff.settings);
 view.rerender(<><AntigravityControls prefs={withSandboxOff} disabled={false}/><AntigravityShortcut prefs={withSandboxOff} onOpen={()=>{}}/></>);
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).toContain('Default');
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).toContain('5 秒自动审批');
 expect(screen.queryByText(/项目内文件编辑可在 5 秒后/)).toBeNull();
 view.rerender(<><AntigravityControls prefs={{...withSandboxOff,projectEditAutoApprovalSupported:true}} disabled={false}/><AntigravityShortcut prefs={withSandboxOff} onOpen={()=>{}}/></>);
 expect(screen.getByText(/项目内文件编辑可在 5 秒后/)).toBeTruthy();
 expect(screen.queryByText(/Shopify Admin GraphQL 查询也会进入倒计时/)).toBeNull();
 view.rerender(<><AntigravityControls prefs={{...withSandboxOff,shopifyQueryAutoApprovalSupported:true}} disabled={false}/><AntigravityShortcut prefs={withSandboxOff} onOpen={()=>{}}/></>);
 expect(screen.getByText(/Shopify Admin GraphQL 查询也会进入倒计时/)).toBeTruthy();
 fireEvent.change(screen.getByRole('combobox',{name:'终端沙盒'}),{target:{value:''}});
 const restoredMode=screen.getByRole<HTMLSelectElement>('combobox',{name:'任务模式'});
 expect(restoredMode.disabled).toBe(false);
 expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'执行权限'}).value).toBe('auto');
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenLastCalledWith(prefs.settings);
});

it('selects native Turbo independently of five-second approvals and clears the override when inheriting',async()=>{
 const save=vi.fn().mockResolvedValue(undefined);
 const prefs={settings:{terminalSandbox:'off',autoApproveUnsandboxed:true,options:{mode:'auto'}} as const,
   options:catalog.options,models:[],supported:true,terminalSandboxSupported:true,turboSupported:true,
   unsandboxedAutoApprovalSupported:true,observedAt:null,ready:true,error:'',save,reload:vi.fn()};
 const view=render(<AntigravityControls prefs={prefs} disabled={false}/>);
 const policy=screen.getByRole('combobox',{name:'执行权限'});
 const sandbox=screen.getByRole<HTMLSelectElement>('combobox',{name:'终端沙盒'});
 expect(Array.from(sandbox.options,option=>option.value)).toEqual(['','off']);
 fireEvent.change(policy,{target:{value:'turbo'}});
 expect(sandbox.value).toBe('off');
 expect(sandbox.disabled).toBe(true);
 expect(screen.queryByRole('checkbox',{name:'5 秒自动审批'})).toBeNull();
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenCalledWith({terminalSandbox:'off',toolPermission:'always-proceed',options:{}});
 view.rerender(<AntigravityControls prefs={{...prefs,settings:{terminalSandbox:'off',toolPermission:'always-proceed',options:{mode:'plan'}}}} disabled={false}/>);
 fireEvent.change(policy,{target:{value:'request-review'}});
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenLastCalledWith({terminalSandbox:'off',toolPermission:'request-review',options:{mode:'plan'}});
 fireEvent.change(policy,{target:{value:''}});
 expect(sandbox.disabled).toBe(false);
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenLastCalledWith({options:{mode:'plan'}});
});

it('offers the four native presets and keeps shell isolation and Auto approval distinct',async()=>{
 const mode={id:'mode',name:'Mode',values:[{value:'default',name:'Default'},{value:'auto',name:'Auto'}]};
 const save=vi.fn().mockResolvedValue(undefined);
 const prefs={settings:{},options:[mode],models:[],supported:true,nativePresetsSupported:true,sandboxAvailable:true,turboSupported:true,terminalSandboxSupported:true,ready:true,error:'',observedAt:null,save,reload:vi.fn()};
 const view=render(<AntigravityControls prefs={prefs} disabled={false}/>);
 const policy=screen.getByRole<HTMLSelectElement>('combobox',{name:'执行权限'});
 expect(Array.from(policy.options,o=>o.text)).toEqual(['沿用原生','Request Review','Default','Auto','Turbo']);
 for(const [value,expected] of [['request-review',{terminalSandbox:'off',toolPermission:'request-review'}],['proceed-in-sandbox',{toolPermission:'proceed-in-sandbox'}],['auto',{options:{mode:'auto'}}]] as const){
   fireEvent.change(policy,{target:{value}});
   expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'终端沙盒'}).value).toBe(value==='request-review'?'off':'on');
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
   expect(save).toHaveBeenLastCalledWith(expected);
 }
 view.rerender(<AntigravityControls prefs={{...prefs,options:[],sandboxAvailable:false}} disabled={false}/>);
 expect(Array.from(policy.options,o=>o.disabled)).toEqual([false,false,true,true,false]);
});

it('lists native models in host order and saves an Orchestrator variant directly',async()=>{
 const save=vi.fn().mockResolvedValue(undefined);
 const models={id:'model',name:'Model',current:'base',values:[
   {value:'base',name:'Base'}, {value:'p1',name:'Orchestrator (Neon)'},{value:'p2',name:'Orchestrator (Carbon)'},{value:'p3',name:'Orchestrator (Argon)'},{value:'opus',name:'Claude Opus 5.5'}]};
 render(<AntigravityControls prefs={{settings:{options:{model:'p1'}},options:[models],models:[],ready:true,supported:true,observedAt:null,error:'',save,reload:vi.fn()}} disabled={false}/>);
 const picker=screen.getByRole<HTMLSelectElement>('combobox',{name:'模型'});
 expect(picker.value).toBe('p1');
 expect(Array.from(picker.options).slice(1).map(o=>o.text)).toEqual(models.values.map(v=>v.name));
 fireEvent.change(picker,{target:{value:'p2'}});
 expect(screen.getAllByRole('combobox')).toHaveLength(1);
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenLastCalledWith({options:{model:'p2'}});
});

it.each(['gemini-pro-orchestrator-neon','gemini-pro-orchestrator-carbon','agent'])('repairs an old Orchestrator override (%s) and hides the previous model effort in the picker and shortcut',async model=>{
 const save=vi.fn().mockResolvedValue(undefined);
 const onEditing=vi.fn();
 const options=catalog.options.map(o=>o.id==='model'?{...o,values:[...o.values,{value:model,name:`Orchestrator (${model})`}]}:o);
 const prefs={settings:{options:{model,mode:'auto',thought_level:'high'}},options,models:[],supported:true,observedAt:null,ready:true,error:'',save,reload:vi.fn()};
 render(<><AntigravityControls prefs={prefs} disabled={false} onEditingChange={onEditing}/><AntigravityShortcut prefs={prefs} onOpen={()=>{}}/></>);
 expect(screen.queryByRole('combobox',{name:'思考强度'})).toBeNull();
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).not.toContain('High');
 expect(onEditing).toHaveBeenLastCalledWith(true);
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}));});
 expect(save).toHaveBeenCalledWith({options:{model,mode:'auto'}});
});

it('Devin uses its own settings endpoints, shows native models and never polls a failed read',async()=>{
 vi.useFakeTimers();
 const data={...catalog,options:[{id:'model',name:'Model',category:'model',current:'swe-native',values:[{value:'swe-native',name:'Native SWE'},{value:'adaptive',name:'Adaptive'}]}]};
 vi.mocked(api.devinPreferences).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(data);
 const view=renderHook(({seq})=>useAntigravityPreferences('devin-session',seq,'devin'),{initialProps:{seq:1}});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 view.rerender({seq:20});await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
 expect(api.devinPreferences).toHaveBeenCalledTimes(1);
 act(()=>view.result.current.reload());await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(api.antigravityPreferences).not.toHaveBeenCalled();
 render(<AntigravityControls provider="Devin" prefs={view.result.current} disabled={false}/>);
 expect(screen.getByRole('option',{name:'Adaptive'})).toBeTruthy();
 vi.mocked(api.saveDevinPreferences).mockResolvedValue({...data,revision:1,settings:{options:{model:'adaptive'}}});
 fireEvent.change(screen.getByRole('combobox',{name:'模型'}),{target:{value:'adaptive'}});
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}));});
 expect(api.saveDevinPreferences).toHaveBeenCalledWith('devin-session',{settings:{options:{model:'adaptive'}},revision:0});
 expect(api.saveAntigravityPreferences).not.toHaveBeenCalled();
});

it('offers the selected draft model’s native efforts and keeps the mode before the first prompt',async()=>{
 const save=vi.fn().mockResolvedValue(undefined);
 const thought={id:'thought_level',category:'thought_level',name:'Thinking Level',current:'high',values:[{value:'high',name:'High'},{value:'xhigh',name:'Extra'}]};
 const mode={id:'mode',name:'Mode',current:'default',values:[{value:'default',name:'Default'},{value:'auto',name:'Auto'},{value:'plan',name:'Plan'}]};
 const prefs={settings:{},options:[catalog.options[0]!,thought,mode],models:[{value:'gemini-fast',name:'Gemini Fast',configOptions:[{...thought,current:undefined,values:[{value:'high',name:'High'}]}]}],
  supported:true,observedAt:null,ready:true,error:'',save,reload:vi.fn()};
 render(<AntigravityControls prefs={prefs} newAntigravitySession disabled={false}/>);
 expect(screen.getByRole('option',{name:'Extra'})).toBeTruthy();
 fireEvent.change(screen.getByRole('combobox',{name:'执行权限'}),{target:{value:'auto'}});
 fireEvent.change(screen.getByRole('combobox',{name:'模型'}),{target:{value:'gemini-fast'}});
 expect(screen.queryByRole('option',{name:'Extra'})).toBeNull();
 fireEvent.change(screen.getByRole('combobox',{name:'思考强度'}),{target:{value:'high'}});
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenCalledWith({options:{model:'gemini-fast',thought_level:'high',mode:'auto'}});
});

it('allows Plan and Accept edits alongside every execution permission preset and unsandboxed 5s approval',async()=>{
 const mode={id:'mode',name:'Mode',current:'auto',values:[{value:'default',name:'Default'},{value:'accept-edits',name:'Accept edits'},{value:'plan',name:'Plan'},{value:'auto',name:'Auto'}]};
 const save=vi.fn().mockResolvedValue(undefined);
 const base={settings:{},options:[catalog.options[0]!,mode],models:[],supported:true,nativePresetsSupported:true,sandboxAvailable:true,turboSupported:true,terminalSandboxSupported:true,unsandboxedAutoApprovalSupported:true,ready:true,error:'',observedAt:null,save,reload:vi.fn()};
 const view=render(<><AntigravityControls prefs={base} disabled={false}/><AntigravityShortcut prefs={base} onOpen={()=>{}}/></>);
 const modeSelect=screen.getByRole<HTMLSelectElement>('combobox',{name:'任务模式'});
 expect(Array.from(modeSelect.options,o=>o.value)).toEqual(['','default','accept-edits','plan']);
 for(const [preset,expected] of [
   ['request-review',{terminalSandbox:'off',toolPermission:'request-review',options:{mode:'plan'}}],
   ['proceed-in-sandbox',{toolPermission:'proceed-in-sandbox',options:{mode:'plan'}}],
   ['turbo',{terminalSandbox:'off',toolPermission:'always-proceed',options:{mode:'plan'}}],
 ] as const){
   fireEvent.change(screen.getByRole('combobox',{name:'执行权限'}),{target:{value:preset}});
   expect(modeSelect.disabled).toBe(false);
   fireEvent.change(modeSelect,{target:{value:'plan'}});
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
   expect(save).toHaveBeenLastCalledWith(expected);
 }
 view.rerender(<><AntigravityControls prefs={{...base,settings:{terminalSandbox:'off',toolPermission:'request-review',options:{mode:'plan'}}}} disabled={false}/><AntigravityShortcut prefs={{...base,settings:{terminalSandbox:'off',toolPermission:'request-review',options:{mode:'plan'}}}} onOpen={()=>{}}/></>);
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).toContain('任务模式 · Plan · Request Review');

 const unsandboxed={terminalSandbox:'off',autoApproveUnsandboxed:true,options:{mode:'accept-edits'}} as const;
 view.rerender(<><AntigravityControls prefs={{...base,settings:unsandboxed}} disabled={false}/><AntigravityShortcut prefs={{...base,settings:unsandboxed}} onOpen={()=>{}}/></>);
 expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'任务模式'}).value).toBe('accept-edits');
 expect(screen.getByRole('button',{name:'会话配置'}).textContent).toContain('任务模式 · Accept edits · 关闭终端沙盒 · 5 秒自动审批');

 // Switching from Auto to Request Review / Default / Inherit clears mode: 'auto' without wiping Plan/Accept edits.
 view.rerender(<AntigravityControls prefs={{...base,settings:{options:{mode:'auto'}}}} disabled={false}/>);
 fireEvent.change(screen.getByRole('combobox',{name:'执行权限'}),{target:{value:'request-review'}});
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'保存'})));
 expect(save).toHaveBeenLastCalledWith({terminalSandbox:'off',toolPermission:'request-review',options:{}});
});

it('loads the host catalog for an empty new session when discovery finishes before the first message',async()=>{
 vi.useFakeTimers();
 vi.mocked(api.antigravityPreferences).mockResolvedValueOnce({...catalog,options:[]}).mockResolvedValue(catalog);
 const view=renderHook(({ready})=>useAntigravityPreferences('new',0,'antigravity',ready),{initialProps:{ready:false}});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(view.result.current.options).toEqual([]);
 view.rerender({ready:true});
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(view.result.current.options).toEqual(catalog.options);
 await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
 expect(api.antigravityPreferences).toHaveBeenCalledTimes(2);
});
