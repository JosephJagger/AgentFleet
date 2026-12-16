import { t, useLocale } from "../i18n";
import { ChevronDown, ChevronUp, TerminalSquare, WrapText } from "lucide-react";
import { lazy, memo, useMemo, Suspense, useId, useState, type ComponentProps } from "react";
import { useFollowScroll } from "../lib/follow-scroll";

import stripAnsi from "strip-ansi";

const Code = lazy(() => import("./ExecutionCode").then(module => ({ default: module.ExecutionCode })));
function ExecutionCode(props: ComponentProps<typeof Code>) {
  return <Suspense fallback={<pre className={props.command ? "command-block" : "output-block"}><code>{stripAnsi(props.text)}</code></pre>}><Code {...props}/></Suspense>;
}

/** Viewing output never executes or replays a command. Keep the log mounted while resizing. */
export function CommandExecution({ command, output }: { command?: string | null; output?: string | null }) {
  if (!command && !output) return null;
  return <ExecutionCard command={command} output={output} />;
}

const ExecutionCard = memo(function ExecutionCard({ command, output }: { command?: string | null; output?: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const [wrap, setWrap] = useState(true);
  const outputId = useId();
  useLocale();
  const version = useMemo(() => ({ command, output }), [command, output]);
  const scroll = useFollowScroll(version, true, `${expanded}:${wrap}`);
  const toggleLabel = expanded ? t("恢复预览") : t("展开全部");
  const title = command ? t("命令执行") : t("执行输出");
  return <section className={`command-execution${expanded ? " command-execution--expanded" : ""}${wrap ? " command-execution--wrap" : ""}`} aria-label={t("命令执行记录")}>
    <header className="command-execution__header" onClick={event => { if (!(event.target as HTMLElement).closest("button")) setExpanded(value => !value); }}>
      <button type="button" className="command-execution__toggle" aria-label={title} title={title} aria-expanded={expanded} aria-controls={outputId} onClick={() => setExpanded(value => !value)}>
        <TerminalSquare size={15} aria-hidden="true" /><span>{title}</span>
      </button>
      <div className="command-execution__actions">
        {!scroll.following && <button type="button" className="command-execution__jump" onClick={scroll.jumpToLatest}>{scroll.hasNewContent ? t("新输出 ↓") : t("最新输出 ↓")}</button>}
        <button type="button" aria-label={t("自动换行")} title={t("自动换行")} aria-pressed={wrap} onClick={() => setWrap(value => !value)}>
          <WrapText size={16} aria-hidden="true" /><span>{t("自动换行")}</span>
        </button>
        <button type="button" aria-label={toggleLabel} title={toggleLabel} aria-expanded={expanded} aria-controls={outputId} onClick={() => setExpanded(value => !value)}>
          {expanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}<span>{toggleLabel}</span>
        </button>
      </div>
    </header>
    <div id={outputId} className="command-execution__log" ref={scroll.viewport} onScroll={scroll.onScroll} onWheel={event => { if (event.deltaY < 0) scroll.pause(); }} role="region" aria-label={t("命令与输出内容")} tabIndex={0}>
      <div ref={scroll.content}>
      {command && <ExecutionCode text={command} command />}
      {output && <ExecutionCode text={output} />}
      </div>
    </div>
  </section>;
});
