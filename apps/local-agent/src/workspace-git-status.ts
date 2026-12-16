import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, open, realpath, readlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export interface WorkspaceGitStatus { cwd: string; root: string; dirty: boolean; checkedAt: string; fingerprint?: string; fingerprintVersion?: number }

/** Upload status and bounded local content hashes only. Git failure is unknown, never clean. */
export async function readWorkspaceGitStatus(cwd: string): Promise<WorkspaceGitStatus | null> {
  const options = { timeout: 3000, maxBuffer: 1024 * 1024, encoding: "utf8" as const, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } };
  try {
    const { stdout: root } = await exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"], options);
    const rootPath = root.replace(/\r?\n$/, "");
    const { stdout: status } = await exec("git", ["-C", rootPath, "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"], options);
    let fingerprint: string | undefined;
    if (status) {
      try {
        // Hash bounded local content; only the digest is uploaded. Timestamps never identify a revision.
        // Index blob IDs detect staged-only edits, including an unchanged working file.
        const entries = status.split("\0").filter(Boolean);
        if (entries.length > 2048) throw new Error("Too many changes to fingerprint");
        const deadline = Date.now() + 2000;
        const hash = createHash("sha256").update("content-v2\0").update(status);
        let total=0;
        for (let i = 0; i < entries.length; i++) {
          if (Date.now() > deadline) throw new Error("Fingerprint time budget exceeded");
          const entry = entries[i]!;
          const path = entry.slice(3);
          if (/R|C/.test(entry.slice(0, 2))) i++; // porcelain -z: destination then source
          try {
            const stat = await lstat(join(rootPath, path), { bigint: true });
            // A dirty submodule cannot be identified by its directory timestamp.
            if (stat.isDirectory()) throw new Error("Directory fingerprint unavailable");
            hash.update(JSON.stringify([path, stat.mode.toString()]));
            const full=join(rootPath,path);
            if(stat.isSymbolicLink()){hash.update(await readlink(full));continue;}
            if(!stat.isFile()||stat.size>8n*1024n*1024n||total+Number(stat.size)>32*1024*1024||await realpath(full)!==full)throw new Error("Fingerprint file budget exceeded");
            total+=Number(stat.size);
            const handle=await open(full,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
            try {
              const initial=await handle.stat({bigint:true});
              if(initial.ino!==stat.ino||initial.dev!==stat.dev||!initial.isFile())throw new Error("Changed file");
              const content=createHash("sha256"),buffer=Buffer.alloc(65536);let read=0;
              for(;;){if(Date.now()>deadline)throw new Error("Fingerprint deadline");const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;read+=bytesRead;if(read>Number(initial.size))throw new Error("Changed file");content.update(buffer.subarray(0,bytesRead));}
              const after=await handle.stat({bigint:true});if(read!==Number(initial.size)||initial.mtimeNs!==after.mtimeNs||initial.ctimeNs!==after.ctimeNs)throw new Error("Changed file");
              hash.update(content.digest());
            }finally{await handle.close();}
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            hash.update(JSON.stringify([path, "missing"]));
          }
        }
        const { stdout: index } = await exec("git", ["-C", rootPath, "diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-ext-diff", "--no-renames"], options);
        const { stdout: head } = await exec("git", ["-C", rootPath, "rev-parse", "--revs-only", "HEAD"], options);
        fingerprint = hash.update(index).update(head).digest("hex");
      } catch { /* Keep the reminder, but do not allow an unverifiable dismissal. */ }
    }
    return { cwd, root: rootPath, dirty: status.length > 0, checkedAt: new Date().toISOString(), ...(fingerprint ? { fingerprint, fingerprintVersion:2 } : {}) };
  } catch { return null; }
}

/** Bounded background sampling; never delays heartbeats or starts a model/tool turn. */
export class WorkspaceGitStatusSampler {
  private readonly entries = new Map<string, { attemptedAt: number; value: WorkspaceGitStatus | null }>();
  private pending: Promise<void> | undefined;
  constructor(private readonly read = readWorkspaceGitStatus) {}
  snapshot(now = Date.now()): WorkspaceGitStatus[] {
    return [...this.entries.values()].flatMap(entry => entry.value && now - Date.parse(entry.value.checkedAt) < 120_000 ? [entry.value] : []);
  }
  refresh(paths: string[], now = Date.now()): Promise<void> {
    if (this.pending) return this.pending;
    const wanted = new Set(paths);
    for (const path of this.entries.keys()) if (!wanted.has(path)) this.entries.delete(path);
    const queue = [...wanted].filter(path => now - (this.entries.get(path)?.attemptedAt ?? -Infinity) >= 30_000)
      .sort((a, b) => (this.entries.get(a)?.attemptedAt ?? 0) - (this.entries.get(b)?.attemptedAt ?? 0)).slice(0, 64);
    this.pending = Promise.all(Array.from({ length: 4 }, async () => {
      for (;;) {
        const path = queue.shift();
        if (!path) return;
        const value = await this.read(path).catch(() => null);
        this.entries.set(path, { attemptedAt: now, value });
      }
    })).then(() => undefined).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}
