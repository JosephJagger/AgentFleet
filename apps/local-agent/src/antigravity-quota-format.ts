const object = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

export interface AntigravityQuota {
  observedAt: string;
  refreshFailed?: boolean;
  windows: Array<{
    bucket: 'antigravity-gemini' | 'antigravity-3p';
    window: 'weekly' | '5h';
    usedPercent: number;
    remainingPercent: number;
    windowMinutes: number;
    resetsAt: number | null;
  }>;
}

/** Only native model-group quota windows may cross the host reporting boundary. */
export function parseAntigravityQuota(value: unknown): AntigravityQuota | undefined {
  const v = object(value);
  if (
    !v ||
    typeof v.observedAt !== 'string' ||
    !Number.isFinite(Date.parse(v.observedAt)) ||
    Date.parse(v.observedAt) > Date.now() + 60000 ||
    !Array.isArray(v.windows) ||
    !v.windows.length ||
    v.windows.length > 4
  )
    return;
  const windows: AntigravityQuota['windows'] = [];
  const seen = new Set<string>();
  for (const raw of v.windows) {
    const w = object(raw);
    const validReset =
      w !== undefined &&
      (w.resetsAt === null || (Number.isSafeInteger(w.resetsAt) && Number(w.resetsAt) > 0 && Number(w.resetsAt) < 1e11));
    if (
      !w ||
      (w.bucket !== 'antigravity-gemini' && w.bucket !== 'antigravity-3p') ||
      (w.window !== 'weekly' && w.window !== '5h') ||
      w.windowMinutes !== (w.window === 'weekly' ? 10080 : 300) ||
      typeof w.remainingPercent !== 'number' ||
      !Number.isFinite(w.remainingPercent) ||
      w.remainingPercent < 0 ||
      w.remainingPercent > 100 ||
      !validReset
    )
      return;
    const key = w.bucket + ':' + w.window;
    if (seen.has(key)) return;
    seen.add(key);
    windows.push({
      bucket: w.bucket,
      window: w.window,
      windowMinutes: Number(w.windowMinutes),
      remainingPercent: w.remainingPercent,
      usedPercent: 100 - w.remainingPercent,
      resetsAt: w.resetsAt === null ? null : Number(w.resetsAt),
    });
  }
  return { observedAt: v.observedAt, ...(v.refreshFailed === true ? { refreshFailed: true } : {}), windows };
}
