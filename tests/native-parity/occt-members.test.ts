/**
 * The native binding (ADR 1006) offers only the OCCT members in occt-members.json. A kernel call that is not in it works on WASM and fails on native
 * as "is not a constructor" or "is not a function", and only when that line runs. This reads the source instead of waiting for the line.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, without types
import { BY_HAND, gaps, kernelCalls, readList } from '../../scripts/occt-members.mjs';

type Call = { cls: string | null; kind: string; name: string; argc: number; at: string };
type Found = { calls: Call[]; names: Map<string, string>; unread: string[] };

/** Calls the list must not have, each written another way: proof that the reading sees them. In memory only. */
const PROBE = `
import type { OC } from './occt';
import type { TopoDS_Shape } from 'libcascade/single/init';
export function typed(oc: OC, s: TopoDS_Shape) { const d = new oc.BRepPrimAPI_MakeWedge(1, 2, 3, 4); const t = new oc.gp_Trsf(); t.Power(2); oc.BRepTools.RemoveUnusedPCurves(s); s.EmptyCopy(); return d; }
export function untyped(oc: any) { return new oc.gp_Parab(1, 2); }
export function loose(x: any, o: any) { new o.gp_Hypr(); return x.SquareDistance(x); }
export function hidden(oc: OC, k: 'gp_Pnt') { const P = oc.gp_Pnt; const q = new P(1, 2, 3); const f = q.Distance; const { gp_Dir } = oc; return [new oc[k](1, 2, 3), f, gp_Dir]; }
`;
const list = JSON.parse(readFileSync('tests/native-parity/occt-members.json', 'utf8')) as { members: string[] };
let found: Found;
let missing: Map<string, string>;
const inProbe = (at: string) => at.startsWith('zz-probe.ts:');

describe('the OCCT members the native binding offers', () => {
  beforeAll(async () => {
    found = (await kernelCalls({ 'zz-probe.ts': PROBE })) as Found;
    missing = gaps(found, list.members) as Map<string, string>;
  }, 60_000);

  it('cover every call in packages/kernel/src', () => {
    expect(found.calls.length).toBeGreaterThan(3000);
    const own = [...missing].filter(([, at]) => !inProbe(at)).map(([k, at]) => `${k} (${at})`);
    expect(own, 'run: node scripts/occt-members.mjs --write, then rebuild the binding (scratch/route-speed/setup.mjs)').toEqual([]);
  });

  it('are all found: nothing in the source is written in a way the reading cannot follow', () => {
    // each of these was read by hand: the constructor takes the three numbers of a vector, the other two only ask whether the member exists
    expect(found.unread.filter((u) => !inProbe(u)).map((u) => u.replace(/^(\S+?):\d+ /, '$1 ')).sort()).toEqual([
      'cavity.ts Poly_Triangulation.Deflection passed on',
      'exactRound.ts oc.Standard_Type used as a value',
      'kernel.ts new gp_Vec(…)',
    ]);
    const { m } = readList(list.members) as { m: Map<string, Set<number>> };
    expect(m.get('gp_Vec|new|gp_Vec')?.has(3)).toBe(true);
    expect(m.get('Poly_Triangulation|inst|Deflection')?.has(0)).toBe(true);
  });

  it('would be reported if one were left out', () => {
    const keys = [...missing].filter(([, at]) => inProbe(at)).map(([k]) => k);
    for (const k of ['new BRepPrimAPI_MakeWedge(?,?,?,?)', 'gp_Trsf.Power(?)', 'BRepTools::RemoveUnusedPCurves(?)', 'TopoDS_Shape.EmptyCopy()', 'new gp_Parab(?,?)', 'new gp_Hypr()', 'gp_Pnt.SquareDistance(?)']) expect(keys).toContain(k);
    const unread = found.unread.filter(inProbe).join('\n');
    for (const u of ['oc.gp_Pnt used as a value', 'gp_Pnt.Distance passed on', 'takes members of oc apart', 'oc[k]']) expect(unread).toContain(u);
    // a member taken out of the list is missed
    const without = gaps(found, list.members.filter((k) => !k.startsWith('new TopoDS_Shape('))) as Map<string, string>;
    expect([...without.keys()]).toContain('new TopoDS_Shape()');
  });

  it('include the hand-written ones of the native wrapper', () => {
    const wrapper = readFileSync('scratch/route-speed/native-oc.ts', 'utf8');
    for (const [name, members] of Object.entries(BY_HAND as Record<string, string[]>)) {
      const body = new RegExp(`oc\\.${name} = \\{([\\s\\S]*?)\\n  \\};`).exec(wrapper)?.[1] ?? '';
      for (const m of members) expect(body, `${name}.${m}`).toMatch(new RegExp(`\\b${m}:`));
    }
  });
});
