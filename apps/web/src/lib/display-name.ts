/** Presentation only. Never use this result as an identifier or stored alias. Welcome speech may send it as transient display text. */
export function maskPrivateName(value: string): string {
  const configured: string | undefined = import.meta.env.VITE_MASK_DISPLAY_TERMS;
  if (!configured) return value;
  const terms = configured.split(",")
    .map(term => term.trim()).filter(Boolean);
  if (!terms.length) return value;
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return value.replace(new RegExp(escaped.join("|"), "gi"), match => `${match[0].toLowerCase()}****${match.at(-1)!.toLowerCase()}`);
}
export function displayName(value: string | null | undefined): string {
  const text = value ?? "";
  return maskPrivateName(text);
}
