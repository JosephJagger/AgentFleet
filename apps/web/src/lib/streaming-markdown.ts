// A blank line ends ordinary prose, but not a list, a fenced block or HTML.
// Keep the first ambiguous block and everything after it in a single parse.
// Reference definitions can change earlier links anywhere in the document.
export function streamingParts(body: string): string[] {
  if (body.length < 256 || body.includes("]:") || body.includes("\r")) return [body];
  const parts: string[] = [];
  let start = 0;
  for (const boundary of body.matchAll(/\n{2,}/g)) {
    const end = boundary.index + boundary[0].length;
    if (end - start < 256) continue;
    const part = body.slice(start, end);
    if (/<|^[ \t]|^(?:[-*+]|\d{1,9}[.)])(?:\s|$)|^>|^`{3}|^~{3}/m.test(part)) break;
    parts.push(part);
    start = end;
  }
  parts.push(body.slice(start));
  return parts;
}
