/**
 * Motion studies in the document (ADR 0301 S1, S2): the commands, their refusals (the same rule the sweep uses), undo, and the file (v9).
 */
import { describe, expect, it } from 'vitest';
import {
  applyAssemblyCommand,
  ASSEMBLY_SCHEMA_VERSION,
  assemblyIdsInUse,
  CommandError,
  createEmptyAssembly,
  History,
  motionProblem,
  motionRangeProblem,
  mutateAssembly,
  parseAssembly,
  serializeAssembly,
  type AssemblyCommand,
  type AssemblyDoc,
  type Mate,
  type MotionStudy,
} from '../src';

const at = (x: number) => ({ position: [x, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] });
const plane = (component: string | null, name: string) => ({ component, ref: { kind: 'datum' as const, name } });

function jig(): AssemblyDoc {
  let doc = createEmptyAssembly();
  const cmds: AssemblyCommand[] = [
    { type: 'insertComponent', file: { id: 'file1', path: 'base.3dbx' }, component: { id: 'comp1', file: 'file1', instance: 1, fixed: true, placement: at(0) } },
    { type: 'insertComponent', file: { id: 'file2', path: 'slide.3dbx' }, component: { id: 'comp2', file: 'file2', instance: 1, fixed: false, placement: at(5) } },
    { type: 'insertMate', mate: { id: 'mate1', name: '距離1', type: 'distance', a: plane('comp1', 'plane:right'), b: plane('comp2', 'plane:right'), value: '5', min: '2', max: '40', suppressed: false } },
    { type: 'insertMate', mate: { id: 'mate2', name: '角度1', type: 'angle', a: plane('comp1', 'plane:front'), b: plane('comp2', 'plane:front'), value: '30', suppressed: false } },
    { type: 'insertMate', mate: { id: 'mate3', name: '重合1', type: 'coincident', a: plane('comp1', 'plane:top'), b: plane('comp2', 'plane:top'), suppressed: false } },
  ];
  for (const c of cmds) doc = applyAssemblyCommand(doc, c);
  return doc;
}

const study = (extra: Partial<MotionStudy> = {}): MotionStudy => ({ id: 'motion1', name: '運動1', driver: { kind: 'mate', mate: 'mate1' }, from: '5', to: '30', suppressed: false, ...extra });
const refusal = (doc: AssemblyDoc, cmd: AssemblyCommand) => {
  try {
    applyAssemblyCommand(doc, cmd);
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    return (e as Error).message;
  }
  throw new Error('not refused');
};

describe('motion study commands (ADR 0301 S1)', () => {
  it('inserts, replaces and deletes a study; its id is in use and never handed out again', () => {
    let doc = applyAssemblyCommand(jig(), { type: 'insertMotion', motion: study() });
    expect(doc.motions).toEqual([study()]);
    expect(assemblyIdsInUse(doc)).toContain('motion1');
    expect(doc.idCounters.motion).toBe(1);
    doc = applyAssemblyCommand(doc, { type: 'setMotion', motion: study({ name: '開合', to: '40', suppressed: true }) });
    expect(doc.motions![0]).toMatchObject({ name: '開合', to: '40', suppressed: true });
    doc = applyAssemblyCommand(doc, { type: 'deleteMotions', motionIds: ['motion1'] });
    expect(doc.motions).toBeUndefined();
    expect(doc.idCounters.motion).toBe(1);
  });

  it('is one undo step each, through History', () => {
    const h = new History<AssemblyDoc, AssemblyCommand>(jig(), mutateAssembly);
    h.execute({ type: 'insertMotion', motion: study() });
    h.execute({ type: 'setMotion', motion: study({ from: '10' }) });
    expect(h.doc.motions![0]!.from).toBe('10');
    h.undo();
    expect(h.doc.motions![0]!.from).toBe('5');
    h.undo();
    expect(h.doc.motions).toBeUndefined();
    h.redo();
    expect(h.doc.motions).toEqual([study()]);
  });

  it('refuses a study that could not run, saying why, and changes nothing', () => {
    const doc = jig();
    const insert = (s: MotionStudy): AssemblyCommand => ({ type: 'insertMotion', motion: s });
    expect(refusal(doc, insert(study({ name: '  ' })))).toMatch(/名稱/);
    expect(refusal(doc, insert(study({ id: 'mate1' })))).toMatch(/mate1/);
    expect(refusal(doc, insert(study({ driver: { kind: 'mate', mate: 'mate9' } })))).toMatch(/mate9/);
    expect(refusal(doc, insert(study({ driver: { kind: 'mate', mate: 'mate3' } })))).toMatch(/coincident/);
    expect(refusal(doc, insert(study({ from: '5', to: '5' })))).toMatch(/相同/);
    expect(refusal(doc, insert(study({ from: 'W + 1' })))).toBeTruthy(); // an unknown name does not read
    expect(refusal(doc, insert(study({ from: '30deg' })))).toBeTruthy(); // an angle is not a distance
    // outside the mate's limits (2 to 40): refused, never clamped
    expect(refusal(doc, insert(study({ from: '1', to: '30' })))).toMatch(/2 mm.*40 mm/);
    expect(refusal(doc, insert(study({ from: '5', to: '41' })))).toMatch(/2 mm.*40 mm/);
    // an angle driver stays 1° away from 0° and 180°
    const angle = (from: string, to: string) => insert(study({ driver: { kind: 'mate', mate: 'mate2' }, from, to }));
    expect(refusal(doc, angle('0', '90'))).toMatch(/1°.*179°/);
    expect(refusal(doc, angle('20', '180'))).toMatch(/1°.*179°/);
    expect(applyAssemblyCommand(doc, angle('20', '170')).motions![0]!.to).toBe('170');
    // a suppressed driving mate
    const off = applyAssemblyCommand(doc, { type: 'setMatesSuppressed', mateIds: ['mate1'], value: true });
    expect(refusal(off, insert(study()))).toMatch(/距離1/);
    // replacing or deleting a study that is not there
    expect(refusal(doc, { type: 'setMotion', motion: study() })).toMatch(/motion1/);
    expect(refusal(doc, { type: 'deleteMotions', motionIds: ['motion1'] })).toMatch(/motion1/);
  });

  it('keeps a study whose driving mate is deleted: it says the mate is missing (when run, or when checked)', () => {
    let doc = applyAssemblyCommand(jig(), { type: 'insertMotion', motion: study() });
    doc = applyAssemblyCommand(doc, { type: 'deleteMates', mateIds: ['mate1'] });
    expect(doc.motions).toEqual([study()]);
    expect(motionProblem(doc, doc.motions![0]!)).toMatch(/mate1/);
  });

  it('the range rule in internal units: refused values, never moved', () => {
    expect(motionRangeProblem('distance', 0, 10)).toBeNull();
    expect(motionRangeProblem('distance', Number.NaN, 10)).toBeTruthy();
    expect(motionRangeProblem('distance', 10, Number.NEGATIVE_INFINITY)).toBeTruthy();
    expect(motionRangeProblem('distance', -0.001, 10)).toBeTruthy();
    expect(motionRangeProblem('angle', Math.PI / 180, Math.PI - Math.PI / 180)).toBeNull();
    expect(motionRangeProblem('angle', Math.PI / 180 - 1e-9, 1)).toBeTruthy();
    expect(motionRangeProblem('distance', 2, 40, 2, 40)).toBeNull();
    expect(motionRangeProblem('distance', 2, 40.000001, 2, 40)).toBeTruthy();
    expect(motionRangeProblem('coincident' as Mate['type'], 1, 2)).toBeTruthy();
  });
});

describe('motion studies in the file (v9)', () => {
  it('are written and read back unchanged; the counters cover their ids', () => {
    const doc = applyAssemblyCommand(jig(), { type: 'insertMotion', motion: study() });
    const text = serializeAssembly(doc);
    expect(parseAssembly(text)).toEqual(doc);
    const raw = JSON.parse(text);
    delete raw.idCounters;
    expect(parseAssembly(JSON.stringify(raw)).idCounters.motion).toBe(1);
  });

  it('the version that writes them is at least 9, the one they came in', () => {
    expect(ASSEMBLY_SCHEMA_VERSION).toBeGreaterThanOrEqual(9);
    expect(jig().schemaVersion).toBe(ASSEMBLY_SCHEMA_VERSION);
  });

  it('a version-8 file opens with no studies; nothing else in it changes', () => {
    const doc = jig();
    const raw = JSON.parse(serializeAssembly(doc));
    raw.schemaVersion = 8;
    const read = parseAssembly(JSON.stringify(raw));
    expect(read.motions).toBeUndefined();
    expect(read).toEqual({ ...doc, schemaVersion: ASSEMBLY_SCHEMA_VERSION });
  });
});

describe('a study driven by a turn about an axis (ADR 0301 S2)', () => {
  // the axis and its reference direction on the base, the direction that turns on the slide; any number of turns, in degrees
  const turn = (extra: Partial<Extract<MotionStudy['driver'], { kind: 'turn' }>> = {}): MotionStudy['driver'] => ({
    kind: 'turn',
    axis: { component: 'comp1', ref: { kind: 'edge', name: 'extrude1:edge1' } },
    a: plane('comp1', 'plane:right'),
    b: plane('comp2', 'plane:right'),
    ...extra,
  });
  it('is inserted, written and read back with its elements; undo takes it out', () => {
    const h = new History<AssemblyDoc, AssemblyCommand>(jig(), mutateAssembly);
    h.execute({ type: 'insertMotion', motion: study({ driver: turn(), from: '-90', to: '720' }) });
    const doc = h.doc;
    expect(doc.motions![0]!.driver).toEqual(turn());
    expect(parseAssembly(serializeAssembly(doc))).toEqual(doc);
    h.undo();
    expect(h.doc.motions).toBeUndefined();
  });
  it('refuses the axis and its reference direction on different components, the turning direction on theirs, a component not there', () => {
    const doc = jig();
    const insert = (driver: MotionStudy['driver']) => refusal(doc, { type: 'insertMotion', motion: study({ driver, from: '0', to: '360' }) });
    // the reference on the slide, the turning direction on the base: only the axis's side differs from the reference's
    expect(insert(turn({ a: plane('comp2', 'plane:right'), b: plane('comp1', 'plane:front') }))).toMatch(/same component|同一個零組件/);
    expect(insert(turn({ b: plane('comp1', 'plane:front') }))).toMatch(/another component|另一個零組件/);
    expect(insert(turn({ b: plane('comp9', 'plane:front') }))).toMatch(/comp9/);
    // the assembly itself may hold the axis and its reference (both of it), turning a component
    expect(() => applyAssemblyCommand(doc, { type: 'insertMotion', motion: study({ driver: turn({ axis: { component: null, ref: { kind: 'datum', name: 'plane:top' } }, a: plane(null, 'plane:right') }), from: '0', to: '360' }) })).not.toThrow();
  });
  it('the range rule: equal ends, non-numbers, more than 100 turns refused; no limit on sign or on turns up to 100', () => {
    const doc = jig();
    const insert = (from: string, to: string) => refusal(doc, { type: 'insertMotion', motion: study({ driver: turn(), from, to }) });
    expect(insert('30', '30')).toBeTruthy();
    expect(insert('x', '30')).toBeTruthy();
    expect(insert('0', '36000.001')).toMatch(/100/);
    expect(motionRangeProblem('turn', -Math.PI * 100, Math.PI * 100)).toBeNull();
    expect(motionRangeProblem('turn', 0, Number.NaN)).not.toBeNull();
    expect(motionProblem(doc, study({ driver: turn(), from: '-18000', to: '18000' }))).toBeNull();
  });
  it('a study whose turn is on a component that was deleted is kept, and says so when checked', () => {
    let doc = applyAssemblyCommand(jig(), { type: 'insertMotion', motion: study({ driver: turn(), from: '0', to: '90' }) });
    doc = applyAssemblyCommand(doc, { type: 'deleteComponents', componentIds: ['comp2'] });
    expect(doc.motions).toHaveLength(1);
    expect(motionProblem(doc, doc.motions![0]!)).toMatch(/comp2/);
  });
});
