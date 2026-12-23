/**
 * Q12 probe: which OCCT classes, constructors and methods a test file reaches, with the shape of each call's arguments
 * (i = integer number, f = other number, b, s, or the embind class name). Patches every embind class of the instance that
 * Kernel.load returns, before the test sees it. Writes OUT (default scratch/q12/oc-usage.json) after the file.
 */
import { writeFileSync } from 'node:fs';
import { afterAll, expect } from 'vitest';
import { Kernel } from '@3db/kernel';

const used = new Map<string, number>();
const hit = (k: string) => used.set(k, (used.get(k) ?? 0) + 1);
const sig = (args: unknown[]) =>
  args
    .map((a) =>
      typeof a === 'number' ? (Number.isInteger(a) ? 'i' : 'f') : typeof a === 'boolean' ? 'b' : typeof a === 'string' ? 's' : a === null || a === undefined ? 'u' : typeof a === 'object' ? ((a as object).constructor?.name ?? 'o') : typeof a,
    )
    .join(',');

let patched = false;
const load = Kernel.load.bind(Kernel);
(Kernel as unknown as { load: typeof Kernel.load }).load = async (options) => {
  const kernel = await load(options);
  const oc = kernel.oc as unknown as Record<string, unknown>;
  if (!patched) {
    patched = true;
    for (const name of Object.keys(oc)) {
      const cls = oc[name] as { prototype?: object } & Record<string, unknown>;
      if (typeof cls !== 'function' || !cls.prototype) continue;
      const proto = cls.prototype as Record<string, unknown>;
      for (const m of Object.getOwnPropertyNames(proto)) {
        if (m === 'constructor' || m === 'delete' || m === 'isDeleted' || m === 'clone' || m === 'isAliasOf' || m === 'deleteLater') continue;
        const d = Object.getOwnPropertyDescriptor(proto, m);
        if (d && d.get && d.configurable) {
          const g = d.get;
          let seen = false;
          Object.defineProperty(proto, m, { ...d, get(this: unknown) { if (!seen) { seen = true; hit(`${name}#${m}`); } return g.call(this); } });
          continue;
        }
        if (!d || typeof d.value !== 'function' || !d.writable) continue;
        const f = d.value as (...a: unknown[]) => unknown;
        // embind's overload dispatcher looks up `proto[m].overloadTable` at call time: the wrapper must carry it
        // each argument count is recorded with the first call's argument shapes only: recording every call made the heavy files 5-10x slower
        const seen = new Uint8Array(32);
        proto[m] = Object.assign(function (this: unknown, ...a: unknown[]) { if (!seen[a.length]) { seen[a.length] = 1; hit(`${name}.${m}(${sig(a)})`); } return f.apply(this, a); }, f);
      }
      for (const m of Object.getOwnPropertyNames(cls)) {
        if (['length', 'name', 'prototype', 'argCount', 'caller', 'arguments'].includes(m)) continue;
        const d = Object.getOwnPropertyDescriptor(cls, m);
        if (!d || typeof d.value !== 'function' || !d.writable) continue;
        const f = d.value as (...a: unknown[]) => unknown;
        const seen = new Uint8Array(32);
        cls[m] = Object.assign((...a: unknown[]) => { if (!seen[a.length]) { seen[a.length] = 1; hit(`${name}::${m}(${sig(a)})`); } return f(...a); }, f);
      }
    }
  }
  const wrapped = new Map<string, unknown>();
  const proxy = new Proxy(oc, {
    get(t, p) {
      const v = Reflect.get(t, p);
      if (typeof p !== 'string' || typeof v !== 'function' || !(v as { prototype?: object }).prototype) {
        if (typeof p === 'string' && !wrapped.has(p)) { wrapped.set(p, v); hit(`oc.${p}`); }
        return v;
      }
      let w = wrapped.get(p);
      if (!w) {
        const seen = new Uint8Array(32);
        w = new Proxy(v as object, {
          construct(target, args, nt) {
            if (!seen[args.length]) { seen[args.length] = 1; hit(`new ${p}(${sig(args)})`); }
            return Reflect.construct(target as new (...a: unknown[]) => object, args, nt === undefined ? target : (target as object));
          },
        });
        wrapped.set(p, w);
      }
      return w;
    },
  });
  (kernel as unknown as { oc: unknown }).oc = proxy;
  return kernel;
};

afterAll(() => {
  if (!used.size) return;
  // one file per test file when a whole run is recorded (Q12_DIR), else one file
  const dir = process.env.Q12_DIR;
  const testPath = (expect.getState().testPath ?? 'unknown').replace(/\\/g, '/');
  const out = dir ? `${dir}/${testPath.replace(/^.*?\/(tests|packages|apps)\//, '$1/').replace(/[\/:]/g, '__')}.json` : (process.env.Q12_OUT ?? 'scratch/q12/oc-usage.json');
  writeFileSync(out, JSON.stringify(Object.fromEntries([...used].sort()), null, 1));
});
