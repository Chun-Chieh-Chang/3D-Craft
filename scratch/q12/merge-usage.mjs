// Q12: merge the per-file usage records of a whole run into one (counts summed) and list per file what it touched.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
const dir = process.argv[2] ?? 'scratch/q12/usage-all';
const all = {};
const perFile = {};
for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const u = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  perFile[f.replace(/\.json$/, '').replace(/__/g, '/')] = Object.keys(u).length;
  for (const [k, n] of Object.entries(u)) all[k] = (all[k] ?? 0) + n;
}
writeFileSync('scratch/q12/oc-usage-all.json', JSON.stringify(Object.fromEntries(Object.entries(all).sort()), null, 1));
writeFileSync('scratch/q12/usage-per-file.json', JSON.stringify(perFile, null, 1));
const cls = new Set(Object.keys(all).map((k) => k.match(/^(?:new |oc\.)?(\w+)/)[1]));
console.log(`files ${Object.keys(perFile).length}, signatures ${Object.keys(all).length}, classes ${cls.size}, calls ${Object.values(all).reduce((a, b) => a + b, 0)}`);
