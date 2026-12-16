import { useLayoutEffect, useRef } from "react";
import { ArrowRight, KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import { t } from "../i18n";
import type { ArchivePreview, ArchiveTarget } from "../lib/panel-archives";
import { CodeField } from "./ArchiveFields";

const labels = {
  archive: "归档",
  restore: "恢复",
  delete: "永久删除",
} as const;
export function ArchiveDialog({ target, native, preview, error, code, name, busy, needsBinding, setCode, setName, close, onBind, onSubmit }: {
  target?: ArchiveTarget;
  preview?: ArchivePreview;
  native: boolean;
  error: string;
  code: string;
  name: string;
  busy: boolean;
  needsBinding: boolean;
  setCode: (value: string) => void;
  setName: (value: string) => void;
  close: () => void;
  onBind: () => void;
  onSubmit: () => Promise<void>;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const bindingCancelRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled),a[href],summary",
        ) ?? [],
      );
    focusable()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable(),
        first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (needsBinding) bindingCancelRef.current?.focus();
  }, [needsBinding]);
  return (
        <div className="modal-backdrop">
          <section
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-confirm-title"
            aria-describedby={
              needsBinding ? "archive-binding-description" : undefined
            }
            className={`modal modal--compact archive-dialog${needsBinding ? " archive-binding-dialog" : ""}`}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
            }}
          >
            {needsBinding ? (
              <>
                <div className="archive-binding-icon" aria-hidden="true">
                  <ShieldCheck size={30} strokeWidth={1.6} />
                </div>
                <h2 id="archive-confirm-title">{t("先设置二次验证")}</h2>
                <p
                  id="archive-binding-description"
                  className="archive-binding-description"
                >
                  {t(
                    "为保护你的项目和会话，归档、恢复和永久删除前需要验证身份。",
                  )}
                </p>
                <ol className="archive-binding-steps">
                  <li>
                    <Smartphone size={20} aria-hidden="true" />
                    <div>
                      <strong>{t("绑定验证器")}</strong>
                      <p>
                        {t(
                          "使用 Microsoft Authenticator 等应用扫码，获取 6 位动态验证码。",
                        )}
                      </p>
                    </div>
                  </li>
                  <li>
                    <KeyRound size={20} aria-hidden="true" />
                    <div>
                      <strong>{t("验证后再操作")}</strong>
                      <p>{t("绑定完成后，再确认本次操作。")}</p>
                    </div>
                  </li>
                </ol>
                <p className="archive-binding-note">
                  {t("仅首次需要绑定，之后输入动态验证码即可。")}
                </p>
                <div className="archive-binding-actions">
                  <button
                    ref={bindingCancelRef}
                    type="button"
                    className="button button--quiet"
                    onClick={close}
                  >
                    {t("暂不设置")}
                  </button>
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={onBind}
                  >
                    {t("前往设置")}
                    <ArrowRight size={16} aria-hidden="true" />
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 id="archive-confirm-title">
                  {native ? t("动态验证码验证") : t(labels[target!.action])}
                </h2>
                <form
                  className="stack-form"
                  onSubmit={event => { event.preventDefault(); void onSubmit(); }}
                >
                  {preview && (
                    <>
                      <strong>{preview.name}</strong>
                      <p>
                        {preview.provider} ·{" "}
                        {t("涉及会话：{0}", preview.sessionCount)}
                      </p>
                      <p>
                        {target?.action === "delete"
                          ? t(
                              "永久删除面板数据及对应云端内容，无法恢复。主机代码和原生会话保留。",
                            )
                          : target?.action === "restore"
                            ? t("恢复后可在工作台查看，定时任务需手动启用。")
                            : t(
                                "归档后从工作台隐藏，可在设置的归档中心恢复。关联定时任务将暂停。",
                              )}
                      </p>
                      {target?.action === "delete" && (
                        <label>
                          {t("输入完整名称确认删除")}
                          <input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            required
                            autoComplete="off"
                          />
                        </label>
                      )}
                    </>
                  )}
                  {error && <p role="alert">{error}</p>}
                  {(preview || native) && (
                    <CodeField value={code} onChange={setCode} />
                  )}
                  <div className="archive-actions">
                    <button
                      type="button"
                      className="button button--quiet"
                      disabled={busy}
                      onClick={close}
                    >
                      {t("取消")}
                    </button>
                    <button
                      className={
                        target?.action === "delete"
                          ? "button button--danger"
                          : "button button--primary"
                      }
                      disabled={
                        busy ||
                        (!native && !preview) ||
                        code.length !== 6 ||
                        Boolean(
                          target?.action === "delete" && name !== preview?.name,
                        )
                      }
                    >
                      {busy ? t("正在处理…") : t("确认")}
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
  );
}
