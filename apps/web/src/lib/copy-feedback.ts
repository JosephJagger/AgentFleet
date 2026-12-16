import { useCallback, useEffect, useRef, useState } from "react";

/** Copy confirmations are transient: they fade back to the idle label after 2.5 seconds. */
export const COPY_FEEDBACK_MS = 2500;

export function useCopyFeedback<T = string>(ms = COPY_FEEDBACK_MS) {
  const [value, setValue] = useState<T>();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const mark = useCallback((next: T) => {
    window.clearTimeout(timer.current);
    setValue(next);
    timer.current = window.setTimeout(() => setValue(undefined), ms);
  }, [ms]);
  return [value, mark] as const;
}
