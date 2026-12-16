import { useEffect, useState } from "react";
import { t, systemText } from "../i18n";
import { api } from "../lib/api";
import type { Machine } from "../lib/types";

export const usesAccountVoice = (machine: Machine): boolean => machine.codexVersion === "0.177.1" || machine.codexVersion === "0.177.4";

export function AccountVoiceTone({ machine }: { machine: Machine }) {
  const online = machine.reachability === "live";
  const [read, setRead] = useState(0);
  const [result, setResult] = useState<{ voice: string } | { error: string }>();
  useEffect(() => {
    setResult(undefined);
    if (!online) return;
    const controller = new AbortController();
    void api.accountVoice(machine.id, controller.signal).then(value => {
      if (!controller.signal.aborted) setResult(value);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ error: error.message });
    });
    return () => controller.abort();
  }, [machine.id, online, read]);

  return <div className="codex-settings-save">
    {!online ? <p role="status">{t("主机离线或正在同步")}</p> : !result ? <p role="status">{t("读取账号音色中")}</p> :
      "error" in result ? <p role="alert">{systemText(result.error)}</p> :
      <p role="status">{t("ChatGPT 账号音色")} · <strong>{result.voice.charAt(0).toUpperCase() + result.voice.slice(1)}</strong></p>}
    <button type="button" className="button button--quiet" disabled={!online || !result}
      onClick={() => setRead(value => value + 1)}>{t("重新读取音色")}</button>
  </div>;
}
