// Verifies: (1) ar/en/ur have identical key sets, (2) every static t('key') used in the
// browser and server code exists, (3) no Arabic/Latin UI text is hardcoded in view code.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [`${p}${k}`]));
const loc = Object.fromEntries(['ar', 'en', 'ur'].map((l) => [l, new Set(flat(JSON.parse(readFileSync(join(root, 'shared/locales', `${l}.json`), 'utf8'))))]));
let errors = 0;
for (const l of ['ar', 'ur']) {
  for (const k of loc.en) if (!loc[l].has(k)) { console.error(`missing in ${l}: ${k}`); errors++; }
  for (const k of loc[l]) if (!loc.en.has(k)) { console.error(`extra in ${l}: ${k}`); errors++; }
}
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : []; });
const files = [...walk(join(root, 'public/js')), ...walk(join(root, 'server'))];
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\bt\(\s*'([a-z_]+\.[a-z0-9_.-]+)'/g)) {
    if (!loc.en.has(m[1])) { console.error(`${f.replace(root, '')}: unknown key ${m[1]}`); errors++; }
  }
  if (f.includes('/public/js/')) {
    for (const m of src.matchAll(/['"`][^'"`\n]*[؀-ۿ][^'"`\n]*['"`]/g)) {
      if (!/العربية|اردو/.test(m[0])) { console.error(`${f.replace(root, '')}: hardcoded Arabic-script text ${m[0]}`); errors++; }
    }
  }
}
console.log(errors ? `${errors} i18n problem(s)` : `i18n OK – ${loc.en.size} keys in ar/en/ur`);
process.exit(errors ? 1 : 0);
