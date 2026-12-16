/** Streamed prose fades in character by character, like ink spreading on paper. */
// Keep existing wrappers stable within a burst. Excess prose stays plain
// until the idle timer clears the burst, even across multiple Markdown nodes.
export const INK_MAX_CHARS = 64;
export const INK_STAGGER_MS = 28;
export const INK_MAX_DELAY_MS = 520;
/** After the last chunk, idle messages drop their per-character wrappers. */
export const INK_SETTLE_MS = 1600;

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

export interface InkState {
  /** Characters before this index stay plain text; Infinity wraps nothing. */
  baseline: number;
  /** Index of the first character of the newest chunk; delays count from here. */
  chunkStart: number;
  /** Visible character count of the last processed tree. */
  total: number;
}

const SKIP_TAGS = new Set(["pre", "code", "svg", "script", "style"]);

/** Counts visible prose characters and wraps the ones at or after `baseline` in animated spans. */
export function rehypeInk(state: InkState) {
  return (tree: HastNode) => {
    let index = 0;
    const visit = (node: HastNode) => {
      if (!node.children) return;
      const wrap = state.baseline !== Infinity;
      const out: HastNode[] = [];
      for (const child of node.children) {
        if (child.type === "text") {
          const value = child.value ?? "";
          if (!value.trim()) { out.push(child); continue; }
          const chars = Array.from(value);
          const start = index;
          index += chars.length;
          if (!wrap) { out.push(child); continue; }
          const plain = Math.max(0, Math.min(chars.length, state.baseline - start));
          if (plain) out.push({ type: "text", value: chars.slice(0, plain).join("") });
          const end = Math.max(plain, Math.min(chars.length, state.baseline + INK_MAX_CHARS - start));
          for (let i = plain; i < end; i++) {
            const delay = Math.min(Math.max(0, start + i - state.chunkStart) * INK_STAGGER_MS, INK_MAX_DELAY_MS);
            out.push({ type: "element", tagName: "span", properties: { className: ["ink-char"], style: `--ink-delay:${delay}ms` }, children: [{ type: "text", value: chars[i] }] });
          }
          if (end < chars.length) out.push({ type: "text", value: chars.slice(end).join("") });
          continue;
        }
        if (child.type === "element" && !SKIP_TAGS.has(child.tagName ?? "")) visit(child);
        out.push(child);
      }
      node.children = out;
    };
    visit(tree);
    state.total = index;
  };
}
