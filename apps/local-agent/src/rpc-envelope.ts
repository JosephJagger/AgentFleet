/** Read only a JSON-RPC envelope without allocating its potentially huge payload.
 * Used to fail an oversized response's own request, never a different pending RPC.
 */
export function rpcEnvelope(line: string): { id?: string | number; method?: string } | undefined {
  let at = 0;
  const space = () => { while (/\s/.test(line[at] ?? "x")) at++; };
  const stringEnd = () => {
    if (line[at++] !== '"') throw new Error("string expected");
    for (;;) {
      const end = line.indexOf('"', at);
      if (end < 0) throw new Error("unclosed string");
      let slash = end - 1;
      while (line[slash] === "\\") slash--;
      at = end + 1;
      if ((end - 1 - slash) % 2 === 0) return;
    }
  };
  const skip = () => {
    if (line[at] === '"') { stringEnd(); return; }
    if (line[at] === "{" || line[at] === "[") {
      const closes: string[] = [];
      do {
        const char = line[at];
        if (char === '"') { stringEnd(); continue; }
        if (char === "{" || char === "[") closes.push(char === "{" ? "}" : "]");
        else if (char === "}" || char === "]") { if (closes.pop() !== char) throw new Error("unbalanced payload"); }
        if (closes.length > 1024 || at >= line.length) throw new Error("invalid payload");
        at++;
      } while (closes.length);
    } else {
      while (at < line.length && line[at] !== "," && line[at] !== "}") at++;
    }
  };
  try {
    space(); if (line[at++] !== "{") return;
    const result: { id?: string | number; method?: string } = {};
    const seen = new Set<string>();
    space();
    while (line[at] !== "}") {
      const start = at; stringEnd();
      if (at - start > 512) return;
      const key: string = JSON.parse(line.slice(start, at));
      space(); if (line[at++] !== ":") return; space();
      const valueStart = at; skip();
      if (key === "id" || key === "method") {
        if (seen.has(key) || at - valueStart > 512) return;
        seen.add(key);
        const value: unknown = JSON.parse(line.slice(valueStart, at));
        if (key === "id" && (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value)))) result.id = value;
        else if (key === "method" && typeof value === "string") result.method = value;
        else return;
      }
      space();
      if (line[at] === "}") break;
      if (line[at++] !== ",") return;
      space();
    }
    at++; space();
    return at === line.length ? result : undefined;
  } catch { return; }
}
