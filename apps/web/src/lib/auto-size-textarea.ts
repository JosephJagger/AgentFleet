import { useLayoutEffect, type RefObject } from "react";

const MIRRORED = [
  "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariantNumeric", "fontFeatureSettings",
  "lineHeight", "letterSpacing", "textIndent", "textTransform", "whiteSpace", "wordBreak", "overflowWrap", "tabSize",
] as const;
let mirror: HTMLTextAreaElement | undefined;

/**
 * Measure the wanted height in a hidden twin instead of collapsing the real field to 0px. Collapsing
 * the focused input momentarily enlarges the message area above it, which clamps its scroll position
 * and, on touch devices, makes the keyboard pan the page; the message list then visibly jumps per key.
 */
function contentHeight(input: HTMLTextAreaElement) {
  if (!mirror) {
    mirror = document.createElement("textarea");
    mirror.setAttribute("aria-hidden", "true");
    mirror.tabIndex = -1;
    mirror.readOnly = true;
    mirror.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0;height:0;min-height:0;max-height:none;overflow:hidden;resize:none;";
  }
  if (!mirror.isConnected) document.body.append(mirror);
  const styles = getComputedStyle(input);
  for (const property of MIRRORED) mirror.style[property] = styles[property];
  mirror.value = input.value;
  return mirror.scrollHeight;
}

/** Re-measure when the draft or available space changes; keep the focused input. */
export function useAutoSizeTextarea(ref: RefObject<HTMLTextAreaElement | null>, value: string, context: string) {
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    const resize = () => {
      if (!input.clientWidth) return;
      const styles = getComputedStyle(input);
      const min = parseFloat(styles.minHeight) || 40;
      const max = parseFloat(styles.maxHeight) || 180;
      const wanted = contentHeight(input);
      const height = Math.max(min, Math.min(wanted, max));
      const overflow = wanted > height ? "auto" : "hidden";
      // Write only what changed so an unchanged line never invalidates layout.
      if (input.style.height !== `${height}px`) input.style.height = `${height}px`;
      if (input.style.overflowY !== overflow) input.style.overflowY = overflow;
    };
    resize();
    let width = input.clientWidth;
    let height = input.clientHeight;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      if (input.clientWidth === width && input.clientHeight === height) return;
      const previousHeight = height;
      resize();
      width = input.clientWidth;
      height = input.clientHeight;
      // A keyboard can reduce the CSS height without changing width or text.
      // Reveal the trailing caret without moving a mid-draft selection.
      if (height > 0 && height < previousHeight && document.activeElement === input
        && input.selectionStart === input.value.length) {
        input.scrollTop = Math.max(0, input.scrollHeight - height);
      }
    });
    observer?.observe(input);
    window.addEventListener("resize", resize);
    return () => { observer?.disconnect(); window.removeEventListener("resize", resize); };
  }, [ref, value, context]);
}
