import { api } from "./lib/api";
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownMessage } from "./components/MarkdownMessage";

afterEach(cleanup);

describe("assistant Markdown", () => {
  it("keeps malformed streamed video URLs from crashing the conversation", () => {
    render(<MarkdownMessage body={'[视频](https://%zz/movie.mp4)\n\n其他内容仍然可见。'} />);
    expect(screen.getByText("其他内容仍然可见。")).toBeTruthy();
    expect(screen.queryByRole("button", {name:/展开图片或视频/})).toBeNull();
  });
  it("renders headings, nested lists, GFM tables, tasks and links", () => {
    const { container } = render(<MarkdownMessage body={'## 检查结果\n\n**完成** `npm test`\n\n1. 主机\n   - 项目\n\n- [x] 已检查\n\n| 项目 | 状态 |\n| --- | --- |\n| UI | 完成 |\n\n> 引用说明\n\n[文档](https://example.com)'} />);
    expect(screen.getByRole("heading", {name:"检查结果", level:2})).toBeTruthy();
    expect(container.querySelector("ol ul li")?.textContent).toContain("项目");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("table").textContent).toContain("UI");
    expect(container.querySelector("blockquote")?.textContent).toContain("引用说明");
    expect(screen.getByRole("link",{name:"文档"}).getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("blocks HTML and unsafe URLs and renders remote images as links", () => {
    const {container}=render(<MarkdownMessage body={'<script>alert(1)</script>\n\n[坏链接](javascript:alert%281%29)\n\n![预览](https://example.com/pixel.png)'} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("link",{name:"预览"}).getAttribute("href")).toBe("https://example.com/pixel.png");
  });
  it("keeps the line-wrap choice while streaming code and copies the latest exact text", async () => {
    const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
    const view=render(<MarkdownMessage body={'```sh\nprintf "hello"'} />);
    const wrap = screen.getByRole("button", {name:"自动换行"});
    fireEvent.click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button",{name:/复制代码|Copy code/}));
    await waitFor(()=>expect(writeText).toHaveBeenCalledWith('printf "hello"\n'));
    view.rerender(<MarkdownMessage body={'```sh\nprintf "hello"\nprintf "world"\n```'} />);
    expect(screen.getByRole("button", {name:"自动换行"}).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button",{name:/复制代码|Copy code/}));
    await waitFor(()=>expect(writeText).toHaveBeenLastCalledWith('printf "hello"\nprintf "world"\n'));
  });
  it("copies the complete assistant reply including prose and code", async () => {
    const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
    const body='处理完成。\n\n```sh\nnpm test\n```';
    const view=render(<MarkdownMessage body={body} />);
    fireEvent.click(view.getByRole("button",{name:"复制回复"}));
    await waitFor(()=>expect(writeText).toHaveBeenCalledWith(body));
    expect(view.getByRole("button",{name:"回复已复制"})).toBeTruthy();
  });
  it("turns host file links into scoped preview and download actions", () => {
    render(<MarkdownMessage sessionId="session/one" body={'PRD 已完成：[PRD.md](/root/sampleapp/PRD.md)\n\n[Windows 文件](C:/work/spec.docx)\n\n[相对文件](docs/plan.pdf)'} />);
    const preview = screen.getAllByRole("link", { name: "预览" });
    const download = screen.getAllByRole("link", { name: "下载" });
    expect(preview).toHaveLength(3);
    expect(download).toHaveLength(3);
    expect(preview[0]?.getAttribute("href")).toBe("/api/sessions/session%2Fone/files?path=%2Froot%2Fsampleapp%2FPRD.md");
    expect(download[0]?.getAttribute("href")).toBe("/api/sessions/session%2Fone/files?path=%2Froot%2Fsampleapp%2FPRD.md&download=1");
    expect(preview[1]?.getAttribute("href")).toContain("path=C%3A%2Fwork%2Fspec.docx");
    expect(preview[2]?.getAttribute("href")).toContain("path=docs%2Fplan.pdf");
  });
  it("renders macOS and Windows Codex file citations without changing their exact paths or code examples", () => {
    const mac = '/Users/gardenmoon/Documents/示例/演示项目参数表.xlsx';
    const win = 'C:\\work\\参数表.xlsx';
    const marker = (path: string) => `:codex-file-citation{path="${path}" purpose="output"}`;
    const body = `Excel：${marker(mac)}。Windows：${marker(win)}\n\n\`${marker(mac)}\`\n\n\`\`\`text\n${marker(mac)}\n\`\`\``;
    const { container } = render(<MarkdownMessage sessionId="session-1" body={body} />);
    expect(screen.getAllByRole("link", { name: "预览" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "下载" })).toHaveLength(2);
    expect(screen.getAllByText("演示项目参数表.xlsx")).toHaveLength(1);
    expect(screen.getAllByText("参数表.xlsx")).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "下载" })[0]?.getAttribute("href")).toBe(`/api/sessions/session-1/files?path=${encodeURIComponent(mac)}&download=1`);
    expect(screen.getAllByRole("link", { name: "下载" })[1]?.getAttribute("href")).toBe(`/api/sessions/session-1/files?path=${encodeURIComponent(win)}&download=1`);
    expect(container.querySelector("pre")?.textContent).toContain(marker(mac));
    expect(container.querySelector("p code")?.textContent).toBe(marker(mac));
  });
});

it("renders Claude inline and plain file paths as scoped actions, preserving reply copying",async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
 const path="/root/sample-blog/CONTENT_AUTOPILOT_PRD.md";
 const body=`同一份文件也在 \`${path}\`。\n\n下载：/root/sample-blog/说明.pdf。\n\nWindows：\`C:\\work\\PRD v5.md\`，源码：\`./src/main.ts:12\``;
 render(<MarkdownMessage sessionId="claude-session" body={body}/>);
 const links=screen.getAllByRole("link",{name:"下载"});expect(links).toHaveLength(4);
 expect(links[0]?.getAttribute("href")).toBe(`/api/sessions/claude-session/files?path=${encodeURIComponent(path)}&download=1`);
 expect(links[2]?.getAttribute("href")).toContain(encodeURIComponent("C:\\work\\PRD v5.md"));
 expect(links[3]?.getAttribute("href")).toContain("path=.%2Fsrc%2Fmain.ts&");
 fireEvent.click(screen.getByRole("button",{name:"复制回复"}));await waitFor(()=>expect(writeText).toHaveBeenCalledWith(body));
});
it("does not turn commands, directories, remote URLs or fenced code into host file actions",()=>{
 const body='`/root/sample-blog/` `/model` `cat /root/sample-blog/PRD.md`\n\nhttps://example.com/docs/PRD.md\n\n```sh\ncat /root/sample-blog/PRD.md\n```';
 render(<MarkdownMessage sessionId="claude-session" body={body}/>);
 expect(screen.queryByRole("link",{name:"下载"})).toBeNull();
 expect(screen.getByRole("link",{name:"https://example.com/docs/PRD.md"}).getAttribute("href")).toBe("https://example.com/docs/PRD.md");
});
it("keeps file paths inert without a session binding",()=>{
 render(<MarkdownMessage body='文件：`/root/sample-blog/PRD.md`。'/>);
 expect(screen.queryByRole("link",{name:"下载"})).toBeNull();
});

it('shows a scoped delivery recovery action only for outside-project errors', async () => {
  const fetchMock=vi.fn().mockResolvedValue({ok:false,json:async()=>({error:{code:'FILE_OUTSIDE_PROJECT'}})});
  vi.stubGlobal('fetch',fetchMock);
  try {
    render(<MarkdownMessage sessionId="session" body="[report.pdf](/outside/report.pdf)" />);
    fireEvent.click(screen.getByRole('link',{name:'下载'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('FILE_OUTSIDE_PROJECT'));
    expect(screen.getByRole('button',{name:'复制到项目交付'})).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('method','POST');
  } finally {vi.unstubAllGlobals();}
});
it('does not offer exporting missing files',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,json:async()=>({error:{code:'FILE_NOT_FOUND'}})}));
 try {render(<MarkdownMessage sessionId="session" body="[report.pdf](/outside/report.pdf)" />);
 fireEvent.click(screen.getByRole('link',{name:'下载'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('FILE_NOT_FOUND'));
 expect(screen.queryByRole('button',{name:'复制到项目交付'})).toBeNull();
 }finally{vi.unstubAllGlobals();}
});

it('only enables the delivery copy after its exact command succeeds', async () => {
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,json:async()=>({error:{code:'FILE_OUTSIDE_PROJECT'}})}));
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
 const prepare=vi.spyOn(api,'prepareFileDelivery').mockResolvedValue({path:'/project/delivery/report.pdf',command:{id:'copy-1',type:'codex.manage',state:'accepted',createdAt:''}});
 const receipts=vi.spyOn(api,'commandReceipts').mockResolvedValue([{id:'other-copy',type:'codex.manage',state:'applied',outcome:'succeeded',createdAt:'',codexResult:{operation:'terminal.run',status:'completed',rows:[]}}]);
 try {
  render(<MarkdownMessage sessionId="session" body="[report.pdf](/outside/report.pdf)" />);
  fireEvent.click(screen.getByRole('link',{name:'下载'}));
  await screen.findByRole('button',{name:'复制到项目交付'});
  vi.useFakeTimers();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'复制到项目交付'}));});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(screen.queryByText('交付副本已准备好，请点击预览或下载。')).toBeNull();
  receipts.mockResolvedValue([{id:'copy-1',type:'codex.manage',state:'applied',outcome:'succeeded',createdAt:'',codexResult:{operation:'terminal.run',status:'completed',rows:[]}}]);
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(screen.getByRole('link',{name:'下载'}).getAttribute('href')).toContain(encodeURIComponent('/project/delivery/report.pdf'));
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(receipts).toHaveBeenCalledWith('session', ['copy-1']);
 }finally{vi.useRealTimers();confirm.mockRestore();prepare.mockRestore();receipts.mockRestore();vi.unstubAllGlobals();}
});

it("streams independent paragraphs with a single copy action and preserves cross-paragraph references", () => {
  const lead = "完成一段 **说明**。".repeat(32);
  const message = (body: string, streaming: boolean) => <MarkdownMessage body={body} streaming={streaming} />;
  const view = render(message(lead + "\n\n第一", true));
  const first = view.container.querySelector("p");
  view.rerender(message(lead + "\n\n第一行\n\n- 下一项", true));
  expect(view.container.querySelector("p")).toBe(first);
  expect(view.container.querySelectorAll(".message-markdown__actions")).toHaveLength(1);
  const body = lead + " [指南][link]\n\n[link]: https://example.com";
  view.rerender(message(body, true));
  expect(screen.getByRole("link", {name: "指南"}).getAttribute("href")).toBe("https://example.com");
  const html = view.container.querySelector(".message-markdown__body")?.innerHTML;
  view.rerender(message(body, false));
  expect(view.container.querySelector(".message-markdown__body")?.innerHTML).toEqual(html);
});
