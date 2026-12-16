// Style-level guarantees for the refined UI details; reads sheets directly because jsdom drops CSS imports.
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const dir = new URL('./src/', import.meta.url);
const sheets = [...readdirSync(dir), ...readdirSync(new URL('./components/', dir)).map(n => `components/${n}`)].filter(n => n.endsWith('.css'));
const read = n => readFileSync(new URL(n, dir), 'utf8');
const refined = read('refined.css');
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

it('no stylesheet uses pure black', () => {
  for (const name of sheets) {
    const css = strip(read(name));
    expect(css, name).not.toMatch(/#000(?:000)?(?![0-9a-f])/i);
    expect(css, name).not.toMatch(/rgba?\(\s*0\s*[, ]\s*0\s*[, ]\s*0\s*[,/)]/);
  }
});
it('font weights go through variables so dark themes can thin them', () => {
  for (const name of sheets.filter(n => n !== 'refined.css')) expect(strip(read(name)), name).not.toMatch(/font-weight:\s*(?:[1-9]\d\d|normal|bold)\s*[;}]/);
  const light = Object.fromEntries([...refined.slice(0, refined.indexOf(':root:is(')).matchAll(/--fw-(\w+):\s*(\d+)/g)].map(m => [m[1], +m[2]]));
  const darkBlock = refined.slice(refined.indexOf(':root:is('), refined.indexOf('/* ---- 1.'));
  const dark = Object.fromEntries([...darkBlock.matchAll(/--fw-(\w+):\s*(\d+)/g)].map(m => [m[1], +m[2]]));
  for (const k of ['regular', 'medium', 'semibold', 'bold']) expect(dark[k], k).toBeLessThan(light[k]);
  expect(dark.regular).not.toBe(light.regular);
});
it('numbers are locked to tabular width and last words are protected', () => {
  expect(refined).toMatch(/font-variant-numeric:\s*tabular-nums/);
  expect(refined).toMatch(/text-wrap:\s*pretty/);
  expect(refined).toMatch(/grid-template-rows:\s*0fr[\s\S]*1fr/);
});
it('inputs gain a deeper inset shadow on focus instead of a bright ring', () => {
  const focus = refined.match(/:is\(:focus, :focus-within, :focus-visible\)\s*\{([^}]*)\}/)[1];
  expect(focus).toMatch(/outline:\s*none/);
  expect(focus).toMatch(/box-shadow:\s*var\(--inset-focus\)/);
});
it('layer steps stay between 1% and 3% and drag has no easing', () => {
  const steps = [...refined.matchAll(/--layer-(\d):[^;]*var\(--ink\)\s*([\d.]+)%/g)].map(m => +m[2]);
  expect(steps).toEqual([3, 6, 9]);
  expect(refined).toMatch(/\[data-dragging\][^{]*\{\s*transition-property:\s*none/);
  expect(refined).not.toMatch(/translate\s+var\(--dur-snap\)/);
  expect(refined).toMatch(/--ease-snap:\s*cubic-bezier\(\.2,\s*0,\s*0,\s*1\)/);
  expect(refined).toMatch(/--ease-spring:\s*cubic-bezier\(\.34,\s*1\.56/);
});
it('finished ink characters drop their filter and wide screens keep the full-width layout', () => {
  expect(refined).toMatch(/animation:\s*ink-bleed[^;]*backwards/);
  expect(refined).not.toMatch(/min\(100%,\s*66rem\)/);
  expect(refined).not.toMatch(/scrollbar-gutter/);
});
