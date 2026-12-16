import { readdir, readFile, writeFile } from "node:fs/promises";
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { transformWithEsbuild } from "vite";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const assets = new URL("../dist/assets/", import.meta.url);

// These immutable files are reused by every visitor. Do the expensive encoding
// once at build time, keeping the smaller of the old and new encodings.
for (const name of await readdir(assets)) {
  if (!/-[\w-]{8,}\.(?:js|css)$/.test(name)) continue;
  const bytes = await readFile(new URL(name, assets));
  if (bytes.length < 1024 || bytes.length > 8 * 1024 * 1024) continue;
  const compressBr = quality => brotli(bytes, { params: {
    [constants.BROTLI_PARAM_QUALITY]: quality,
    [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
  } });
  const [oldBr, bestBr, oldGzip, bestGzip] = await Promise.all([
    compressBr(5), compressBr(11), gzipAsync(bytes, { level: 6 }), gzipAsync(bytes, { level: 9 }),
  ]);
  await writeFile(new URL(name + ".br", assets), bestBr.length < oldBr.length ? bestBr : oldBr);
  await writeFile(new URL(name + ".gz", assets), bestGzip.length < oldGzip.length ? bestGzip : oldGzip);
}

// Keep startup and recovery available while application chunks are still loading.
// The server permits these exact built-in files with CSP hashes on the shell.
const htmlFile = new URL("../dist/index.html", import.meta.url);
let html = await readFile(htmlFile, "utf8");
for (const [name, tag, element] of [
  ["startup.css", '<link rel="stylesheet" href="/startup.css" />', "style"],
  ["theme-init.js", '<script src="/theme-init.js"></script>', "script"],
  ["startup.js", '<script src="/startup.js"></script>', "script"],
]) {
  if (!html.includes(tag)) throw new Error("Missing startup asset in index.html: " + name);
  const file = new URL("../dist/" + name, import.meta.url);
  let source = await readFile(file, "utf8");
  if (element === "script") {
    // The standalone file and the inline copy must match the same CSP hash.
    const built = await transformWithEsbuild(source, name, {
      target: "es2020", format: "iife", minify: true, charset: "utf8", sourcemap: false,
    });
    source = built.code;
    await writeFile(file, source);
  }
  if (source.toLowerCase().includes("</" + element)) throw new Error("Invalid inline startup asset: " + name);
  html = html.replace(tag, () => "<" + element + ">" + source + "</" + element + ">");
}
await writeFile(htmlFile, html);
