/** Standalone, bounded native Antigravity ACP settings, options, models, and commands. */
export interface AntigravityChoice {
  value: string;
  name: string;
}

export interface AntigravityOption {
  id: string;
  name: string;
  category?: string;
  current?: string;
  values: AntigravityChoice[];
}

export interface AntigravityModel {
  value: string;
  name: string;
  configOptions?: AntigravityOption[];
}

export interface AntigravityCommand {
  name: string;
  description: string;
  hint?: string;
}

export interface AntigravitySettings {
  options?: Record<string, string>;
  terminalSandbox?: 'off';
  autoApproveUnsandboxed?: true;
  toolPermission?: 'request-review' | 'proceed-in-sandbox' | 'always-proceed';
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isSafeText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Native ACP options and the Antigravity process sandbox preference. */
export function parseAntigravitySettings(value: unknown): AntigravitySettings | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of Object.keys(value)) {
    if (key !== 'options' && key !== 'terminalSandbox' && key !== 'toolPermission' && key !== 'autoApproveUnsandboxed') return undefined;
  }
  const result: AntigravitySettings = {};
  if (value.terminalSandbox !== undefined) {
    if (value.terminalSandbox !== 'off') return undefined;
    result.terminalSandbox = 'off';
  }
  if (value.autoApproveUnsandboxed !== undefined) {
    if (value.autoApproveUnsandboxed !== true || result.terminalSandbox !== 'off') return undefined;
    result.autoApproveUnsandboxed = true;
  }
  if (value.toolPermission !== undefined) {
    const policy = value.toolPermission;
    if (policy !== 'request-review' && policy !== 'proceed-in-sandbox' && policy !== 'always-proceed') return undefined;
    if ((policy === 'proceed-in-sandbox') === (result.terminalSandbox === 'off') || value.autoApproveUnsandboxed !== undefined) return undefined;
    result.toolPermission = policy;
  }
  if (value.options !== undefined) {
    if (!isRecord(value.options)) return undefined;
    const keys = Object.keys(value.options);
    if (keys.length > 32) return undefined;
    const options: Record<string, string> = Object.create(null);
    for (const key of keys) {
      const entry = value.options[key];
      if (FORBIDDEN_KEYS.has(key) || !isSafeText(key) || !isSafeText(entry)) return undefined;
      options[key] = entry;
    }
    result.options = options;
  }
  return result;
}

export function parseAntigravityOptions(value: unknown): AntigravityOption[] {
  if (!Array.isArray(value)) return [];
  const result: AntigravityOption[] = [];
  for (const raw of value.slice(0, 32)) {
    if (!isRecord(raw) || !isSafeText(raw.id) || result.some(o => o.id === raw.id)) continue;
    const choices: AntigravityChoice[] = [];
    const add = (list: unknown, depth = 0): void => {
      if (!Array.isArray(list) || depth > 1) return;
      for (const candidate of list.slice(0, 128)) {
        if (isRecord(candidate) && Array.isArray(candidate.options)) {
          add(candidate.options, depth + 1);
          continue;
        }
        const entryValue = isRecord(candidate) ? candidate.value : candidate;
        if (isSafeText(entryValue) && !choices.some(o => o.value === entryValue)) {
          const label = isRecord(candidate) && isSafeText(candidate.name) ? candidate.name : entryValue;
          choices.push({ value: entryValue, name: label });
        }
      }
    };
    add(raw.options ?? raw.values);
    if (!choices.length) continue;
    const current = raw.currentValue ?? raw.current;
    result.push({
      id: raw.id,
      name: isSafeText(raw.name) ? raw.name : raw.id,
      ...(isSafeText(raw.category) ? { category: raw.category } : {}),
      ...(isSafeText(current) ? { current } : {}),
      values: choices.slice(0, 128),
    });
  }
  return result;
}

export function parseAntigravityModels(value: unknown): AntigravityModel[] {
  if (!Array.isArray(value)) return [];
  const result: AntigravityModel[] = [];
  for (const raw of value.slice(0, 128)) {
    if (!isRecord(raw) || !isSafeText(raw.value) || result.some(m => m.value === raw.value)) continue;
    const configOptions = Array.isArray(raw.configOptions) ? parseAntigravityOptions(raw.configOptions) : undefined;
    result.push({
      value: raw.value,
      name: isSafeText(raw.name) ? raw.name : raw.value,
      ...(configOptions?.length ? { configOptions } : {}),
    });
  }
  return result;
}

export function parseAntigravityCommands(value: unknown): AntigravityCommand[] {
  if (!Array.isArray(value)) return [];
  const result: AntigravityCommand[] = [];
  for (const raw of value) {
    if (result.length >= 80) break;
    if (!isRecord(raw) || typeof raw.name !== 'string') continue;
    const normalizedName = raw.name.trim().replace(/^\/+/, '');
    if (!/^[a-zA-Z0-9_:-]{1,80}$/.test(normalizedName) || result.some(c => c.name === normalizedName)) continue;
    const rawDesc = typeof raw.description === 'string' ? raw.description.trim().replace(/[\u0000-\u001f\u007f]/g, ' ') : '';
    const description = (rawDesc || normalizedName).slice(0, 500);
    const rawHint =
      typeof raw.hint === 'string'
        ? raw.hint
        : isRecord(raw.input) && typeof raw.input.hint === 'string'
          ? raw.input.hint
          : undefined;
    const cleanHint = rawHint?.trim().replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
    result.push({
      name: normalizedName,
      description,
      ...(cleanHint ? { hint: cleanHint } : {}),
    });
  }
  return result;
}

/** Replace only model choices; mode, effort, and current selection remain owned by the session. */
export function applyHostAntigravityModels(options: AntigravityOption[], models: AntigravityModel[], allowNew: boolean): void {
  if (!models.length) return;
  const option = options.find(item => item.id === 'model');
  const values = models.map(({ value, name }) => ({ value, name }));
  if (option) option.values = values;
  else if (allowNew) options.push({ id: 'model', category: 'model', name: 'Model', values });
}

/** A new model's effort list comes from its own CLI variants. Keep the native defaults for the original model. */
export function antigravityDraftOptionsForModel(options: AntigravityOption[], models: AntigravityModel[], model?: string): AntigravityOption[] {
  if (!model || model === options.find(o => o.id === 'model')?.current) return options;
  const selected = models.find(m => m.value === model);
  if (!selected) return options;
  const thinking = options.find(o => o.id === 'thought_level');
  const nextThinking = selected.configOptions?.find(o => o.id === 'thought_level');
  const remaining = options.filter(o => o.id !== 'thought_level');
  if (nextThinking) remaining.splice(thinking ? options.indexOf(thinking) : 1, 0, nextThinking);
  return remaining;
}

export function supportsAntigravitySettings(version: string, minimumPatch = 178): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return !!m && (Number(m[1]) > 0 || Number(m[2]) > 30 || (Number(m[2]) === 30 && Number(m[3]) >= minimumPatch));
}

export function supportsAntigravitySandboxFlag(version: unknown): boolean {
  if (typeof version !== 'string') return false;
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return !!match && (Number(match[1]) > 1 || Number(match[1]) === 1 &&
    (Number(match[2]) > 5 || Number(match[2]) === 5 && Number(match[3]) >= 18));
}
