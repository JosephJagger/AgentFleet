import { useSyncExternalStore } from "react";

// HostedWorkspaceController handles trusted clicks in an isolated WKWebView world.
// It intercepts ".panel-voice-control > button" and ".panel-voice-control__floating"
// before React. Reserve those selectors for explicit native controls only.
export function isIOSWorkbench() {
  return typeof navigator !== "undefined" && /\bAgentFleets-iOS\b/.test(navigator.userAgent);
}

const calling = "data-agentfleets-ios-calling";

function subscribe(notify: () => void) {
  if (!isIOSWorkbench()) return () => {};
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributeFilter: [calling] });
  return () => observer.disconnect();
}

export function useIOSCallActive() {
  return useSyncExternalStore(subscribe,
    () => isIOSWorkbench() && document.documentElement.hasAttribute(calling), () => false);
}
