import { AgentError } from "./errors.js";

export function sessionTitleKey(value: string) { return value.trim().normalize("NFKC").toLowerCase(); }

export function assertUniqueTitle(rows: Iterable<{ nativeThreadId: string; title?: string }>, id: string, title: string) {
  const wanted = sessionTitleKey(title);
  for (const row of rows) {
    if (row.nativeThreadId !== id && row.title && sessionTitleKey(row.title) === wanted) {
      throw new AgentError("THREAD_NAME_DUPLICATE", "此主机的同一智能体已有同名会话");
    }
  }
}
