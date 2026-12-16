import { useCallback, useState } from "react";
import { api } from "../lib/api";
import type { HostOperation } from "../lib/types";
import { useVisiblePoll } from "./useVisiblePoll";

/** Both native configuration panels remount when the selected machine changes. */
export function useNativeOperations(machineId: string, interval: number) {
  const [operations, setOperations] = useState<HostOperation[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(n => n + 1), []);
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const rows = await api.hostOperations(machineId, signal);
      if (!signal.aborted) { setOperations(rows); setError(""); }
    } catch (reason) {
      if (!signal.aborted) setError((reason as Error).message);
    }
  }, [machineId, revision]);
  useVisiblePoll(true, interval, read);
  return { operations, error, reload };
}
