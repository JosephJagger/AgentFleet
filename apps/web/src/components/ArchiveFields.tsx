import { createContext } from "react";
import { t } from "../i18n";
import type { ArchiveTarget } from "../lib/panel-archives";

export const ArchiveContext = createContext<{
  open: (target: ArchiveTarget) => void;
  bound: () => void;
}>({ open: () => {}, bound: () => {} });
export const archiveErrorText = (error: unknown) =>
  error instanceof Error ? error.message : t("操作未完成，请稍后重试");
export function CodeField({
  value,
  onChange,
  required = true,
}: {
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <label>
      {t("6 位动态验证码")}
      <input
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
        required={required}
      />
    </label>
  );
}
