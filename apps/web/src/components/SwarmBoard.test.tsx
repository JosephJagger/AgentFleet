// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { ApiError } from "../lib/types";
import { SwarmBoard } from "./SwarmBoard";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("shows the bound board, clears inaccessible posts, and returns to the session", async () => {
  const read = vi.spyOn(api, "swarmBoard")
    .mockResolvedValueOnce({ provider: "antigravity", board: null })
    .mockResolvedValueOnce({ provider: "antigravity", board: { title: "Review", partial: false,
      members: [{ name: "tester", model: "Neon", role: "worker", stopped: true }],
      posts: [{ seq: 1, author: "tester", text: "All tests passed", time: "09:42" }] } })
    .mockRejectedValueOnce(new ApiError("Host syncing", 409, "SUBAGENTS_HOST_OFFLINE"))
    .mockRejectedValueOnce(new ApiError("Content disabled", 403, "SUBAGENTS_CONTENT_DISABLED"));
  const onReturn = vi.fn();
  render(<SwarmBoard sessionId="bound" onReturn={onReturn}/>);
  await screen.findByText(/尚无 Swarm/);
  fireEvent.click(screen.getByRole("button", {name:"刷新"}));
  await screen.findByText("All tests passed");
  expect(screen.getByText("Neon")).toBeTruthy();
  expect(read).toHaveBeenLastCalledWith("bound", expect.any(AbortSignal));
  fireEvent.click(screen.getByRole("button", {name:"刷新"}));
  await screen.findByText(/稍后自动刷新/);
  expect(screen.getByText("All tests passed")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"刷新"}));
  await screen.findByRole("alert");
  expect(screen.queryByText("All tests passed")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"返回会话"}));
  expect(onReturn).toHaveBeenCalledOnce();
});

it("automatically recovers a first read rejected during synchronization", async () => {
  vi.useFakeTimers();
  const read = vi.spyOn(api, "swarmBoard")
    .mockRejectedValueOnce(new ApiError("Host syncing", 409, "SUBAGENTS_HOST_OFFLINE"))
    .mockResolvedValueOnce({ provider:"antigravity", board:{title:"Live board",members:[],posts:[],partial:false} });
  await act(async () => { render(<SwarmBoard sessionId="bound" onReturn={()=>{}}/>); });
  expect(screen.getByRole("status").textContent).toContain("稍后自动刷新");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Live board")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

it("expands and collapses long messages independently of the roster", async () => {
  const text = "Audit the render path. ".repeat(35) + "Final question";
  vi.spyOn(api, "swarmBoard").mockResolvedValue({provider:"antigravity", board:{
    title:"Audit", members:[], posts:[{seq:1,author:"worker",time:"09:43",text}], partial:false}});
  render(<SwarmBoard sessionId="bound" onReturn={()=>{}}/>);
  const toggle = await screen.findByRole("button",{name:"展开"});
  expect(screen.queryByText(text)).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText(text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"收起"}));
  expect(screen.queryByText(text)).toBeNull();
});
