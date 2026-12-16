import { useContext, useEffect, useState } from "react";
import { t } from "../i18n";
import { api } from "../lib/api";
import type { ArchiveKind, ArchivePage } from "../lib/panel-archives";
import { ArchiveContext as Context, CodeField, archiveErrorText as errorText } from "./ArchiveFields";

export function TotpSettings() {
  const context = useContext(Context),
    [bound, setBound] = useState<boolean>(),
    [enrollment, setEnrollment] =
      useState<Awaited<ReturnType<typeof api.totpBegin>>>(),
    [qr, setQr] = useState(""),
    [code, setCode] = useState(""),
    [recovery, setRecovery] = useState(""),
    [codes, setCodes] = useState<string[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void api
      .totpStatus()
      .then((s) => {
        if (active) setBound(s.bound);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    setQr("");
    let active = true;
    if (enrollment)
      void import("qrcode").then(({ default: qr }) => qr.toDataURL(enrollment.uri, { width: 240, margin: 2 }))
        .then((v) => {
          if (active) setQr(v);
        })
        .catch((e) => {
          if (active) setError(errorText(e));
        });
    return () => {
      active = false;
    };
  }, [enrollment]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setCode("");
      setRecovery("");
    }
  };
  return (
    <section className="settings-block" id="authenticator">
      <h2>{t("动态验证码验证器")}</h2>
      <p>
        {bound
          ? t("已绑定。归档、恢复和永久删除均需验证码。")
          : t("使用 Microsoft Authenticator 等验证器扫码绑定。")}
      </p>
      {error && <p role="alert">{error}</p>}
      {codes.length > 0 ? (
        <>
          <p>
            {t(
              "请保存以下一次性恢复码。关闭后无法再次查看；手机丢失时可用它重新绑定。",
            )}
          </p>
          <div className="recovery-codes">
            {codes.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
          <button
            className="button button--primary"
            onClick={() => {
              setCodes([]);
              context.bound();
            }}
          >
            {t("我已保存恢复码")}
          </button>
        </>
      ) : (
        <form
          className="stack-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (enrollment) {
                const result = await api.totpConfirm(enrollment.id, code);
                setEnrollment(undefined);
                setQr("");
                setBound(true);
                setCodes(result.recoveryCodes);
              } else
                setEnrollment(
                  await api.totpBegin({
                    code,
                    ...(recovery ? { recoveryCode: recovery } : {}),
                  }),
                );
            });
          }}
        >
          {enrollment ? (
            <>
              <img
                className="totp-qr"
                src={qr || undefined}
                alt={t("验证器绑定二维码")}
              />
              <details>
                <summary>{t("无法扫码？手动输入密钥")}</summary>
                <code className="totp-secret">{enrollment.secret}</code>
              </details>
              <p>{t("二维码 10 分钟内有效。输入新验证器的验证码完成绑定。")}</p>
              <CodeField value={code} onChange={setCode} />
            </>
          ) : bound ? (
            <>
              <CodeField value={code} onChange={setCode} required={!recovery} />
              <label>
                {t("手机丢失？使用恢复码")}
                <input
                  value={recovery}
                  onChange={(e) => setRecovery(e.target.value.trim())}
                  autoComplete="off"
                />
              </label>
            </>
          ) : null}
          <div className="archive-actions">
            <button
              className="button button--primary"
              disabled={busy || bound === undefined}
            >
              {busy
                ? t("正在处理…")
                : enrollment
                  ? t("确认绑定")
                  : bound
                    ? t("验证并换绑")
                    : t("生成绑定二维码")}
            </button>
            {enrollment && (
              <button
                type="button"
                className="button button--quiet"
                disabled={busy}
                onClick={() =>
                  void run(async () =>
                    setEnrollment(
                      await api.totpBegin({ pendingId: enrollment.id }),
                    ),
                  )
                }
              >
                {t("刷新二维码")}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
export function ArchiveCenter({
  refreshKey,
  machines = [],
}: {
  refreshKey: string;
  machines?: { id: string; name: string }[];
}) {
  const { open } = useContext(Context),
    [kind, setKind] = useState<ArchiveKind>("project"),
    [q, setQ] = useState(""),
    [machineId, setMachineId] = useState(""),
    [projectId, setProjectId] = useState(""),
    [offset, setOffset] = useState(0),
    [page, setPage] = useState<ArchivePage>(),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setPage(undefined);
    setError("");
    void api
      .archives({ kind, q, machineId, projectId, offset })
      .then((p) => {
        if (active) setPage(p);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [kind, q, machineId, projectId, offset, refreshKey]);
  return (
    <section className="settings-block archive-center">
      <h2>{t("归档中心")}</h2>
      <p>
        {t(
          "适用于所有 Agent。归档沿用原有云端历史保留期限，不会延长正文保存时间。",
        )}
      </p>
      <div className="archive-filters">
        <label>
          {t("类型")}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as ArchiveKind);
              setProjectId("");
              setOffset(0);
            }}
          >
            <option value="project">{t("项目")}</option>
            <option value="session">{t("会话")}</option>
          </select>
        </label>
        <label>
          {t("搜索名称")}
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOffset(0);
            }}
          />
        </label>
        <label>
          {t("主机")}
          <select
            value={machineId}
            onChange={(e) => {
              setMachineId(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{t("全部主机")}</option>
            {machines.map((machine) => (
              <option key={machine.id} value={machine.id}>
                {machine.name}
              </option>
            ))}
          </select>
        </label>
        {projectId && (
          <button
            className="button button--quiet"
            onClick={() => {
              setProjectId("");
              setOffset(0);
            }}
          >
            {t("全部项目")}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!page && !error && <p role="status">{t("正在读取…")}</p>}
      {page?.items.length === 0 && <p>{t("暂无归档")}</p>}
      {page?.items.map((item) => (
        <article className="archive-item" key={item.id}>
          <div>
            <strong>{item.name}</strong>
            <p>
              {item.host} · {item.provider}
            </p>
            <small>
              {item.deletedAt
                ? item.cleanupState === "complete"
                  ? t("已永久删除")
                  : t("清理待重试")
                : (item.archivedAt ?? t("随项目归档"))}
            </small>
          </div>
          {!item.deletedAt && (
            <div className="archive-actions">
              {kind === "session" ? (
                <a
                  className="button button--quiet"
                  href={`/sessions/${encodeURIComponent(item.id)}`}
                >
                  {t("归档详情")}
                </a>
              ) : (
                <button
                  className="button button--quiet"
                  onClick={() => {
                    setKind("session");
                    setProjectId(item.id);
                    setOffset(0);
                  }}
                >
                  {t("查看项目会话")}
                </button>
              )}
              <button
                className="button button--quiet"
                onClick={() => open({ kind, id: item.id, action: "restore" })}
              >
                {t("恢复")}
              </button>
              <button
                className="button button--quiet"
                onClick={() => open({ kind, id: item.id, action: "delete" })}
              >
                {t("永久删除")}
              </button>
            </div>
          )}
        </article>
      ))}
      <div className="archive-actions">
        <button
          className="button button--quiet"
          disabled={!offset}
          onClick={() => setOffset(Math.max(0, offset - 20))}
        >
          {t("上一页")}
        </button>
        <button
          className="button button--quiet"
          disabled={page?.nextOffset == null}
          onClick={() => setOffset(page!.nextOffset!)}
        >
          {t("下一页")}
        </button>
      </div>
    </section>
  );
}
