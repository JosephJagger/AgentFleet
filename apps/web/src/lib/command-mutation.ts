import type { CommandReceipt } from "./types";

type MutationStorage = Pick<Storage, "getItem" | "setItem">;
interface SavedMutation { signature: string; id: string; commandId?: string }

function settled(command: CommandReceipt): boolean {
  if (command.state === "unknown" || command.outcome === "unknown") return false;
  return ["applied", "rejected", "failed", "invalidated", "expired"].includes(command.state);
}

// A late HTTP response must not replace a newer host receipt with "accepted".
function newerReceipt(previous: CommandReceipt, incoming: CommandReceipt): CommandReceipt {
  const before = Date.parse(previous.updatedAt ?? previous.createdAt) || 0;
  const after = Date.parse(incoming.updatedAt ?? incoming.createdAt) || 0;
  return before > after || (before === after && settled(previous) && !settled(incoming)) ? previous : incoming;
}

export function mergeCommandReceipts(current: CommandReceipt[], incoming: CommandReceipt[]): CommandReceipt[] {
  const known = new Map(current.map(command => [command.id, command]));
  const ids = new Set(incoming.map(command => command.id));
  const merged = incoming.map(command => {
    const previous = known.get(command.id);
    return previous ? newerReceipt(previous, command) : command;
  });
  // A snapshot requested before submission may not yet contain the new command.
  return [...current.filter(command => !ids.has(command.id) && !settled(command)), ...merged];
}

// Polls return only the requested IDs. Preserve the order and all other receipts.
export function mergePolledReceipts(current: CommandReceipt[], updates: CommandReceipt[]): CommandReceipt[] {
  const byId = new Map(updates.map(update => [update.id, update]));
  let changed = false;
  const merged = current.map(previous => {
    const update = byId.get(previous.id);
    if (!update || newerReceipt(previous, update) === previous) return previous;
    // A retention edit can clear the prompt or a result without changing the lifecycle state.
    const keys = new Set([...Object.keys(previous), ...Object.keys(update)] as (keyof CommandReceipt)[]);
    const same = [...keys].every(key => {
      const before = previous[key], after = update[key];
      return before === after || (before != null && after != null && typeof before === "object" && typeof after === "object" &&
        JSON.stringify(before) === JSON.stringify(after));
    });
    if (same) return previous;
    changed = true;
    return update;
  });
  return changed ? merged : current;
}

// Retain the key for an ambiguous delivery, but never turn a new explicit action
// into a replay of a known terminal receipt. Old browser caches contain only id.
export function commandMutationId(
  storage: MutationStorage, key: string, signature: string, freshId: string, receipts: CommandReceipt[],
): string {
  const id = freshId;
  try {
    const saved = JSON.parse(storage.getItem(key) ?? "null") as SavedMutation | null;
    if (saved?.signature === signature && typeof saved.id === "string" && saved.id) {
      const receipt = receipts.find((item) => item.clientMutationId === saved.id ||
        (saved.commandId !== undefined && item.id === saved.commandId));
      if (!receipt || !settled(receipt)) return saved.id;
    }
    storage.setItem(key, JSON.stringify({ signature, id }));
  } catch { /* Storage may be unavailable; server-side command IDs remain authoritative. */ }
  return id;
}

export function rememberCommandReceipt(storage: MutationStorage, key: string, mutationId: string, commandId: string): void {
  try {
    const saved = JSON.parse(storage.getItem(key) ?? "null") as SavedMutation | null;
    // A slow response must not overwrite a newer action in the same session.
    if (saved?.id === mutationId && commandId) storage.setItem(key, JSON.stringify({ ...saved, commandId }));
  } catch { /* Receiving a server receipt must not fail because browser storage is unavailable. */ }
}
