/**
 * Names the OCCT objects a calculation makes and never deletes, with the line of the kernel that made each. It says where to look, not that nothing is kept: whether the heap grows is measured on the heap
 * (AGENTS.md §3.1, `kept-heap.test.ts`). Every class of the module is wrapped, for the rest of the process: use it in a test file of its own.
 */
import type { Kernel } from '@3db/kernel';

type Any = any;
const SKIP = new Set(['length', 'name', 'prototype', 'arguments', 'caller', 'constructor']);

export function watchUndeleted(kernel: Kernel): { made(): number; left(): string[]; forget(): void } {
  Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 12);
  const oc = kernel.oc as Any;
  const live = new Map<object, string>();
  let made = 0;
  const place = () => (new Error().stack ?? '').split('\n').filter((l) => /packages[\\/]kernel[\\/]src/.test(l)).slice(0, 2).map((l) => l.replace(/^.*[\\/]src[\\/]/, '').replace(/\)$/, '')).join(' < ');
  const add = (o: Any, what: string) => {
    if (!o || typeof o !== 'object' || typeof o.delete !== 'function' || live.has(o)) return;
    made++;
    live.set(o, `${what} at ${place()}`);
  };
  // some calls hand back a plain object holding what they made
  const note = (r: Any, what: string) => {
    if (r && typeof r === 'object') {
      if (typeof r.delete === 'function') add(r, what);
      else if (!Array.isArray(r) && !ArrayBuffer.isView(r)) for (const v of Object.values(r)) add(v, what);
    }
    return r;
  };
  // embind keeps its overload tables on the functions themselves
  const like = (to: Any, from: Any) => {
    for (const k of Object.getOwnPropertyNames(from)) if (!SKIP.has(k)) to[k] = from[k];
    return to;
  };
  const seen = new Set<object>();
  for (const name of Object.keys(oc)) {
    const C = oc[name];
    if (typeof C !== 'function' || !C.prototype) continue;
    for (const k of Object.getOwnPropertyNames(C)) {
      const f = C[k];
      if (SKIP.has(k) || typeof f !== 'function') continue;
      C[k] = like(function (this: Any, ...a: Any[]) { return note(f.apply(this, a), `${name}.${k}`); }, f);
    }
    for (let p = C.prototype; p && p !== Object.prototype && !seen.has(p); p = Object.getPrototypeOf(p)) {
      seen.add(p);
      for (const k of Object.getOwnPropertyNames(p)) {
        const d = Object.getOwnPropertyDescriptor(p, k)!;
        const f = d.value;
        if (typeof f !== 'function' || ['constructor', 'isDeleted', 'deleteLater', 'clone', 'isAliasOf'].includes(k)) continue;
        const value = k === 'delete' ? function (this: Any) { live.delete(this); return f.call(this); } : like(function (this: Any, ...a: Any[]) { return note(f.apply(this, a), `${name}.${k}`); }, f);
        Object.defineProperty(p, k, { ...d, value });
      }
    }
    oc[name] = new Proxy(C, { construct: (T: Any, a: Any[], N: Any): Any => { const o = Reflect.construct(T, a, N === oc[name] ? T : N); add(o, `new ${name}`); return o; } });
  }
  return { made: () => made, left: () => [...live.values()], forget: () => { live.clear(); made = 0; } };
}
