// @vitest-environment jsdom
import { expect, it } from "vitest";
import { mapEvent } from "./lib/api";
import { conversationTimelineItems, createTimelineProjection, timelineItems } from "./lib/timeline-items";
import { isBuzhoushanChatEvent } from "./lib/buzhoushan-events";
import type { TimelineEvent } from "./lib/types";
const start: TimelineEvent = { id: "start", type: "item.started", sessionSeq: 304, occurredAt: "2026-09-07T11:29:07Z", nativeThreadId: "thread", nativeTurnId: "turn", nativeItemId: "item", actor: "user", body: "这是什么图片", payloadState: "present", images: ["image"] };
const done: TimelineEvent = { ...start, id: "done", type: "item.completed", sessionSeq: 305 };

it("displays agent warning details without exposing structured metadata or unrelated command details", () => {
  const detail = "宿主机历史发生压缩或重写；已重新建立同步游标，旧内容不会重复导入";
  const warning = mapEvent({ type: "agent.warning", payload: { code: "HISTORY_CURSOR_REBASED", detail, invalidatedApprovalIds: ["internal-id"] } });
  expect(warning).toMatchObject({ title: "Agent 警告", actor: "system", body: detail });
  expect(timelineItems([warning])[0].body).toBe(detail);
  expect(JSON.stringify(warning)).not.toContain("internal-id");
  expect(mapEvent({ type: "agent.warning", payload: { message: "Public warning", detail } }).body).toBe("Public warning");
  expect(mapEvent({ type: "agent.warning", payload: { detail: { internal: "not for display" } } }).body).toBeNull();
  expect(mapEvent({ type: "command.result", payload: { detail: "internal command detail" } }).body).toBeNull();
});

it.each(['THREAD_WRITER_BUSY','PROVIDER_NATIVE_BUSY','PROVIDER_OWNERSHIP_UNKNOWN'])("shows preflight refusal %s in chat, including Buzhoushan",code=>{
  const event=mapEvent({type:'command.result',payload:{state:'applied',commandType:'turn.start',detail:{code,message:'native refusal',private:'not for display'}}});
  expect(event).toMatchObject({title:'请求未执行成功',status:'failed'});
  expect(event.body).toContain('任务未启动');expect(event.body).toContain(code);
  expect(JSON.stringify(event)).not.toContain('not for display');
  expect(isBuzhoushanChatEvent(event)).toBe(true);
});
it('keeps uncertain command outcomes distinct from known refusal and successful receipts',()=>{
  const event=mapEvent({type:'command.result',payload:{state:'unknown',detail:{error:{code:'APP_SERVER_TIMEOUT',message:'Outcome unknown'}}}});
  expect(event).toMatchObject({status:'unknown',body:'Outcome unknown (APP_SERVER_TIMEOUT)'});
  expect(event.body).not.toContain('任务未启动');expect(isBuzhoushanChatEvent(event)).toBe(true);
  const success=mapEvent({type:'command.result',payload:{state:'applied',detail:{nativeTurnId:'turn'}}});
  expect(success).toMatchObject({title:'远端命令结果',status:null,body:null});
  expect(isBuzhoushanChatEvent(success)).toBe(false);
});

const receipt = (commandId: string | undefined, sessionSeq: number, state: string, code?: string) => mapEvent({
  eventId: `receipt-${sessionSeq}`, type: "command.result", sessionSeq,
  occurredAt: `2026-10-18T01:15:${String(sessionSeq).padStart(2, "0")}Z`,
  payload: { commandId, state, commandType: "turn.start", ...(code ? { detail: { code, message: "native refusal" } } : {}) },
});

it("同一请求的 claimed、invoking、responded、applied 仅显示一条最终回执", () => {
  const claimed = receipt("cmd-one", 1, "claimed");
  const invoking = receipt("cmd-one", 2, "invoking");
  const responded = receipt("cmd-one", 3, "responded", "THREAD_WRITER_BUSY");
  const applied = receipt("cmd-one", 4, "applied", "THREAD_WRITER_BUSY");
  const events = [claimed, invoking, responded, applied];
  expect(applied.commandId).toBe("cmd-one");
  expect(timelineItems(events)).toEqual([{ ...applied, id: "command-result:cmd-one" }]);
  expect(timelineItems([...events].reverse())).toEqual(timelineItems(events));
  expect(timelineItems([claimed])[0].id).toBe(timelineItems(events)[0].id);
  expect(timelineItems(events).filter(isBuzhoushanChatEvent)).toHaveLength(1);
});

it("相同错误的不同请求与缺失请求身份的回执不会误合并", () => {
  const events = [
    receipt("cmd-one", 1, "applied", "THREAD_WRITER_BUSY"),
    receipt("cmd-two", 2, "applied", "THREAD_WRITER_BUSY"),
    receipt(undefined, 3, "applied", "THREAD_WRITER_BUSY"),
    receipt(undefined, 4, "applied", "THREAD_WRITER_BUSY"),
  ];
  expect(timelineItems(events)).toHaveLength(4);
  expect(new Set(timelineItems(events).map(event => event.id)).size).toBe(4);
});

it("请求回执旧状态不会覆盖未知结果，仅更新的明确结果才能解除未知", () => {
  const old = receipt("cmd-one", 1, "responded", "THREAD_WRITER_BUSY");
  const unknown = receipt("cmd-one", 2, "unknown", "APP_SERVER_TIMEOUT");
  const applied = receipt("cmd-one", 3, "applied");
  expect(timelineItems([unknown, old])).toEqual([{ ...unknown, id: "command-result:cmd-one" }]);
  expect(timelineItems([applied, unknown, old])).toEqual([{ ...applied, id: "command-result:cmd-one" }]);
});

it("请求回执正文删除后不会从其他生命周期事件恢复，原事件不被修改", () => {
  const old = receipt("cmd-one", 1, "responded", "THREAD_WRITER_BUSY");
  const deleted = { ...old, payloadState: "deleted" as const, body: null, images: [] };
  const recent = receipt("cmd-one", 2, "applied", "THREAD_WRITER_BUSY");
  for (const events of [[deleted, recent], [recent, deleted]]) {
    expect(timelineItems(events)).toEqual([{ ...deleted, id: "command-result:cmd-one" }]);
  }
  expect(recent.id).toBe("receipt-2");
  expect(recent.body).toContain("THREAD_WRITER_BUSY");
});

it("同一原生消息的开始、完成和重复导入仅显示一次，使用稳定滚动锚点", () => {
  const result = timelineItems([start, done, { ...done, id: "imported", sessionSeq: 310 }]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ type: "item.completed", body: "这是什么图片", images: ["image"] });
  expect(result[0].id).toBe(timelineItems([start])[0].id);
  expect(result[0].id).toBe(timelineItems([done])[0].id);
  expect(timelineItems([done, start])[0].type).toBe("item.completed");
});
it("相同文字但不同消息、轮次或线程不能误合并；缺失身份的事件保留", () => {
  const events = [start, { ...done, nativeItemId: "second" }, { ...done, nativeTurnId: "second" }, { ...done, nativeThreadId: "second" }, { ...done, nativeItemId: undefined }, { ...done, nativeTurnId: undefined }];
  expect(timelineItems(events)).toHaveLength(events.length);
});
it("命令完成更新原卡片输出，删除记录不被旧事件恢复", () => {
  const output = timelineItems([{ ...start, command: "test", output: null }, { ...done, command: "test", output: "passed" }]);
  expect(output).toHaveLength(1); expect(output[0].output).toBe("passed");
  const deleted = { ...done, payloadState: "deleted" as const, images: [], body: null };
  expect(timelineItems([deleted, start])[0]).toMatchObject({ payloadState: "deleted", body: null, images: [] });
});
it("API 保留原生身份以合并真实 started/completed 图文事件", () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  const events = ["item.started", "item.completed"].map((type, i) => mapEvent({ eventId: `event-${i}`, type, sessionSeq: i + 1, nativeThreadId: "thread", nativeTurnId: "turn", payloadState: "present", payload: { item: { id: "native-item", type: "userMessage", content: [{ type: "text", text: "这是什么图片" }, { type: "image", url: png }] } } }));
  expect(timelineItems(events)).toHaveLength(1);
  expect(timelineItems(events)[0]).toMatchObject({ nativeItemId: "native-item", images: [png], body: "这是什么图片" });
});
it("把同一原生轮次的用量附加到 Turn 完成，并隐藏独立用量事件", () => {
  const completed = mapEvent({ eventId: "completed", type: "turn.completed", sessionSeq: 12, nativeThreadId: "thread", nativeTurnId: "turn", payload: { turn: { id: "turn", status: "completed" } } });
  const usage = (id: string, sessionSeq: number, totalTokens: number, lastTokens: number, inputTokens: number, lastInputTokens: number, cachedInputTokens: number, lastCachedInputTokens: number) => mapEvent({ eventId: id, type: "thread.usage", sessionSeq, nativeThreadId: "thread", nativeTurnId: "turn", payload: { usage: {
    total: { inputTokens, outputTokens: totalTokens - inputTokens, cachedInputTokens, reasoningOutputTokens: 0, totalTokens },
    last: { inputTokens: lastInputTokens, outputTokens: lastTokens - lastInputTokens, cachedInputTokens: lastCachedInputTokens, reasoningOutputTokens: 0, totalTokens: lastTokens },
  } } });
  expect(timelineItems([completed, usage("first", 10, 1000, 100, 800, 80, 600, 60), usage("second", 11, 1050, 50, 840, 40, 630, 30), usage("duplicate", 13, 1050, 50, 840, 40, 630, 30)]))
    .toEqual([expect.objectContaining({ id: "completed", turnTokens: 150, turnCacheHitRate: 75 })]);
  expect(timelineItems([completed])[0]).toMatchObject({ id: "completed", turnTokens: null, turnCacheHitRate: null });
});
it("累计计数器重置时采用原生末次请求，零输入不虚构缓存命中率", () => {
  const completed = mapEvent({ eventId: "completed", type: "turn.completed", sessionSeq: 3, nativeThreadId: "thread", nativeTurnId: "turn", payload: { turn: { id: "turn", status: "completed" } } });
  const first = mapEvent({ eventId: "first", type: "thread.usage", sessionSeq: 1, nativeThreadId: "thread", nativeTurnId: "turn", payload: { usage: {
    total: { inputTokens: 90, outputTokens: 10, cachedInputTokens: 45, reasoningOutputTokens: 0, totalTokens: 100 },
    last: { inputTokens: 90, outputTokens: 10, cachedInputTokens: 45, reasoningOutputTokens: 0, totalTokens: 100 },
  } } });
  const reset = mapEvent({ eventId: "reset", type: "thread.usage", sessionSeq: 2, nativeThreadId: "thread", nativeTurnId: "turn", payload: { usage: {
    total: { inputTokens: 0, outputTokens: 10, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
    last: { inputTokens: 0, outputTokens: 10, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
  } } });
  expect(timelineItems([first, reset, completed])[0]).toMatchObject({ turnTokens: 110, turnCacheHitRate: 50 });
  expect(timelineItems([reset, completed])[0]).toMatchObject({ turnTokens: 10, turnCacheHitRate: null });
});
it("Claude 原生顺序纠正补同步错位，并合并历史和实时回复", () => {
  const message=(seq:number,item:string,text:string,type:string,turn:string)=>mapEvent({eventId:`e${seq}`,sessionSeq:seq,type:"item.completed",nativeThreadId:"claude_original",nativeTurnId:turn,nativeItemId:item,payload:{item:{id:item,type,text,content:[{type:"text",text}]}}});
  const order=mapEvent({eventId:"order",sessionSeq:4,type:"thread.history.order",nativeThreadId:"claude_original",payload:{items:[{itemId:"user",index:0,occurredAt:"2026-09-30T06:00:00Z"},{itemId:"answer",index:100,occurredAt:"2026-09-30T06:00:01Z"}]}});
  const result=timelineItems([message(1,"answer","reply","agentMessage","live-turn"),message(2,"user","429?","userMessage","history-user"),message(3,"answer","reply","agentMessage","history-answer"),order]);
  expect(result.map(e=>e.body)).toEqual(["429?","reply"]);
  expect(result[0]?.occurredAt).toBe("2026-09-30T06:00:00Z");
});

it("原生进度更新同一卡片，旧事件和另一轮任务不能覆盖完成状态", () => {
  const running = mapEvent({ type: "codex.hook_status", eventId: "hook-start", sessionSeq: 1, nativeThreadId: "thread", nativeTurnId: "turn", nativeItemId: "hook", payload: { message: "running" } });
  const completed = { ...running, id: "hook-done", sessionSeq: 2, body: "completed" };
  expect(timelineItems([completed, running])).toEqual([expect.objectContaining({ body: "completed", title: "Hook 状态" })]);
  expect(timelineItems([running, completed, { ...completed, nativeTurnId: "other" }])).toHaveLength(2);
  const deleted = { ...completed, payloadState: "deleted" as const, body: null };
  expect(timelineItems([deleted, running])[0]).toMatchObject({ payloadState: "deleted", body: null });
});

it("工具结果和推理进入时间线，原始参数和环境不会进入消息", () => {
  const tool = mapEvent({ eventId: "tool", sessionSeq: 1, type: "item.completed", nativeTurnId: "turn", payload: { item: { id: "tool", type: "mcpToolCall", tool: "Bash", arguments: { command: "npm test", raw: "secret" }, result: { text: "ok" } } } });
  expect(tool).toMatchObject({ command: "npm test", output: "ok", body: null, title: "命令执行 · Bash" });
  expect(JSON.stringify(tool)).not.toContain("secret");
  const thought = mapEvent({ eventId: "thought", sessionSeq: 2, type: "item.completed", nativeTurnId: "turn", payload: { item: { id: "thought", type: "reasoning", text: "public thought" } } });
  expect(thought.body).toBe("public thought");
  expect(thought.title).toBe("推理摘要");
  const error = mapEvent({ eventId: "error", sessionSeq: 3, type: "turn.error", nativeTurnId: "turn", payload: { message: "failed" } });
  expect(error.title).toBe("任务错误");
});
it('preserves native file changes for the workbench history fallback',()=>{
 const event=mapEvent({eventId:'file-edit',sessionSeq:1,type:'item.completed',nativeTurnId:'turn',payload:{item:{id:'edit',type:'fileChange',status:'completed',changes:[{path:'src/demo.ts',diff:'+ actual edit'}]}}});
 expect(event.fileChanges).toEqual([{path:'src/demo.ts',diff:'+ actual edit'}]);
});

const reasoning = (seq: number, summary: string[], type = 'item.started') => mapEvent({
  eventId: `summary-${seq}`, sessionSeq: seq, type, nativeThreadId: 'thread', nativeTurnId: 'turn', nativeItemId: 'summary', payloadState: 'present',
  payload: { item: { id: 'summary', type: 'reasoning', summary } },
});
it('hides empty public reasoning items but keeps messages and real summaries', () => {
  expect(timelineItems([reasoning(1, []), reasoning(2, ['  '], 'item.completed')])).toEqual([]);
  expect(timelineItems([reasoning(1, []), reasoning(2, ['Public explanation'])])).toHaveLength(1);
  expect(timelineItems([start])).toHaveLength(1);
});
it('summary snapshots update one card, survive empty completion and history reimport', () => {
  const events = [reasoning(1, []), reasoning(2, ['First']), reasoning(3, ['First part', 'Second']), reasoning(4, [], 'item.completed'), reasoning(5, [], 'item.completed')];
  const result = timelineItems(events);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ type: 'item.completed', body: 'First part\nSecond' });
  expect(result[0].id).toBe(timelineItems(events.slice(0, 2))[0].id);
  expect(timelineItems([reasoning(6, ['Authoritative'], 'item.completed'), ...events])[0].body).toBe('Authoritative');
});
it('deleted or suppressed public summaries cannot be resurrected by old snapshots', () => {
  const old = reasoning(1, ['Public explanation']);
  for (const payloadState of ['deleted', 'suppressed'] as const) {
    const removed = { ...reasoning(2, [], 'item.completed'), payloadState };
    expect(timelineItems([old, removed])).toEqual([]);
    expect(timelineItems([removed, old])).toEqual([]);
    expect(timelineItems([reasoning(1, ['Finished'], 'item.completed'), { ...removed, type: 'item.started' }])).toEqual([]);
  }
});

it.each(["codex", "claude", "grok", "cursor", "qwen", "kimi", "codebuddy", "gemini", "trae", "antigravity"])(
  "%s user questions retain the You label and body in the timeline",
  provider => {
    const event = mapEvent({
      eventId: "question", type: "item.completed", sessionSeq: 1,
      nativeThreadId: provider + "_thread", nativeTurnId: "turn", nativeItemId: "question:text",
      payloadState: "present",
      payload: {item: {id: "question:text", type: "userMessage", content: [{type: "text", text: "测试提问"}]}},
    });
    expect(timelineItems([event])).toHaveLength(1);
    expect(timelineItems([event])[0]).toMatchObject({actor: "user", title: "你", body: "测试提问"});
    expect(isBuzhoushanChatEvent(event)).toBe(true);
  },
);


it.each(["completed", "failed"])("Claude 工具输入与 %s 回执保留同一卡片，命令不作为标题重复", status => {
  const command = "python3 - <<'EOF'\nprint('hello')\nEOF";
  const base = { nativeThreadId: "claude_original", nativeTurnId: "turn", nativeItemId: "tool", type: "item.completed" };
  const running = mapEvent({ ...base, eventId: "start", sessionSeq: 1, payload: { item: { id: "tool", type: "mcpToolCall", tool: "Bash", arguments: { command }, status: "inProgress" } } });
  const done = mapEvent({ ...base, eventId: "done", sessionSeq: 2, payload: { item: { id: "tool", type: "mcpToolCall", tool: "tool result", result: "result text", status } } });
  const live = timelineItems([running])[0];
  expect(live).toMatchObject({ title: "命令执行 · Bash", command, body: null, status: "inProgress" });
  for (const input of [[running, done], [done, running], [running, done, running]]) {
    const items = timelineItems(input);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: live.id, title: "命令执行 · Bash", command, output: "result text", body: null, status });
  }
  expect(timelineItems([done])[0].command).toBeNull(); // A result-only history page cannot invent its input.
  const deleted = { ...done, payloadState: "deleted" as const, output: null };
  expect(timelineItems([running, deleted, running])[0]).toMatchObject({ payloadState: "deleted", command: null, output: null });
  const other = { ...done, nativeThreadId: "claude_other" };
  expect(timelineItems([running, other])).toHaveLength(2);
  expect(timelineItems([running, other])[1].command).toBeNull();
});

it('shows Antigravity native eligibility failures in the conversation',()=>{
 const message='Antigravity 暂不支持当前账号所在地区。';
 const event=mapEvent({eventId:'agy-rejected',sessionSeq:1,type:'turn.failed',nativeTurnId:'agy-turn',payload:{message,turn:{id:'agy-turn',status:'failed',error:{code:'ANTIGRAVITY_REGION',message}}}});
 expect(event.body).toBe(message);expect(event.status).toBe('failed');
});

 it('distinguishes approval expiry from a normal turn ending and preserves native failure states',()=>{
  const expired=mapEvent({type:'approval.resolved',payload:{resolution:'expired'}});
  expect(expired.title).toBe('审批已超时');expect(expired.body).toContain('待批准操作已取消');
  const raw={type:'turn.interrupted',payload:{stopReason:'end_turn',turn:{status:'interrupted',error:{code:'APPROVAL_EXPIRED'}}}};
  const result=mapEvent(raw);expect(result.title).toBe('本轮因审批超时结束');expect(result.body).toContain('本轮未确认完成');expect(result.status).toBe('interrupted');expect(isBuzhoushanChatEvent(result)).toBe(true);
  expect(mapEvent({type:'turn.completed',payload:{turn:{status:'completed'}}}).title).toBe('本轮结束');
  expect(mapEvent({type:'turn.completed',payload:{turn:{status:'failed'}}}).title).toBe('Turn 失败');
  expect(mapEvent({type:'turn.completed',payload:{turn:{status:'interrupted'}}}).title).toBe('Turn 已取消');
  expect(mapEvent({type:'approval.resolved',payload:{}}).title).toBe('审批请求已结束');
 });

it("counts unfinished native commands once per turn, including partial history and late receipts",()=>{
  const scoped={nativeThreadId:"acp_antigravity_a",nativeTurnId:"t1",executionSegmentId:"segment"};
  const command=(id:string,seq:number,status:string)=>mapEvent({...scoped,nativeItemId:id,sessionSeq:seq,type:"item.completed",payload:{item:{id,type:"commandExecution",status}}});
  const ended=(ids?:string[])=>mapEvent({...scoped,type:"turn.completed",sessionSeq:6,payload:{turn:{status:"completed"},pendingCommandIds:ids}});
  const items=["a","b","c"].map((id,i)=>command(id,i+1,"inProgress"));
  const title=(rows:TimelineEvent[])=>timelineItems(rows).find(e=>e.type==="turn.completed")!.title;
  expect(title([...items,items[0],ended()])).toBe("本轮已结束，3 项后台结果待确认");
  expect(title([ended(["a","b","c"]),command("b",8,"failed")])).toBe("本轮已结束，2 项后台结果待确认");
  expect(title([...items,ended(),...items.map((e,i)=>command(e.nativeItemId!,9+i,"completed"))])).toBe("本轮结束");
  expect(title([{...items[0],nativeTurnId:"other"},ended()])).toBe("本轮结束");
});

it.each([["completed","后台命令执行成功"],["failed","后台命令执行失败"],["interrupted","后台命令已中断"]])("places a %s background receipt after the reply in chat", (status, title) => {
  const scope = {nativeThreadId:"acp_antigravity_a", nativeTurnId:"turn", executionSegmentId:"segment"};
  const command = {id:"cmd", type:"commandExecution"};
  const running = mapEvent({...scope,type:"item.completed",sessionSeq:1,payload:{item:{...command,command:"check",status:"inProgress"}}});
  const ended = mapEvent({...scope,type:"turn.completed",sessionSeq:2,payload:{pendingCommandIds:["cmd"],turn:{status:"completed"}}});
  const receipt = mapEvent({...scope,type:"item.completed",sessionSeq:3,payload:{backgroundResultReceipt:true,item:{...command,status,aggregatedOutput:"report"}}});
  for (const rows of [[running,ended,receipt,receipt],[ended,receipt]]) {
    const items = timelineItems(rows);
    expect(items.map(item => item.title)).toEqual(["本轮结束", title]);
    expect(items[1]).toMatchObject({output:"report",occurredAt:receipt.occurredAt});
    expect(isBuzhoushanChatEvent(items[1])).toBe(true);
  }
  expect(timelineItems([running,ended,receipt])[1].command).toBe("check");
});

it("keeps a delegated image task visible in chat until its native result arrives",()=>{
  const shared={nativeThreadId:"acp_antigravity_a",nativeTurnId:"t",nativeItemId:"t:subagent:child",type:"item.completed"};
  const waiting=mapEvent({...shared,sessionSeq:1,payload:{backgroundResultPending:true,item:{type:"commandExecution",command:"等待生图子任务返回结果",status:"inProgress"}}});
  const done=mapEvent({...shared,sessionSeq:2,payload:{backgroundResultReceipt:true,item:{type:"commandExecution",status:"interrupted",aggregatedOutput:"cancelled"}}});
  const [pending]=timelineItems([waiting]);
  expect(pending.title).toBe("等待生图子任务返回结果");
  expect(isBuzhoushanChatEvent(pending)).toBe(true);
  expect(timelineItems([waiting,done])).toMatchObject([{title:"子任务已中断",output:"cancelled",command:null}]);
});

const nativeStatus = (seq: number, type: string, payload?: unknown) => mapEvent({
  eventId: `native-${seq}`, sessionSeq: seq, type, nativeThreadId: "thread", executionSegmentId: "seg",
  occurredAt: "2026-11-27T09:33:20Z", payload, payloadState: payload == null ? "suppressed" : "present",
});

it("folds the legacy ten-notification startup, including idle and active around nonvisual usage", () => {
  const events = [
    ...Array.from({ length: 10 }, (_, i) => nativeStatus(i, "codex.mcp_status")),
    nativeStatus(10, "thread.status_changed", {status: {type: "idle"}}),
    nativeStatus(11, "thread.usage"),
    nativeStatus(12, "thread.status_changed", {status: {type: "active", activeFlags: []}}),
    nativeStatus(13, "turn.started", {}),
  ];
  expect(timelineItems(events)).toMatchObject([
    {id: "native-0", title: "MCP 连接状态 / 会话状态", diagnosticGroup: {lines: ["空闲", "执行中"], unreported: 10, lastSeq: 12}},
    {type: "turn.started"},
  ]);
  const [before, hit, after] = timelineItems(events, "native-10");
  expect(before.diagnosticGroup?.unreported).toBe(10);
  expect(hit).toMatchObject({id: "native-10", title: "会话状态", body: "空闲"});
  expect(hit.diagnosticGroup).toBeUndefined();
  expect(after.diagnosticGroup?.lines).toEqual(["执行中"]);
});

it("keeps MCP and thread problems visible, including older reporting agents", () => {
  const mcp = (seq: number, payload: unknown) => nativeStatus(seq, "codex.mcp_status", payload);
  const thread = (seq: number, status: unknown) => nativeStatus(seq, "thread.status_changed", {status});
  const events = timelineItems([
    mcp(1, {serverName: "alpha", status: "starting"}), mcp(2, {message: "alpha · ready"}),
    mcp(3, {message: "beta · failed"}), mcp(4, {serverName: "gamma", status: "failed", failureReason: "reauthenticationRequired"}),
    mcp(5, {serverName: "delta", status: "cancelled"}), thread(6, {type: "active", activeFlags: ["waitingOnApproval"]}),
    thread(7, {type: "systemError"}), thread(8, {type: "active", activeFlags: ["waitingOnUserInput"]}),
  ]);
  expect(events.map(e => [e.title, e.diagnosticGroup?.lines ?? e.body])).toEqual([
    ["MCP 连接状态", ["alpha · 正在连接", "alpha · 已连接"]], ["MCP 连接失败", "beta · 原生未上报"],
    ["MCP 需要重新授权", "gamma"], ["MCP 连接已取消", "delta"], ["会话状态", "等待一次性审批"],
    ["会话状态", "会话出错"], ["会话状态", "等待回答"],
  ]);
});

it("keeps diagnostics scoped to their own thread, segment and turn; honours the payload state", () => {
  const event = nativeStatus(1, "codex.mcp_status", {serverName: "alpha", status: "starting"});
  const hidden = mapEvent({ type:"codex.mcp_status", payloadState:"deleted", payload:{serverName:"hidden", status:"failed"} });
  const input = [event, {...event, id:"2", nativeThreadId:"other"}, {...event, id:"3", executionSegmentId:"other"},
    {...event, id:"4", nativeTurnId:"turn"}, {...event, id:"5", nativeTurnId:"next"}, hidden];
  expect(timelineItems(input)).toHaveLength(6);
  expect(JSON.stringify(timelineItems([hidden]))).not.toContain("hidden");
});

it("counts repeated MCP failures on the newest occurrence and preserves a search hit", () => {
  const payload = {serverName: "docs", status: "failed", failureCategory: "timeout"};
  const failure = (seq: number) => nativeStatus(seq, "codex.mcp_status", payload);
  const earlier = failure(1);
  const later = failure(3);
  const other = {...failure(4), executionSegmentId: "other"};
  const events = [earlier, nativeStatus(2, "thread.status_changed", {status: {type: "idle"}}), later, other];
  const projected = timelineItems(events);
  expect(projected.map(event => event.id)).toEqual(["native-2", later.id, other.id]);
  expect(projected[1]).toMatchObject({
    title: "MCP 连接失败 · 当前记录共 2 次", body: "docs · MCP 启动超时", occurredAt: later.occurredAt,
  });
  expect(timelineItems(events, earlier.id)[0]?.id).toBe(earlier.id);
});

it("default conversation hides routine Codex updates and keeps failures, turn outcomes, and search targets", () => {
  const starting = mapEvent({ eventId: "starting", type: "codex.mcp_status", payload: { serverName: "data", status: "starting" } });
  const ready = mapEvent({ eventId: "ready", type: "codex.mcp_status", payload: { serverName: "data", status: "ready" } });
  const idle = mapEvent({ eventId: "idle", type: "thread.status_changed", payload: { status: { type: "idle" } } });
  const failed = mapEvent({ eventId: "failed", type: "codex.mcp_status", payload: { serverName: "data", status: "failed", failureCategory: "timeout" } });
  const waiting = mapEvent({ eventId: "waiting", type: "thread.status_changed", payload: { status: { type: "active", activeFlags: ["waitingOnUserInput"] } } });
  const completed = mapEvent({ eventId: "completed", type: "turn.completed" });
  const events = [starting, ready, idle, failed, waiting, completed];
  expect(conversationTimelineItems(events).map(event => event.id)).toEqual(["failed", "waiting", "completed"]);
  expect(conversationTimelineItems(events, "ready").map(event => event.id)).toEqual(["ready", "failed", "waiting", "completed"]);
  expect(starting.body).toContain("正在连接");
  expect(failed.body).toContain("MCP 启动超时");
});

it("falls back to turn last usage when cumulative totals switch baseline and would exceed 100% cache hit", () => {
  const legacyUsage = mapEvent({
    eventId: "u1", type: "thread.usage", sessionSeq: 1, nativeThreadId: "agy-1", nativeTurnId: "t1",
    payload: { usage: {
      total: { inputTokens: 150000, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 150000 },
      last: { inputTokens: 150000, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 150000 },
    } },
  });
  const legacyDone = mapEvent({ eventId: "d1", type: "turn.completed", sessionSeq: 2, nativeThreadId: "agy-1", nativeTurnId: "t1" });
  const upgradedUsage = mapEvent({
    eventId: "u2", type: "thread.usage", sessionSeq: 3, nativeThreadId: "agy-1", nativeTurnId: "t2",
    payload: { usage: {
      total: { inputTokens: 1090000, outputTokens: 7571, cachedInputTokens: 1080000, reasoningOutputTokens: 1000, totalTokens: 1097571 },
      last: { inputTokens: 120000, outputTokens: 1200, cachedInputTokens: 114000, reasoningOutputTokens: 300, totalTokens: 121200 },
    } },
  });
  const upgradedDone = mapEvent({ eventId: "d2", type: "turn.completed", sessionSeq: 4, nativeThreadId: "agy-1", nativeTurnId: "t2" });
  const nextUsage = mapEvent({
    eventId: "u3", type: "thread.usage", sessionSeq: 5, nativeThreadId: "agy-1", nativeTurnId: "t3",
    payload: { usage: {
      total: { inputTokens: 1215000, outputTokens: 8571, cachedInputTokens: 1200000, reasoningOutputTokens: 1200, totalTokens: 1223571 },
      last: { inputTokens: 125000, outputTokens: 1000, cachedInputTokens: 120000, reasoningOutputTokens: 200, totalTokens: 126000 },
    } },
  });
  const nextDone = mapEvent({ eventId: "d3", type: "turn.completed", sessionSeq: 6, nativeThreadId: "agy-1", nativeTurnId: "t3" });

  const items = timelineItems([legacyUsage, legacyDone, upgradedUsage, upgradedDone, nextUsage, nextDone]);
  expect(items.map(item => [item.id, item.turnTokens, item.turnCacheHitRate])).toEqual([
    ["d1", 150000, 0],
    ["d2", 121200, 95],
    ["d3", 126000, 96],
  ]);
});

it("reuses the persisted projection for live deltas but invalidates it on edits and prepends", () => {
  const project = createTimelineProjection(conversationTimelineItems);
  const history = [start, done];
  const delta = { id:"volatile-1", type:"agent_message.delta", sessionSeq:306, occurredAt:done.occurredAt, body:"first" };
  const first = project(history);
  expect(project([...history, delta])[0]).toBe(first[0]);
  const updated = project([...history, {...delta, body:"next"}]);
  expect(updated[0]).toBe(first[0]);
  expect(updated[1].body).toBe("next");
  const deleted = {...done, payloadState:"deleted" as const, body:null};
  expect(project([start, deleted, delta])[0].body).toBeNull();
  const earlier = {...delta, id:"older", type:"message", sessionSeq:303};
  const mixed = [earlier, start, done, delta];
  expect(project(mixed)).toEqual(conversationTimelineItems(mixed));
  expect(project([])).toEqual([]);
});
