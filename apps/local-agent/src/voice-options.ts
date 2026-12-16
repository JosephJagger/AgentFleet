import { AgentError } from "./errors.js";
// Reviewed releases use either a per-call voice or the native account preference.
export const usesAccountVoiceSettings = (version: unknown): boolean => version === "0.177.1" || version === "0.177.4";
export const supportsNativeVoice = (version: string | null | undefined) => usesAccountVoiceSettings(version) || version === "0.159.2" || version === "0.160.1" || version === "0.162.1" || version === "0.163.0" || version === "0.164.0" || version === "0.173.0" || version === "0.172.0" || version === "0.171.0" || version === "0.169.1" || version === "0.169.0" || version === "0.167.2" || version === "0.167.0" || version === "0.166.0" || version === "0.165.0";
export const REALTIME_VOICES = ["alloy", "arbor", "ash", "ballad", "breeze", "cedar", "coral", "cove", "echo", "ember", "juniper", "maple", "marin", "sage", "shimmer", "sol", "spruce", "vale", "verse"] as const;
export type RealtimeVoice = typeof REALTIME_VOICES[number];
export function parseRealtimeVoice(value: unknown): RealtimeVoice {
  if (value === undefined) return "sol";
  if (typeof value !== "string" || !REALTIME_VOICES.includes(value as RealtimeVoice)) throw new AgentError("VOICE_INVALID", "Unsupported native voice");
  return value as RealtimeVoice;
}
