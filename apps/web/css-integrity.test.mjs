// Lives outside src/ so the browser type-check (tsc -b) does not need Node typings.
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import postcss from 'postcss';
/** Unbalanced blocks silently disable every rule after them, so check braces in the shipped stylesheets. */
const strip=css=>css.replace(/\/\*[\s\S]*?\*\//g,'').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,'""');
const read=name=>readFileSync(new URL(`./src/${name}`,import.meta.url),'utf8');
const balance=css=>{let depth=0;for(const ch of strip(css)){if(ch==='{')depth++;if(ch==='}')depth--;if(depth<0)return -1;}return depth;};
for(const name of ['buzhoushan-theme.css','workbench-panels.css']){
 it(`${name} is non-empty with balanced braces`,()=>{
  const css=read(name);expect(css.length).toBeGreaterThan(1000);expect(balance(css)).toBe(0);
 });
}
it('the screensaver canvas rule is top level, not nested in a media query',()=>{
 const css=read('buzhoushan-theme.css'),rule=css.indexOf('.buzhou-saver__canvas {');
 expect(rule).toBeGreaterThan(-1);expect(balance(css.slice(0,rule))).toBe(0);
});
it('detects the unclosed block that shipped in 0196643',()=>{
 expect(balance('@media (x) { .a { color:red; }\n.b { color:blue; }')).toBe(1);
});

it('every top-bar broadcast button shares the 30px control height of the voice and language controls',()=>{
 const css=read('buzhoushan-theme.css').replace(/\s+/g,' ');
 const rule=(selector)=>{const i=css.indexOf(selector);return i<0?'':css.slice(i,css.indexOf('}',i));};
 for(const sel of ['.topbar-actions .buzhou-focus-toggle {','.topbar-actions > .panel-voice-launcher > .button {','.topbar-actions > .language-switcher select {','.topbar-actions > .icon-button {']){
  expect(rule(sel),sel).toMatch(/(^|[^-])height:\s*30px/);
 }
 expect(rule('.topbar-actions .buzhou-broadcast-toggle--icon {')).toMatch(/width:\s*30px/);
});

it('the screensaver settings keep checkboxes inline and sliders unframed instead of inheriting the full-width text input style',()=>{
 const css=read('workbench-panels.css').replace(/\s+/g,' ');
 expect(css).toMatch(/\.buzhou-broadcast-editor input\[type="checkbox"\] \{[^}]*width:\s*auto/);
 expect(css).toMatch(/\.buzhou-broadcast-editor label:has\(> input\[type="checkbox"\]\) \{[^}]*display:\s*flex/);
 expect(css).toMatch(/\.buzhou-broadcast-editor input\[type="range"\] \{[^}]*border:\s*0/);
});

it('the global search trigger has its desktop layout and compact mobile shortcut before the dialog loads', () => {
  // These two shared sheets load before the workbench mounts, including on a cold visit.
  const files = ['workspace-base.css', 'workspace-details.css'].flatMap(entry =>
    [...read(entry).matchAll(/@import "\.\/(.+?\.css)";/g)].map(match => match[1])
  );
  const css = postcss.parse(files.map(read).join('\n'));
  const trigger = css.nodes.find(rule => rule.type === 'rule' && rule.selectors.includes('.global-search-trigger'));
  expect(trigger?.nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ prop: 'display', value: 'inline-flex' }),
  ]));
  const hiddenOnMobile = new Set();
  css.walkAtRules('media', media => {
    if (!/^\(max-width:\s*700px\)$/.test(media.params)) return;
    media.walkRules(rule => {
      if (rule.nodes.some(decl => decl.prop === 'display' && decl.value === 'none')) {
        for (const selector of rule.selectors) hiddenOnMobile.add(selector);
      }
    });
  });
  for (const tag of ['span', 'kbd']) {
    expect([...hiddenOnMobile].some(selector => selector.includes('.global-search-trigger') && selector.endsWith(' ' + tag)), tag).toBe(true);
  }
  expect(css.nodes.some(rule => rule.type === 'rule' && rule.selectors.includes('dialog.global-session-search'))).toBe(false);
});

it('shared workspace sheets style the lazy markdown fallback before markdown-message.css loads', () => {
  const files = ['workspace-base.css', 'workspace-details.css'].flatMap(entry =>
    [...read(entry).matchAll(/@import "\.\/(.+?\.css)";/g)].map(match => match[1])
  );
  const css = postcss.parse(files.map(read).join('\n'));
  const message = css.nodes.find(rule => rule.type === 'rule' && rule.selectors.includes('.message-markdown'));
  const fallback = css.nodes.find(rule => rule.type === 'rule' && rule.selectors.includes('.message-markdown__fallback'));
  expect(message?.nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ prop: 'line-height', value: '1.75' }),
    expect.objectContaining({ prop: 'overflow-wrap', value: 'anywhere' }),
  ]));
  expect(fallback?.nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ prop: 'white-space', value: 'pre-wrap' }),
  ]));
});
