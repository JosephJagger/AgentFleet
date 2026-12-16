import { ChevronDown } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

const narrowLayout = "(max-width: 900px)";
function watchLayout(notify: () => void) {
  const media = window.matchMedia?.(narrowLayout);
  media?.addEventListener?.("change", notify);
  return () => media?.removeEventListener?.("change", notify);
}
const isNarrow = () => window.matchMedia?.(narrowLayout).matches ?? false;

/** Change only the top-level navigation control. Panels retain their drafts. */
export function SettingsSections<T extends string>({ label, value, onChange, items, topLevel = false }: {
  label: string; value: T; onChange: (value: T) => void; topLevel?: boolean;
  items: { id: T; label: string; icon?: ReactNode; description?: string }[];
}) {
  const narrow = useSyncExternalStore(watchLayout, isNarrow, () => false);
  if (topLevel && narrow) return <nav className="settings-picker" aria-label={label}>
    {items.find(item => item.id === value)?.icon}
    <select value={value} aria-label={label} onChange={event => onChange(event.currentTarget.value as T)}>
      {items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
    <ChevronDown size={18} aria-hidden="true" />
  </nav>;

  return <nav className="settings-sections" aria-label={label}>{items.map(item => <button key={item.id} type="button" aria-label={item.label} aria-pressed={value === item.id} onClick={() => onChange(item.id)}>
    {item.icon}<span><strong>{item.label}</strong>{item.description && <small>{item.description}</small>}</span>
  </button>)}</nav>;
}
