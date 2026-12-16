import { api } from "./api";
import type { SessionProgress } from "./types";

type Listener = (progress?: SessionProgress) => void;
type Poll = { subscribe: (listener: Listener) => () => void };

// Summary and activity have different item filters and limits on the server.
// Share only equivalent subscriptions and retain no data after the last reader.
export function createProgressPolls() {
  const polls = new Map<string, Poll>();
  return (id: string, activity: boolean, live: boolean, background: boolean, seeded: boolean, listener: Listener) => {
    const key = JSON.stringify([id, activity, live, background]);
    const existing = polls.get(key);
    if (existing) return existing.subscribe(listener);
    const readers = new Set<Listener>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let latest: SessionProgress | undefined;
    let failed = false;
    const visible = () => background || document.visibilityState !== "hidden";
    function stop() {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
    }
    async function read() {
      clearTimeout(timer);
      if (!visible() || !readers.size) return;
      const request = controller ??= new AbortController();
      try {
        const value = await api.sessionProgress(id, request.signal, activity);
        if (request.signal.aborted || value.sessionId !== id) return;
        latest = value;
        failed = false;
        readers.forEach(notify => notify(value));
      } catch {
        if (request.signal.aborted) return;
        failed = true;
        readers.forEach(notify => notify());
      } finally {
        if (live && !request.signal.aborted && readers.size && visible()) timer = setTimeout(read, 2000);
      }
    }
    function visibilityChanged() {
      if (!visible()) stop();
      else if (!controller && (live || !latest)) void read();
    }
    function subscribe(notify: Listener) {
      readers.add(notify);
      if (latest) notify(latest);
      if (failed) notify();
      return () => {
        readers.delete(notify);
        if (readers.size) return;
        polls.delete(key);
        document.removeEventListener("visibilitychange", visibilityChanged);
        stop();
      };
    }
    polls.set(key, { subscribe });
    const unsubscribe = subscribe(listener);
    if (!background) document.addEventListener("visibilitychange", visibilityChanged);
    if (live && seeded && visible()) timer = setTimeout(read, 2000);
    else void read();
    return unsubscribe;
  };
}
