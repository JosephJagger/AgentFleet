import { t } from "../i18n";
import { isAcpProvider, type ProviderId } from "./provider-catalog";
import type { Machine } from "./types";

export function projectSessionBlockReason(machine: Machine | undefined, provider: ProviderId): string | undefined {
  if (!machine || !isAcpProvider(provider)) return undefined;
  const runtime = machine.agentRuntimes?.[provider];
  if (runtime?.state === "ready" && runtime.capabilities.create) return undefined;
  return runtime?.state === "login_required" ? t("登录后可新建会话") : t("智能体暂不支持创建会话");
}
