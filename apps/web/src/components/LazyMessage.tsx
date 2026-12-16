import { lazy, Suspense, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
// React.lazy still suspends once even when a dynamic import was preloaded.
// Use the ready component on first paint to avoid replacing a screen of text.
let ready: typeof import("./MarkdownMessage").MarkdownMessage | undefined;
const loadMarkdown = () => import("./MarkdownMessage").then(module => {
  ready = module.MarkdownMessage;
  return module;
});
export function preloadMarkdownMessage() {
  void loadMarkdown().catch(() => {});
}
const LazyMarkdown = lazy(() => loadMarkdown().then(module => ({ default: module.MarkdownMessage })));
type Props = ComponentProps<typeof LazyMarkdown>;
function Markdown(props: Props) {
  const Component = ready ?? LazyMarkdown;
  return <Component {...props} />;
}

// Parse the first chunk immediately and coalesce growing text. A replacement
// (including the bounded stream rolling over) must never show the old prefix.
function StreamingMarkdown({ body, sessionId }: Props) {
  const [visible, setVisible] = useState(body);
  const latest = useRef(body);
  const growing = body.startsWith(visible);
  const pending = body !== visible;
  useLayoutEffect(() => { latest.current = body; }, [body]);
  useLayoutEffect(() => {
    if (!pending) return;
    if (!growing) { setVisible(latest.current); return; }
    const timer = window.setTimeout(() => setVisible(latest.current), 80);
    return () => window.clearTimeout(timer);
  }, [pending, growing, visible]);
  return <Markdown streaming body={growing ? visible : body} sessionId={sessionId}/>;
}

export function MarkdownMessage({ streaming, ...props }: Props & { streaming?: boolean }) {
  return <Suspense fallback={<div className="message-markdown"><div className="message-markdown__body message-markdown__fallback">{props.body}</div></div>}>{streaming ? <StreamingMarkdown key={props.sessionId} {...props}/> : <Markdown {...props}/>}</Suspense>;
}
