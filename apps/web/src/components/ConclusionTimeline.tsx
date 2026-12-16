import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, RotateCw } from "lucide-react";
import { t, useLocale } from "../i18n";
import { api, type ConclusionPage } from "../lib/api";
import { ApiError } from "../lib/types";
import { displayName } from "../lib/display-name";
import { agentName } from "../lib/agent-provider";
import { MarkdownMessage } from "./MarkdownMessage";
import "./conclusion-timeline.css";

export function ConclusionTimeline({
  sessionId,
  onReturn,
}: {
  sessionId: string;
  onReturn: () => void;
}) {
  const locale = useLocale();
  const [page, setPage] = useState<ConclusionPage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const load = useCallback(
    async (before?: string) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setLoading(true);
      setError("");
      try {
        const result = await api.conclusions(
          sessionId,
          before,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setPage((previous) =>
          before && previous
            ? { ...result, items: [...previous.items, ...result.items] }
            : result,
        );
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (
          cause instanceof ApiError &&
          [401, 403, 404, 409, 410].includes(cause.status)
        )
          setPage(undefined);
        setError(cause instanceof Error ? cause.message : t("加载失败"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [sessionId],
  );
  useEffect(() => {
    void load();
    return () => active.current?.abort();
  }, [load]);
  const day = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <main className="conclusion-page">
      <div className="conclusion-navigation">
        <button
          type="button"
          className="button button--quiet"
          onClick={onReturn}
        >
          <ArrowLeft size={16} />
          {t("返回会话")}
        </button>
        <button
          type="button"
          className="button button--quiet"
          onClick={() => void load()}
          disabled={loading}
        >
          <RotateCw size={15} />
          {t("刷新")}
        </button>
      </div>
      <header>
        <h1>{t("结论时间轴")}</h1>
        {page && (
          <p>
            {displayName(page.title)} · {agentName(page.provider)}
          </p>
        )}
      </header>
      {page?.backfilling && <p role="status">{t("正在整理已有记录")}</p>}
      {error && <p role="alert">{error}</p>}
      {!error && !loading && !page?.backfilling && !page?.items.length && (
        <p>{t("还没有已同步的结论")}</p>
      )}
      <ol className="conclusion-entries">
        {page?.items.map((entry, i) => {
          const date = new Date(entry.at);
          const label = day.format(date);
          return (
            <li key={entry.id}>
              {(i === 0 ||
                day.format(new Date(page.items[i - 1]!.at)) !== label) && (
                <h2>{label}</h2>
              )}
              <article>
                <time dateTime={entry.at}>{clock.format(date)}</time>
                <MarkdownMessage body={entry.body} sessionId={sessionId} />
              </article>
            </li>
          );
        })}
      </ol>
      {loading && <p role="status">{t("正在加载…")}</p>}
      {page?.next && (
        <button
          className="button button--quiet"
          disabled={loading}
          onClick={() => void load(page.next!)}
        >
          {t("更早的结论")}
        </button>
      )}
    </main>
  );
}
