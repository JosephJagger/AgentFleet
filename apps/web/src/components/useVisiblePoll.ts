import { useEffect, useRef } from "react";

// Pass a stable refresh callback scoped to the resource being displayed. Keep its
// next due time across short tab switches, but never queue overlapping reads.
export function useVisiblePoll(enabled: boolean, interval: number, refresh: (signal: AbortSignal) => Promise<void>) {
  const last = useRef<{ refresh: typeof refresh; at: number } | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let busy = false;
    const schedule = () => {
      window.clearTimeout(timer);
      if (busy || document.hidden || controller.signal.aborted) return;
      const wait = last.current?.refresh === refresh ? last.current.at + interval - Date.now() : 0;
      if (wait > 0) timer = window.setTimeout(schedule, wait);
      else void run();
    };
    async function run() {
      busy = true;
      try {
        await refresh(controller.signal);
      } finally {
        busy = false;
        if (!controller.signal.aborted) {
          last.current = { refresh, at: Date.now() };
          schedule();
        }
      }
    }
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [enabled, interval, refresh]);
}
