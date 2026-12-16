import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { HostOperation } from "../lib/types";
import { useVisiblePoll } from "./useVisiblePoll";

const pending = (item?: HostOperation) => !!item && ["accepted", "running", "unknown"].includes(item.state);

// HostsView already reads the latest 100 receipts. Preserve a locally submitted
// operation until the list catches up, even if an older list arrives afterwards.
export function useStorageOperation<T>(
  machineId: string, active: boolean, history: HostOperation[] | undefined,
  matches: (item: HostOperation) => boolean, reportOf: (item: HostOperation) => T | undefined,
) {
  const [initial, setInitial] = useState<HostOperation[]>([]);
  const [local, setOperation] = useState<HostOperation>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (history !== undefined) return;
    const c = new AbortController();
    void api.hostOperations(machineId, c.signal)
      .then(rows => { if (!c.signal.aborted) setInitial(rows); })
      .catch(reason => { if (!c.signal.aborted) setError((reason as Error).message); });
    return () => c.abort();
  }, [machineId, history]);

  const rows = history ?? initial;
  const latest = rows.find(matches);
  const receipt = local && rows.find(item => item.id === local.id);
  const own = local && receipt && receipt.updatedAt >= local.updatedAt ? receipt : local;
  const operation = own && (pending(own) || !latest || own.createdAt >= latest.createdAt) ? own : latest;
  const report = (operation && reportOf(operation)) ?? rows.filter(matches).map(reportOf).find(Boolean);
  const id = operation?.id;
  const read = useCallback(async (signal: AbortSignal) => {
    if (!id) return;
    try {
      const next = await api.readHostOperation(id, signal);
      if (!signal.aborted) { setOperation(next); setError(""); }
    } catch (reason) { if (!signal.aborted) setError((reason as Error).message); }
  }, [id]);
  // Standalone cards and receipts outside the current list still need to poll.
  useVisiblePoll(active && pending(operation) && !history?.some(item => item.id === id), 3_000, read);
  return { operation, setOperation, report, error: error || operation?.error?.message, setError };
}
