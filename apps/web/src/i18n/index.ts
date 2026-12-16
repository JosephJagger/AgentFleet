import { useSyncExternalStore } from "react";
import loginLoaders from "virtual:login-locales";
import { formatCount, isLocale, resolveLocale, type CountUnit, type Locale } from "./locales";
export { localeOptions, resolveLocale, type Locale } from "./locales";

const key = "agentfleet.locale";
const listeners = new Set<() => void>();
function initialLocale(): Locale {
  try { const saved = localStorage.getItem(key); if (isLocale(saved)) return saved; } catch { /* Storage may be unavailable. */ }
  return typeof navigator !== "undefined" ? resolveLocale(navigator.languages?.length ? navigator.languages : [navigator.language]) : "en";
}
type Catalog = Record<string, string>;
const catalogs = new Map<Locale, Catalog>([["zh-CN", {}]]);
const loginCatalogs = new Map<Locale, Catalog>();
const loaders = import.meta.glob<Catalog>("./*.json", { import: "default" });
const pending = new Map<string, Promise<void>>();
let loginOnly = false;
let current = initialLocale();
let selection = 0;
let revision = 0;
export const locale = () => current;
function notify() {
  revision++;
  listeners.forEach(listener => listener());
}
function activate(value: Locale, persist: boolean) {
  current = value;
  if (persist) try { localStorage.setItem(key, value); } catch { /* Storage may be unavailable. */ }
  updateDocument();
  notify();
}
function available(value: Locale) {
  return catalogs.has(value) || (loginOnly && loginCatalogs.has(value));
}
function readCatalog(value: Locale, shell: boolean): Promise<void> {
  if (catalogs.has(value) || (shell && loginCatalogs.has(value))) return Promise.resolve();
  const id = shell ? "login:" + value : value;
  let loading = pending.get(id);
  if (!loading) {
    const loader = shell ? loginLoaders[value] : loaders[`./${value}.json`];
    if (!loader) return Promise.reject(new Error("LOCALE_UNAVAILABLE"));
    loading = loader().then(catalog => {
      (shell ? loginCatalogs : catalogs).set(value, catalog);
      systemIndex = undefined;
      systemCache.clear();
    }).finally(() => pending.delete(id));
    pending.set(id, loading);
  }
  return loading;
}
export const loadLocale = (value: Locale) => readCatalog(value, false);
export async function prepareLocale(shell: boolean) {
  loginOnly = shell;
  const request = selection;
  let value = current;
  try { await readCatalog(value, shell); }
  catch { value = "en"; await readCatalog(value, shell); }
  if (selection === request) activate(value, false);
}
export function setLocale(value: Locale): Promise<void> | void {
  if (!isLocale(value)) return Promise.reject(new Error("LOCALE_UNAVAILABLE"));
  const request = ++selection;
  if (available(value)) { if (value !== current) activate(value, true); return; }
  return readCatalog(value, loginOnly).then(() => { if (request === selection) activate(value, true); });
}
export function useLocale() {
  useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => revision, () => 0);
  return current;
}
function updateDocument() {
  if (typeof document === "undefined") return;
  document.documentElement.lang = current;
  document.querySelector('meta[name="description"]')?.setAttribute("content", `AgentFleets — ${t("在一个工作台连接 Codex、Claude Code 与你的多台主机。")}`);
  document.querySelector('link[rel="manifest"]')?.setAttribute("href", current === "zh-CN" ? "/manifest.webmanifest" : `/manifest.${current}.webmanifest`);
}
const empty: Catalog = {};
/** Only call for application-owned text, never user content or native output. */
export function t(source: string, ...values: unknown[]): string {
  const catalog = catalogs.get(current) ?? loginCatalogs.get(current) ?? empty;
  const template = current === "zh-CN" ? source : Object.hasOwn(catalog, source) ? catalog[source] : source;
  return template.replace(/\{(\d+)\}/g, (match, index: string) => Number(index) < values.length ? String(values[Number(index)] ?? "") : match);
}
/** Lazily rebuild module-level label maps and command catalogs when locale changes. */
export function localized<T extends object>(factory: () => T): T {
  let version = revision;
  let value = factory();
  const read = () => { if (version !== revision) { version = revision; value = factory(); } return value; };
  return new Proxy(value, {
    get: (_target, property) => Reflect.get(read(), property),
    ownKeys: () => Reflect.ownKeys(read()),
    getOwnPropertyDescriptor: (_target, property) => Reflect.getOwnPropertyDescriptor(read(), property),
    has: (_target, property) => Reflect.has(read(), property),
  });
}

function buildSystemIndex() {
  const originals = new Map<string, string>();
  const patterns: Array<ReturnType<typeof pattern> & {source: string}> = [];
  for (const catalog of [...loginCatalogs.values(), ...catalogs.values()]) {
    for (const [source, translated] of Object.entries(catalog)) {
      originals.set(translated, source);
      if (/\{\d+\}/.test(source)) {
        patterns.push({source, ...pattern(source)}, {source, ...pattern(translated)});
      }
    }
  }
  return {originals, patterns};
}
let systemIndex: ReturnType<typeof buildSystemIndex> | undefined;
let englishLookup: Promise<void> | undefined;
const systemCache = new Map<string, string>();
/** Translate system notices received from the API or already held in component state. */
export function systemText(value: string | null | undefined): string {
  if (!value) return value ?? "";
  const cacheKey = `${current}\0${value}`;
  const cached = systemCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (current === "zh-CN" && /[\u3400-\u9fff]/u.test(value) && catalogs.size === 1 && !loginCatalogs.size) return value;
  const {originals, patterns} = systemIndex ??= buildSystemIndex();
  const original = originals.get(value) ?? value;
  if (original !== value || Object.hasOwn(catalogs.get(current) ?? loginCatalogs.get(current) ?? empty, value)) return t(original);
  for (const entry of patterns) {
    const match = entry.pattern.exec(value);
    if (!match) continue;
    const values: string[] = [];
    entry.slots.forEach((slot, index) => { values[slot] = match[index + 1]; });
    const result = t(entry.source, ...values);
    if (systemCache.size >= 512) systemCache.clear();
    systemCache.set(cacheKey, result);
    return result;
  }
  // Native tool names and diagnostics are not a language switch. On the
  // Chinese source locale only reverse-translate catalogs already in memory.
  if (!loginOnly && current !== "zh-CN" && current !== "en" && !catalogs.has("en") && /^[A-Za-z]/.test(value)) {
    englishLookup ??= loadLocale("en").then(notify).catch(() => { englishLookup = undefined; });
  }
  return value;
}

function pattern(template: string) {
  const slots: number[] = [];
  const parts = template.split(/(\{\d+\})/g).map(part => {
    if (/^\{\d+\}$/.test(part)) { slots.push(Number(part.slice(1, -1))); return "([\\s\\S]*?)"; }
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return { pattern: new RegExp("^" + parts.join("") + "$"), slots };
}
/** Localized counts, including English singular nouns. */
export function count(value: number, unit: CountUnit): string { return formatCount(value, unit, current); }
/** CJK text joins without the word separator used by Latin and Korean text. */
export const wordSpace = () => ["zh-CN", "zh-TW", "ja"].includes(current) ? "" : " ";
