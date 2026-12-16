import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Scroll ownership belongs to the reader until they return to the bottom. */
export function useFollowScroll(latestVersion: unknown, autoFollow = true, layoutVersion?: unknown) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const tracking = useRef(autoFollow);
  const initialized = useRef(false);
  const previousVersion = useRef(latestVersion);
  const previousTop = useRef(0);
  const anchor = useRef<{ node: HTMLElement; offset: number } | undefined>(undefined);
  const [following, setFollowing] = useState(autoFollow);
  const [hasNewContent, setHasNewContent] = useState(false);

  const rememberAnchor = useCallback(() => {
    const view = viewport.current;
    if (!view) return;
    previousTop.current = view.scrollTop;
    if (tracking.current) {
      anchor.current = undefined;
      return;
    }
    const top = view.getBoundingClientRect().top;
    const items = view.querySelectorAll<HTMLElement>("[data-scroll-anchor]");
    // The articles are laid out in order. Avoid measuring each offscreen row
    // between the head of a long conversation and the viewport.
    let start = 0, end = items.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (items[middle].getBoundingClientRect().bottom > top + 1) end = middle;
      else start = middle + 1;
    }
    const node = items[start];
    anchor.current = node ? { node, offset: node.getBoundingClientRect().top - top } : undefined;
  }, []);
  const maintainPosition = useCallback(() => {
    const view = viewport.current;
    if (!view || !view.clientHeight) return;
    if (tracking.current) {
      const bottom = Math.max(0, view.scrollHeight - view.clientHeight);
      if (Math.abs(bottom - view.scrollTop) > 0.5) view.scrollTop = bottom;
    } else if (anchor.current) {
      let node: HTMLElement | undefined = anchor.current.node;
      if (!view.contains(node)) {
        // A prepended page can extend the first disclosure and change its key.
        const seq = Number(node.dataset.diagnosticFirst);
        node = Number.isFinite(seq) ? Array.from(view.querySelectorAll<HTMLElement>("[data-diagnostic-first]"))
          .find(row => Number(row.dataset.diagnosticFirst) <= seq && seq <= Number(row.dataset.diagnosticLast)) : undefined;
      }
      if (node) {
        const delta = node.getBoundingClientRect().top - view.getBoundingClientRect().top - anchor.current.offset;
        if (Math.abs(delta) > 0.5) view.scrollTop += delta;
      }
    }
    rememberAnchor();
  }, [rememberAnchor]);
  const jumpToLatest = useCallback(() => {
    tracking.current = true; setFollowing(true); setHasNewContent(false);
    maintainPosition();
  }, [maintainPosition]);
  const pause = useCallback(() => {
    tracking.current = false; setFollowing(false); rememberAnchor();
  }, [rememberAnchor]);
  const reveal = useCallback((id: string) => {
    const view = viewport.current;
    const node = view && Array.from(view.querySelectorAll<HTMLElement>("[data-scroll-anchor]")).find(item => item.dataset.scrollAnchor === id);
    if (!view || !node) return false;
    tracking.current = false; setFollowing(false);
    view.scrollTop += node.getBoundingClientRect().top - view.getBoundingClientRect().top - 24;
    rememberAnchor();
    return true;
  }, [rememberAnchor]);
  const onScroll = useCallback(() => {
    const view = viewport.current;
    if (!view) return;
    const movedUp = view.scrollTop < previousTop.current - 1;
    const atBottom = view.scrollHeight - view.clientHeight - view.scrollTop <= 4;
    if (movedUp && !atBottom) { tracking.current = false; setFollowing(false); }
    else if (atBottom && autoFollow) { tracking.current = true; setFollowing(true); setHasNewContent(false); }
    rememberAnchor();
  }, [rememberAnchor, autoFollow]);

  // Runs after prepend/append commits, before paint. The old visible node is the
  // anchor, so simultaneous new output cannot distort a scrollHeight-based delta.
  useLayoutEffect(() => {
    if (initialized.current && latestVersion !== previousVersion.current && !tracking.current) setHasNewContent(true);
    previousVersion.current = latestVersion;
    maintainPosition();
    if (viewport.current?.clientHeight) initialized.current = true;
  }, [latestVersion, layoutVersion, maintainPosition]);
  useLayoutEffect(() => {
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(maintainPosition);
    if (viewport.current) observer?.observe(viewport.current);
    if (content.current) observer?.observe(content.current);
    window.addEventListener("resize", maintainPosition);
    return () => { observer?.disconnect(); window.removeEventListener("resize", maintainPosition); };
  }, [maintainPosition]);

  return { viewport, content, following, hasNewContent, onScroll, pause, jumpToLatest, reveal };
}
