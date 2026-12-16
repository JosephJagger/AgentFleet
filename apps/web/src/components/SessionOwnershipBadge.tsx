import { t } from "../i18n";
import type { SessionState } from "../lib/types";

export function SessionOwnershipBadge({ ownership }: { ownership: SessionState["ownership"] }) {
  const managed = ownership === "agentfleet_owned";
  const label = managed ? t("已接管") : ownership === "unknown" ? t("状态未知") : t("未接管");
  return <span className={managed ? "state-pill state-pill--live" : "state-pill"}>{label}</span>;
}
