// Build the small sign-in resources from the same dictionaries and styles as
// the workbench, including every theme/language available before sign-in.
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
const src = new URL('../src/', import.meta.url);
const read = name => readFileSync(new URL(name, src), 'utf8');
const loginComponents = ['LoginPage','EmailLoginForm','PasswordLoginForm','ThemeSwitcher','UpdatePrompt'];
const locales = ['en','de','es','fr','it','ja','ko','nl','pt-BR','zh-TW'];
const loginClass = /^(?:login(?:[-_].*)?|language-(?:control|switcher).*|theme-(?:glyph|emblem|switcher).*|button(?:--.*)?|form-error|subtle|spin|theme-switching)$/;

export function loginAssets() {
  return {
    name: 'login-assets',
    resolveId(id) {
      if (id.startsWith('virtual:login-')) return '\0' + id;
    },
    load(id) {
      if (id === '\0virtual:login-locales') {
        return 'export default {' + locales.map(lang => JSON.stringify(lang) + ':()=>import(' + JSON.stringify('virtual:login-dictionary-' + lang) + ').then(m=>m.default)').join(',') + '}';
      }
      if (id.startsWith('\0virtual:login-dictionary-')) {
        const lang = id.slice('\0virtual:login-dictionary-'.length);
        const catalog = JSON.parse(read('i18n/' + lang + '.json'));
        const source = [...loginComponents.map(name => read('components/' + name + '.tsx')),read('i18n/index.ts'),read('main.tsx')].join('\n');
        return 'export default ' + JSON.stringify(Object.fromEntries(Object.entries(catalog).filter(([key]) => source.includes(key))));
      }
      if (id !== '\0virtual:login-base.css') return;
      const sheets = [...read('workspace-styles.ts').matchAll(/^import \w+ from "\.\/(.+\.css)\?url";/gm)].map(match => match[1]);
      const imports = sheets.flatMap(name => {
        if (!name.startsWith('workspace-')) return [name];
        return [...read(name).matchAll(/@import "\.\/(.+\.css)";/g)].map(match => match[1]);
      });
      imports.push('login-page.css');
      const rules = imports.map(name => {
        const css = postcss.parse(read(name));
        css.walkAtRules(at => {
          if (at.name === 'keyframes' && at.params === 'spin') return;
          if (!['supports','media','layer','container','starting-style'].includes(at.name)) at.remove();
        });
        css.walkRules(rule => {
          const selectors = rule.selectors.filter(selector => {
            const classes = [...selector.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
            return classes.every(c => loginClass.test(c));
          });
          if (selectors.length) rule.selectors = selectors;
          else rule.remove();
        });
        return css.toString();
      });
      return rules.join('\n');
    },
  };
}
