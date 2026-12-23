const r = require('../../node_modules/libcascade/dist/api-reference.json');
let agree = 0, dis = 0; const ex = [];
for (const m of r.modules) for (const t of m.toolkits) for (const p of t.packages) for (const c of p.classes) for (const k of ['staticMethods', 'instanceMethods', 'constructors']) {
  const by = new Map(); for (const x of (c[k] || [])) { if (!by.has(x.name)) by.set(x.name, []); by.get(x.name).push(x); }
  for (const xs of by.values()) for (const x of xs) {
    const rt = x.returnType || ''; const ps = x.parameters || [];
    const outs = ps.filter((q) => (q.type === 'number' || q.type === 'boolean') && new RegExp(`\\b${q.name}:`).test(rt));
    if (!outs.length) continue;
    const n = ps.length; let tail = n; while (tail > 0 && outs.includes(ps[tail - 1])) tail--;
    if (tail === n) continue;
    const clash = xs.some((y) => y !== x && (y.parameters || []).length >= tail && (y.parameters || []).length < n);
    const actual = !!ps[n - 1].optional;
    if (!clash === actual) agree++; else { dis++; if (ex.length < 10) ex.push(`${c.name}.${x.name}${x.signature.slice(0, 100)} | other arities ${xs.filter((y) => y !== x).map((y) => (y.parameters || []).length).join(',')}`); }
  }
}
console.log('agree', agree, 'disagree', dis); console.log(ex.join('\n'));
