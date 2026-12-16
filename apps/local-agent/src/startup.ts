import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_VERSION } from "./constants.js";

export const STARTUP_SECONDS = 150;
const CONNECT_SECONDS = 60;
const STABILIZE_SECONDS = 30;
export const MAX_ACTIVATION_SECONDS = STARTUP_SECONDS + CONNECT_SECONDS + STABILIZE_SECONDS;

type Stage = "profile" | "identity" | "environment" | "discovery" | "connecting" | "connected" | "healthy" | "failed";
type Entry = { stage: Stage; at: string };

function workerId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// A bounded local trace. Never record command lines, project paths, URLs,
// credentials, or raw exceptions. The supervisor only trusts its own child.
export class StartupTrace {
  private readonly entries: Entry[] = [];
  private pending = Promise.resolve();
  constructor(private readonly dataDir: string, private readonly token = process.env.AGENTFLEET_SUPERVISOR_TOKEN ?? randomUUID()) {}

  record(stage: Stage): Promise<void> {
    if (this.entries.some(entry => entry.stage === stage)) return this.pending;
    this.entries.push({ stage, at: new Date().toISOString() });
    const body = JSON.stringify({ version: AGENT_VERSION, worker: workerId(this.token), entries: this.entries });
    this.pending = this.pending.then(async () => {
      const path = join(this.dataDir, "startup-status.json");
      const temp = path + "." + randomUUID();
      try {
        await writeFile(temp, body, { flag: "wx", mode: 0o600 });
        if (stage === "profile") {
          await rename(path, join(this.dataDir, "startup-previous.json")).catch(() => undefined);
        }
        await rename(temp, path);
      } catch {
        await unlink(temp).catch(() => undefined);
      }
    });
    return this.pending;
  }
}

export async function startupStage(dataDir: string, token: string): Promise<Stage | undefined> {
  try {
    const report = JSON.parse(await readFile(join(dataDir, "startup-status.json"), "utf8"));
    if (report.worker === workerId(token)) {
      const stage = report.entries.at(-1)?.stage;
      if (["profile", "identity", "environment", "discovery", "connecting", "connected", "healthy", "failed"].includes(stage)) return stage;
    }
  } catch { /* Missing diagnostics never imply readiness. */ }
  return undefined;
}

// Both allowances are one-shot. A flapping connection cannot postpone rollback.
export class ActivationDeadline {
  private connecting = false;
  private connected = false;
  private deadline = STARTUP_SECONDS;
  expired(elapsedSeconds: number, stage?: Stage): boolean {
    if (elapsedSeconds >= MAX_ACTIVATION_SECONDS) return true;
    if (!this.connecting && stage === "connecting") {
      this.connecting = true;
      this.deadline = Math.max(this.deadline, elapsedSeconds + CONNECT_SECONDS);
    }
    if (!this.connected && (stage === "connected" || stage === "healthy")) {
      this.connected = true;
      this.connecting = true;
      this.deadline = Math.max(this.deadline, elapsedSeconds + STABILIZE_SECONDS);
    }
    return elapsedSeconds >= this.deadline;
  }
}
