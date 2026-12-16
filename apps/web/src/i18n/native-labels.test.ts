// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { setLocale, systemText } from "./index";

const loadEnglish = vi.hoisted(() => vi.fn());
vi.mock("./en.json", () => {
  loadEnglish();
  return {default: {"执行命令": "Run command"}};
});

it("does not download English for native tool names and keeps explicit language switches working", async () => {
  expect(systemText("read_file_info")).toBe("read_file_info");
  expect(systemText("Tool call 123")).toBe("Tool call 123");
  await vi.dynamicImportSettled();
  expect(loadEnglish).not.toHaveBeenCalled();
  await setLocale("en");
  expect(loadEnglish).toHaveBeenCalledOnce();
  await setLocale("zh-CN");
  expect(systemText("Run command")).toBe("执行命令");
});
