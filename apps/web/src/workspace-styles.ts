import { registerThemeStyles, theme, type Theme } from "./lib/theme";
import fonts from "./workspace-fonts.css?url";
import base from "./workspace-base.css?url";
import matrix from "./matrix-theme.css?url";
import storybook from "./storybook-themes.css?url";
import cinema from "./cinema-themes.css?url";
import messages from "./message-themes.css?url";
import classic from "./classic-themes.css?url";
import chinese from "./chinese-themes.css?url";
import settings from "./workspace-settings.css?url";
import official from "./official-theme.css?url";
import hosts from "./host-sessions.css?url";
import buzhou from "./buzhoushan-theme.css?url";
import details from "./workspace-details.css?url";

// Stable insertion points preserve the original cascade across theme switches.
type Sheet = { href: string; themes?: Theme[]; link?: HTMLLinkElement; loading?: Promise<void>; loaded?: boolean };
const sheets: Sheet[] = [
  // Decide once per page: opening a keyboard or rotating must not swap fonts.
  ...(!window.matchMedia?.("(max-width: 900px), (pointer: coarse)").matches ? [{ href: fonts }] : []),
  { href: base },
  { href: matrix, themes: ["matrix"] },
  { href: storybook, themes: ["frozen", "wizard"] },
  { href: cinema, themes: ["cyber", "starwars", "spirited", "rivendell", "mario"] },
  { href: messages },
  { href: classic, themes: ["daylight", "midnight", "forest", "eyecare"] },
  { href: chinese, themes: ["wukong", "nezha", "whitesnake", "qingming", "jiangshan"] },
  { href: settings },
  { href: official, themes: ["official"] },
  { href: hosts },
  { href: buzhou, themes: ["buzhoushan"] },
  { href: details },
];

function loadSheet(sheet: Sheet) {
  const link = sheet.link!;
  if (!sheet.loading) {
    sheet.loading = new Promise<void>((resolve, reject) => {
      link.onload = () => { sheet.loaded = true; resolve(); };
      link.onerror = () => {
        sheet.loading = undefined;
        link.removeAttribute("href");
        reject(new Error("STYLESHEET_UNAVAILABLE"));
      };
      link.href = sheet.href;
    });
  }
  return sheet.loading;
}
function prepare(value: Theme) {
  // Reserve every position before starting the parallel reads.
  for (const sheet of sheets) {
    if (sheet.link) continue;
    sheet.link = document.createElement("link");
    sheet.link.rel = "stylesheet";
    document.head.append(sheet.link);
  }
  const missing = sheets.filter(sheet => !sheet.loaded && (!sheet.themes || sheet.themes.includes(value)));
  if (missing.length) return Promise.all(missing.map(loadSheet)).then(() => {});
}
export function prepareWorkspaceStyles() {
  registerThemeStyles(prepare);
  return prepare(theme());
}
