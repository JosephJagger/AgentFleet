import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { preloadMarkdownMessage } from "./components/LazyMessage";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { prepareWorkspaceStyles } from "./workspace-styles";
import { prepareLocale, t } from "./i18n";
import { allowAssetPreload, forgetStoredCsrf, hasStoredCsrf, requestPanelBootstrap } from "./lib/panel-bootstrap";
import { routeFromPath } from "./lib/navigation";
import type { Dashboard } from "./lib/types";

const root = createRoot(document.getElementById("root")!);
function render(content: ReactNode) {
  root.render(<StrictMode>{content}<UpdatePrompt /></StrictMode>);
}
function preloadWorkspace() {
  const ready = Promise.all([
    import("./App"),
    prepareLocale(false),
    // Start stylesheet requests alongside App without a JS round trip.
    prepareWorkspaceStyles(),
  ]);
  void ready.catch(() => {});
  return ready;
}
function preloadLogin() {
  const ready = Promise.all([prepareLocale(true), import("virtual:login-base.css"), import("./components/LoginPage")]);
  void ready.catch(() => {});
  return ready;
}
async function workspace(
  dashboard: Promise<Dashboard>,
  startedAt: number,
  preloaded: ReturnType<typeof preloadWorkspace> = preloadWorkspace(),
) {
  const [data, [{ default: App }]] = await Promise.all([dashboard, preloaded]);
  render(<App initialDashboard={data} initialReadAt={startedAt} />);
}

let retry: number | undefined;
let running = false;
function connectionFailed() {
  render(<main className="startup-shell" role="status">
    <div className="startup-brand"><span className="startup-mark" aria-hidden="true" /><strong>AgentFleets</strong></div>
    <p>{t("正在重新连接")}</p>
    <button type="button" onClick={start}>{t("重试")}</button>
  </main>);
  if (retry === undefined) {
    window.addEventListener("online", start);
    window.addEventListener("focus", start);
    retry = window.setInterval(() => { if (!document.hidden) void start(); }, 5000);
  }
}
async function start() {
  if (running) return;
  running = true;
  const startedAt = Date.now();
  try {
    const route = routeFromPath(location.pathname, location.search);
    const openSessionId = route.view === "fleet" ? route.sessionId : undefined;
    const likelySignedIn = hasStoredCsrf();
    const speculate = allowAssetPreload();
    const bootstrap = requestPanelBootstrap(undefined, openSessionId);
    const workspaceAssets = speculate && likelySignedIn ? preloadWorkspace() : undefined;
    const apiModule = speculate && likelySignedIn ? import("./lib/api") : undefined;
    void apiModule?.catch(() => {});
    const loginAssets = speculate && !likelySignedIn ? preloadLogin() : undefined;
    const result = await bootstrap;
    if (result.authenticated) {
      // Use the history already included with a deep link. Empty or inaccessible
      // sessions have no messages to format and may never need Markdown.
      const open = result.body.openSession as { history?: { items?: unknown[] } } | undefined;
      if (speculate && open?.history?.items?.length) preloadMarkdownMessage();
      const decode = (apiModule ?? import("./lib/api")).then(module => module.decodePanelBootstrap(result));
      await workspace(decode, startedAt, workspaceAssets);
    } else {
      forgetStoredCsrf();
      const [, , { LoginPage }] = await (loginAssets ?? preloadLogin());
      render(<LoginPage appleWeb={result.appleWeb} onLogin={dashboard => {
        void workspace(Promise.resolve(dashboard), Date.now()).catch(connectionFailed);
      }} />);
    }
    window.clearInterval(retry);
    retry = undefined;
    window.removeEventListener("online", start);
    window.removeEventListener("focus", start);
  } catch { connectionFailed(); }
  finally { running = false; }
}
void start();
