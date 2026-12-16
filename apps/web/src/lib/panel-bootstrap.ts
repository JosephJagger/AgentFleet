import { ApiError } from "./types";

type JsonObject = Record<string, unknown>;
export const CSRF_STORAGE_KEY = "agentfleet.csrf";
export function allowAssetPreload() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !document.hidden && !connection?.saveData && !window.matchMedia?.("(prefers-reduced-data: reduce)").matches;
}
export function hasStoredCsrf(): boolean {
  try { return Boolean(localStorage.getItem(CSRF_STORAGE_KEY)); } catch { return false; }
}
export function forgetStoredCsrf() {
  try { localStorage.removeItem(CSRF_STORAGE_KEY); } catch { /* Browser storage may be blocked. */ }
}
export type PanelBootstrap = { authenticated: false; appleWeb?: boolean }
  | { authenticated: true; body: JsonObject; csrfToken: string | null; receivedAt: number };

export function initialHistoryLimit(): number {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? 40 : 100;
}

// Lightweight cold entry. Only authenticated users need the workspace mappers.
export async function requestPanelBootstrap(signal = AbortSignal.timeout(30_000), initialSessionId?: string, sections?: string): Promise<PanelBootstrap> {
  const query = new URLSearchParams({ view: "panel", bootstrap: "1" });
  if (initialSessionId && initialSessionId.length <= 200 && !initialSessionId.includes("\0") && document.visibilityState !== "hidden") {
    query.set("openSession", initialSessionId);
    query.set("historyLimit", String(initialHistoryLimit()));
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (sections && !initialSessionId) headers["X-Panel-Sections"] = sections;
  const response = await fetch("/api/dashboard?" + query, { credentials: "same-origin", cache: "no-store", signal, headers });
  let body: JsonObject;
  try {
    body = await response.json();
    if (!body || Array.isArray(body) || typeof body !== "object") throw Error();
  } catch {
    throw new ApiError("控制面返回了不完整的响应，请重试", response.ok ? 502 : response.status, "INVALID_RESPONSE");
  }
  if (response.status === 401) {
    return { authenticated: false, appleWeb: typeof body.appleWeb === "boolean" ? body.appleWeb : undefined };
  }
  if (!response.ok) {
    const error = body.error as { message?: string; code?: string } | undefined;
    throw new ApiError(error?.message || "请求未完成", response.status, error?.code);
  }
  return { authenticated: true, body, csrfToken: response.headers.get("x-csrf-token"), receivedAt: performance.now() };
}
