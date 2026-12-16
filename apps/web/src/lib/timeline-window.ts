import { useLayoutEffect, useRef, useState } from "react";

type Listener = (entry: IntersectionObserverEntry) => void;
type Pool = { observer: IntersectionObserver; listeners: Map<Element, Listener> };
const pools = new WeakMap<Element, Pool>();

// One observer per scrollport, independent of the number of loaded pages.
function observe(root: Element, row: Element, listener: Listener) {
  let pool = pools.get(root);
  if (!pool) {
    const listeners = new Map<Element, Listener>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry);
    }, { root, rootMargin: "900px 0px" });
    pool = { observer, listeners };
    pools.set(root, pool);
  }
  pool.listeners.set(row, listener);
  pool.observer.observe(row);
  return () => {
    pool.listeners.delete(row);
    pool.observer.unobserve(row);
    if (!pool.listeners.size) {
      pool.observer.disconnect();
      pools.delete(root);
    }
  };
}

// Keep the article itself as the follow-scroll anchor. Reserve its last measured
// height on exit, and leave interacted-with controls and media mounted.
export function useTimelineWindow(defer: boolean) {
  const ref = useRef<HTMLElement>(null);
  const interacted = useRef(false);
  const enabled = defer && typeof IntersectionObserver !== "undefined";
  const [height, setHeight] = useState<number | undefined>(() => enabled ? 120 : undefined);
  useLayoutEffect(() => {
    const row = ref.current;
    const root = row?.closest(".timeline-scroll");
    if (!enabled || !row || !root) { setHeight(undefined); return; }
    return observe(root, row, entry => {
      if (entry.isIntersecting) { setHeight(undefined); return; }
      if (interacted.current || !entry.boundingClientRect.height || row.hasAttribute("data-windowed")) return;
      if (row.matches(":focus-within") || row.querySelector('img, video, [aria-expanded="true"], [aria-disabled="true"], [role="status"], .command-execution__jump, .markdown-file__error')) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(row, true)) return;
      setHeight(entry.boundingClientRect.height);
    });
  }, [enabled]);
  return { ref, height: enabled ? height : undefined, retainControls(event: React.MouseEvent) {
    if ((event.target as Element).closest("button, a, summary, video")) interacted.current = true;
  } };
}
