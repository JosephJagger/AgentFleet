import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Duplex, type Readable, type Writable } from "node:stream";
import { promisify } from "node:util";

const executeFile = promisify(execFile);
const frameLimit = 256_000;
const source = 'text("agentfleet-code-mode-" + (6 * 7));';
const output = "agentfleet-code-mode-42";
const service = "/codex.code_mode.v1.CodeModeHost/";
type ProbeProcess = ChildProcessByStdio<Writable, Readable, null>;

// The isolated probe only needs short UTF-8 request fields (protobuf wire type 2).
function textField(field: number, value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  if (field < 1 || field > 15 || bytes.length >= 128) throw new Error("Code Mode probe field out of bounds");
  return Buffer.concat([Buffer.from([field * 8 + 2, bytes.length]), bytes]);
}

function messageFields(message: Buffer, field: number): Buffer[] {
  let offset = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 70 && offset < message.length; shift += 7) {
      const byte = message[offset++]!;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("Invalid Code Mode protobuf field");
  };
  const matches: Buffer[] = [];
  while (offset < message.length) {
    const tag = varint();
    const wire = tag % 8;
    if (tag < 8) throw new Error("Invalid Code Mode protobuf tag");
    if (wire === 0) { varint(); continue; }
    const length = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
    if (length < 0 || length > message.length - offset) throw new Error("Invalid Code Mode protobuf length");
    if (wire === 2 && Math.floor(tag / 8) === field) matches.push(message.subarray(offset, offset + length));
    offset += length;
  }
  return matches;
}

function grpcRequest(session: ClientHttp2Session, method: string, data: Buffer, signal: AbortSignal): ClientHttp2Stream {
  const stream = session.request({ ":method": "POST", ":path": service + method, "content-type": "application/grpc", te: "trailers" }, { signal });
  const header = Buffer.alloc(5);
  header.writeUInt32BE(data.length, 1);
  stream.end(Buffer.concat([header, data]));
  return stream;
}

async function* grpcMessages(stream: ClientHttp2Stream, keepOpen = false): AsyncGenerator<Buffer> {
  let buffer: Buffer = Buffer.alloc(0);
  let received = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: !keepOpen })) {
    received += chunk.length;
    if (received > frameLimit) throw new Error("Code Mode gRPC response too large");
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(1);
      if (buffer[0] !== 0 || length > frameLimit) throw new Error("Invalid Code Mode gRPC frame");
      if (buffer.length < 5 + length) break;
      const message = buffer.subarray(5, 5 + length);
      buffer = buffer.subarray(5 + length);
      yield message;
    }
  }
  if (buffer.length) throw new Error("Truncated Code Mode gRPC frame");
}

async function probeGrpc(child: ProbeProcess): Promise<void> {
  // HTTP/2 runs exclusively over the child process pipes. No socket is opened.
  const session = connect("http://localhost", { createConnection: () => Duplex.from({ readable: child.stdout, writable: child.stdin }) });
  session.on("error", () => undefined);
  child.on("error", error => session.destroy(error));
  const signal = AbortSignal.timeout(10_000);
  try {
    const open = grpcRequest(session, "OpenSession", Buffer.alloc(0), signal);
    open.on("error", () => undefined);
    let id: string | undefined;
    // This stream owns the session lease, so keep it open while executing.
    for await (const message of grpcMessages(open, true)) {
      const [opened] = messageFields(message, 1);
      id = opened && messageFields(opened, 1)[0]?.toString("utf8");
      break;
    }
    if (!id) throw new Error("Code Mode gRPC session did not open");
    const execute = grpcRequest(session, "Execute", Buffer.concat([
      textField(1, id), textField(2, "probe"), textField(3, "probe"), textField(4, source),
    ]), signal);
    let succeeded = false;
    let status: string | string[] | undefined;
    execute.on("trailers", trailers => { status = trailers["grpc-status"]; });
    for await (const message of grpcMessages(execute)) {
      const [outcome] = messageFields(message, 2);
      if (!outcome) continue;
      const [completed] = messageFields(outcome, 5);
      if (completed && !messageFields(completed, 1).length) {
        succeeded = messageFields(outcome, 2).some(item => {
          const [text] = messageFields(item, 1);
          return text && messageFields(text, 1)[0]?.toString("utf8") === output;
        });
      }
    }
    if (status !== "0" || !succeeded) throw new Error("Code Mode gRPC execution did not complete");
  } finally {
    session.destroy();
  }
}

/** No model, credentials, user configuration, network or tools. Exercises the
 * actual Code Mode isolate over gRPC or legacy framed stdio.
 * Kept identical in local-agent and control-plane for independently built apps.
 */
export async function probeCodeModeHost(executable: string): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-code-mode-check-"));
  const env: NodeJS.ProcessEnv = { HOME: directory, CODEX_HOME: directory, PATH: process.env.PATH,
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, USERPROFILE: directory, TEMP: directory, TMP: directory } : {}) };
  try {
    const { stdout } = await executeFile(executable, ["--help"], { env, cwd: directory, timeout: 3_000, maxBuffer: 16_384, windowsHide: true });
    const grpc = stdout.includes("[default: grpc+stdio://]");
    const child = spawn(executable, ["--listen", grpc ? "grpc+stdio://" : "stdio"], { env, cwd: directory, stdio: ["pipe", "pipe", "ignore"], shell: false, windowsHide: true });
    try {
      if (grpc) await probeGrpc(child);
      else await probeLegacy(child);
    } finally {
      child.stdin.destroy();
      const exited = new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("close", () => resolve()); });
      child.kill("SIGKILL"); // Only our isolated no-tool diagnostic child.
      await exited;
    }
  } catch {
    throw new Error("Code Mode 执行探针失败（程序缺失、协议不兼容或执行失败）");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function probeLegacy(child: ProbeProcess): Promise<void> {
  let buffer: Buffer = Buffer.alloc(0);
  let timer: NodeJS.Timeout | undefined;
  const send = (value: unknown) => { const data = Buffer.from(JSON.stringify(value)); const header = Buffer.alloc(4); header.writeUInt32LE(data.length); child.stdin.write(Buffer.concat([header, data])); };
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("Code Mode 执行探针失败（程序缺失、协议不兼容或执行失败）"));
      child.on("error", fail); child.stdin.on("error", fail); child.on("exit", fail);
      timer = setTimeout(fail, 10_000);
      child.stdout.on("data", (chunk: Buffer) => {
        try {
          buffer = Buffer.concat([buffer, chunk]);
          if (buffer.length > frameLimit) throw new Error("frame bound");
          while (buffer.length >= 4) {
            const length = buffer.readUInt32LE(0);
            if (length > frameLimit) throw new Error("frame bound");
            if (buffer.length < length + 4) break;
            const message = JSON.parse(buffer.subarray(4, length + 4).toString("utf8"));
            buffer = buffer.subarray(length + 4);
            if (message.type === "connection/ready" && message.selectedVersion === 1) {
              send({ type: "operation/request", id: 1, request: { method: "session/open", sessionId: "probe" } });
            } else if (message.type === "operation/response" && message.id === 1 && message.result?.status === "ok") {
              send({ type: "operation/request", id: 2, request: { method: "session/execute", sessionId: "probe",
                request: { tool_call_id: "probe", enabled_tools: [], source, yield_time_ms: 1000, max_output_tokens: 128 } } });
            } else if (message.type === "execute/initialResponse" && message.id === 2) {
              if (message.result?.status !== "ok" || !JSON.stringify(message.result.value).includes(output) || message.result.value.error_text) throw new Error("execution failed");
              resolve();
            } else if (message.type === "connection/rejected" || message.result?.status === "error" || message.type === "delegate/request") fail();
          }
        } catch { fail(); }
      });
      send({ type: "connection/hello", supportedVersions: [1], requiredCapabilities: [], optionalCapabilities: [] });
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
