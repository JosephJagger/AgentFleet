import { createContext, useContext, useState } from "react";
import { Star } from "lucide-react";
import { t } from "../i18n";
import type { FleetSession } from "../lib/types";

export const FavoriteAction = createContext<((id: string, enabled: boolean) => Promise<void>) | null>(null);

export function SessionFavorite({ session }: { session: FleetSession }) {
  const change = useContext(FavoriteAction);
  const [pending, setPending] = useState(false);
  if (!change) return null;
  const saved = Boolean(session.favoriteKind);
  const label = saved ? t("取消收藏 {0}", session.title) : t("收藏 {0}", session.title);
  return <button type="button" className="session-favorite" aria-label={label} title={label}
    aria-pressed={saved} disabled={pending} onClick={async () => {
      setPending(true);
      try { await change(session.id, !saved); } finally { setPending(false); }
    }}>
    <Star size={16} fill={saved ? "currentColor" : "none"} aria-hidden="true" />
  </button>;
}
