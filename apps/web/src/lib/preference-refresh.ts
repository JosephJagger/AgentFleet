/** A sequence may change while a tab is hidden. Recheck it once on resume. */
export function watchPreferenceRefresh(check: () => void, deferFirstRead = false) {
  let timer: number | undefined;
  const sync = () => {
    window.clearInterval(timer);
    // A VPN or iOS can report offline even while the control plane is reachable.
    // These settings are required before the composer can send.
    if (document.hidden) return;
    check();
    timer = window.setInterval(check, 5_000);
  };
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("online", sync);
  const start = deferFirstRead ? window.setTimeout(sync, 0) : undefined;
  if (!deferFirstRead) sync();
  return () => {
    window.clearTimeout(start);
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", sync);
    window.removeEventListener("online", sync);
  };
}
