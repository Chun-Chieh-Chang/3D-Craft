import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyCommand,
  createEmptyPart,
  DocHistory,
  IdAllocator,
  idsInUse,
  parsePart,
  SCHEMA_VERSION,
  serializePart,
  sketchError,
  type PartDoc,
  type SketchFeature,
} from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import {
  applyTransform,
  deleteSketchPatternCopies,
  dissolveSketchPatternGroup,
  editSketchPatternGroup,
  patternEntities,
  patternSlots,
  patternTransforms,
  unlinkSketchPatternInstance,
  type PatternSpec,
} from '@3db/sketch/ops';

let solver: PlaneGcsSolver;
beforeAll(async () => {
  solver = await PlaneGcsSolver.create();
});

const sketchOf = (doc: PartDoc, id = 's'): SketchFeature =>
  doc.features.find((f) => f.id === id) as SketchFeature;

const alloc = (doc: PartDoc) => new IdAllocator(doc.idCounters, new Set(idsInUse(doc)));

function circleSeedDoc(cx = 2, cy = 3, r = 2): PartDoc {
  const s: SketchFeature = {
    id: 's',
    type: 'sketch',
    name: 's',
    suppressed: false,
    plane: { kind: 'datum', name: 'plane:front' },
    entities: [
      { id: 'c_p', type: 'point', x: cx, y: cy },
      { id: 'c1', type: 'circle', center: 'c_p', radius: r },
    ],
    constraints: [
      { id: 'fix_p', type: 'fix', point: 'c_p' },
      { id: 'rad_c1', type: 'radius', circle: 'c1', value: String(r) },
    ],
  };
  return applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: s });
}

function compositeArcSeedDoc(): PartDoc {
  const s: SketchFeature = {
    id: 's',
    type: 'sketch',
    name: 's',
    suppressed: false,
    plane: { kind: 'datum', name: 'plane:front' },
    entities: [
      { id: 'pc', type: 'point', x: 10, y: 0 },
      { id: 'ps', type: 'point', x: 13, y: 0 },
      { id: 'pe', type: 'point', x: 10, y: 3 },
      { id: 'a1', type: 'arc', center: 'pc', start: 'ps', end: 'pe' },
      { id: 'l1', type: 'line', p1: 'ps', p2: 'pe' },
    ],
    constraints: [
      { id: 'f_pc', type: 'fix', point: 'pc' },
      { id: 'f_ps', type: 'fix', point: 'ps' },
      { id: 'v_pe', type: 'vertical', a: 'pc', b: 'pe' },
    ],
  };
  return applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: s });
}

describe('Linked sketch pattern post-creation editing (ADR 0273)', () => {
  it('edits linear 1D/2D group spacing and counts while preserving surviving copy IDs and seed associativity', () => {
    let doc = circleSeedDoc(2, 3, 2);
    const created = patternEntities(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), ['c1'], {
      kind: 'linear',
      step: [10, 0],
      count: 3,
    }, false, true);
    expect('edit' in created).toBe(true);
    if ('error' in created) throw new Error(created.error);

    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...created.edit });
    let s = sketchOf(doc);
    expect(s.patterns).toHaveLength(1);
    const gid = s.patterns![0]!.id;
    const slot1EntitiesBefore = [...s.patterns![0]!.instances.find((i) => i.slot[0] === 1 && i.slot[1] === 0)!.entities];
    const slot2EntitiesBefore = [...s.patterns![0]!.instances.find((i) => i.slot[0] === 2 && i.slot[1] === 0)!.entities];

    // Edit: change spacing to [12, 4], expand to count=5 and enable 2nd direction [0, 8] count=1 (total 11 copies)
    const edited2D = editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), gid, {
      kind: 'linear',
      step: [12, 4],
      count: 5,
      second: { step: [0, 8], count: 1 },
    });
    expect('edit' in edited2D).toBe(true);
    if ('error' in edited2D) throw new Error(edited2D.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...edited2D.edit });
    s = sketchOf(doc);
    expect(s.entities.filter((e) => e.type === 'circle')).toHaveLength(12);
    expect(s.patterns![0]!.instances).toHaveLength(11);

    // Surviving slot [1,0] & [2,0] preserved exact copy entity IDs
    expect(s.patterns![0]!.instances.find((i) => i.slot[0] === 1 && i.slot[1] === 0)!.entities).toEqual(slot1EntitiesBefore);
    expect(s.patterns![0]!.instances.find((i) => i.slot[0] === 2 && i.slot[1] === 0)!.entities).toEqual(slot2EntitiesBefore);

    let solved = solver.solve(s);
    expect(solved.status).toBe('fully');

    // Shrink back: disable 2nd direction, reduce count to 2
    const shrunk = editSketchPatternGroup(s, solved.geometry, alloc(doc), gid, {
      kind: 'linear',
      step: [15, -2],
      count: 2,
    });
    expect('edit' in shrunk).toBe(true);
    if ('error' in shrunk) throw new Error(shrunk.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...shrunk.edit });
    s = sketchOf(doc);
    expect(s.entities.filter((e) => e.type === 'circle')).toHaveLength(3);
    expect(s.patterns![0]!.instances).toHaveLength(2);
    expect(s.patterns![0]!.instances.find((i) => i.slot[0] === 1 && i.slot[1] === 0)!.entities).toEqual(slot1EntitiesBefore);

    // Move seed & resize radius -> both surviving copies must follow
    doc = applyCommand(doc, { type: 'setDimension', featureId: 's', constraintId: 'rad_c1', value: '3.5' });
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', place: [{ id: 'c_p', x: 10, y: 10 }] });
    s = sketchOf(doc);
    solved = solver.solve(s);
    expect(solved.status).toBe('fully');
    const circles = [...solved.geometry.values()].filter((g) => g.type === 'circle');
    expect(circles).toHaveLength(3);
    expect(circles.every((c) => Math.abs(c.r - 3.5) < 1e-6)).toBe(true);
    expect(circles.map((c) => c.c).sort((a, b) => a[0] - b[0])).toEqual([[10, 10], [25, 8], [40, 6]]);
  });

  it('edits circular group center, angle and count cleanly for composite arc+line seeds', () => {
    let doc = compositeArcSeedDoc();
    const initialSolve = solver.solve(sketchOf(doc));
    expect(initialSolve.status).toBe('fully');
    const created = patternEntities(sketchOf(doc), initialSolve.geometry, alloc(doc), ['a1', 'l1'], {
      kind: 'circular',
      c: [0, 0],
      angle: 360,
      count: 3,
    }, false, true);
    if ('error' in created) throw new Error(created.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...created.edit });
    let s = sketchOf(doc);
    const gid = s.patterns![0]!.id;
    const slot1Before = [...s.patterns![0]!.instances.find((i) => i.slot[0] === 1)!.entities];

    const spec2: PatternSpec = { kind: 'circular', c: [2, -1], angle: 270, count: 5 };
    const edited = editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), gid, spec2);
    expect('edit' in edited).toBe(true);
    if ('error' in edited) throw new Error(edited.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...edited.edit });
    s = sketchOf(doc);
    expect(s.patterns![0]!.instances).toHaveLength(5);
    expect(s.patterns![0]!.instances.find((i) => i.slot[0] === 1)!.entities).toEqual(slot1Before);

    const solved = solver.solve(s);
    expect(solved.status).toBe('fully');
    const expectedRotations = patternTransforms(spec2);
    const arcs = [...solved.geometry.values()].filter((g) => g.type === 'arc');
    expect(arcs).toHaveLength(6);
    for (let i = 0; i < expectedRotations.length; i++) {
      const inst = s.patterns![0]!.instances[i]!;
      const arcId = inst.entities.find((id) => s.entities.some((e) => e.id === id && e.type === 'arc'))!;
      const g = solved.geometry.get(arcId)!;
      expect(g.type).toBe('arc');
      if (g.type === 'arc') {
        const expCenter = applyTransform(expectedRotations[i]!, [10, 0]);
        expect(g.c[0]).toBeCloseTo(expCenter[0], 6);
        expect(g.c[1]).toBeCloseTo(expCenter[1], 6);
        expect(g.r).toBeCloseTo(3, 6);
      }
    }
  });

  it('unlinks one copy without resurrecting on subsequent edits unless restoreSkipped is set', () => {
    let doc = circleSeedDoc(0, 0, 2);
    const created = patternEntities(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), ['c1'], {
      kind: 'linear',
      step: [10, 0],
      count: 3,
    }, false, true);
    if ('error' in created) throw new Error(created.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...created.edit });
    let s = sketchOf(doc);
    const gid = s.patterns![0]!.id;
    const unlinkedCircleId = s.patterns![0]!.instances[1]!.entities.find((id) => s.entities.some((e) => e.id === id && e.type === 'circle'))!;

    const unlinked = unlinkSketchPatternInstance(s, gid, [2, 0]);
    if ('error' in unlinked) throw new Error(unlinked.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...unlinked.edit });
    s = sketchOf(doc);
    expect(s.entities.filter((e) => e.type === 'circle')).toHaveLength(4);
    expect(s.patterns![0]!.instances).toHaveLength(2);
    expect(s.patterns![0]!.skipped).toEqual([[2, 0]]);

    // Edit spacing without restoreSkipped -> unlinked slot [2, 0] is NOT resurrected; original unlinked circle stays at [20, 0]
    const reEdited = editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), gid, { kind: 'linear', step: [15, 0], count: 4 });
    if ('error' in reEdited) throw new Error(reEdited.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...reEdited.edit });
    s = sketchOf(doc);
    expect(s.patterns![0]!.instances).toHaveLength(3);
    expect(s.patterns![0]!.skipped).toEqual([[2, 0]]);
    const solved = solver.solve(s);
    expect(solved.status).toBe('under'); // freed copy is unconstrained now
    const freedG = solved.geometry.get(unlinkedCircleId);
    expect(freedG?.type === 'circle' && freedG.c).toEqual([20, 0]);

    // Move seed -> freed copy stays put while linked slots move
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', place: [{ id: 'c_p', x: 5, y: 5 }] });
    const solvedAfterMove = solver.solve(sketchOf(doc));
    expect((solvedAfterMove.geometry.get(unlinkedCircleId) as { c: [number, number] }).c).toEqual([20, 0]);

    // Edit with restoreSkipped: true -> restores slot [2, 0] and clears skipped
    const restored = editSketchPatternGroup(sketchOf(doc), solvedAfterMove.geometry, alloc(doc), gid, { kind: 'linear', step: [15, 0], count: 4 }, { restoreSkipped: true });
    if ('error' in restored) throw new Error(restored.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...restored.edit });
    s = sketchOf(doc);
    expect(s.patterns![0]!.instances).toHaveLength(4);
    expect(s.patterns![0]!.skipped).toBeUndefined();
  });

  it('dissolves a group, deletes generated copies, prunes manual deletions, undoes atomically, and upgrades v96 cleanly', () => {
    let doc = circleSeedDoc(0, 0, 2);
    const created = patternEntities(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), ['c1'], {
      kind: 'linear',
      step: [10, 0],
      count: 2,
    }, false, true);
    if ('error' in created) throw new Error(created.error);

    const history = new DocHistory(doc);
    history.execute({ type: 'editSketch', featureId: 's', ...created.edit });
    const gid = sketchOf(history.doc).patterns![0]!.id;

    // Delete one copy circle manually via removeSketchItems -> prunes instance & adds to skipped cleanly
    const slot1Circle = sketchOf(history.doc).patterns![0]!.instances[0]!.entities.find((id) =>
      sketchOf(history.doc).entities.some((e) => e.id === id && e.type === 'circle'),
    )!;
    history.execute({ type: 'removeSketchItems', featureId: 's', ids: [slot1Circle] });
    expect(sketchOf(history.doc).patterns![0]!.instances).toHaveLength(1);
    expect(sketchOf(history.doc).patterns![0]!.skipped).toEqual([[1, 0]]);
    expect(sketchError(sketchOf(history.doc))).toBeNull();

    // Dissolve remaining group via History -> Undo restores pattern group & constraints atomically
    const dissolved = dissolveSketchPatternGroup(sketchOf(history.doc), gid);
    if ('error' in dissolved) throw new Error(dissolved.error);
    history.execute({ type: 'editSketch', featureId: 's', ...dissolved.edit });
    expect(sketchOf(history.doc).patterns).toBeUndefined();
    expect(sketchOf(history.doc).entities.filter((e) => e.type === 'circle')).toHaveLength(2);

    history.undo();
    expect(sketchOf(history.doc).patterns).toHaveLength(1);
    expect(sketchOf(history.doc).constraints.some((c) => c.type === 'patternPoint')).toBe(true);

    // Delete all copies while keeping seed
    const del = deleteSketchPatternCopies(sketchOf(history.doc), gid);
    if ('error' in del) throw new Error(del.error);
    history.execute({ type: 'editSketch', featureId: 's', ...del.edit });
    expect(sketchOf(history.doc).patterns).toBeUndefined();
    expect(sketchOf(history.doc).entities.map((e) => e.id)).toEqual(['c_p', 'c1']);

    // Schema v96 document upgrades losslessly to current SCHEMA_VERSION, and round-trips with patterns preserved
    const rawV96 = JSON.parse(serializePart(doc));
    rawV96.schemaVersion = 96;
    const upgraded = parsePart(JSON.stringify(rawV96));
    expect(upgraded.schemaVersion).toBe(SCHEMA_VERSION);
    expect(sketchOf(upgraded).patterns).toBeUndefined();

    const withPat = applyCommand(doc, { type: 'editSketch', featureId: 's', ...created.edit });
    const roundTripped = parsePart(serializePart(withPat));
    expect(roundTripped.schemaVersion).toBe(SCHEMA_VERSION);
    expect(sketchOf(roundTripped).patterns).toHaveLength(1);
  });

  it('rejects corrupt inputs, kind mismatches, empty active groups, and oversized solves explicitly', () => {
    let doc = circleSeedDoc(0, 0, 2);
    const created = patternEntities(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), ['c1'], {
      kind: 'linear',
      step: [10, 0],
      count: 2,
    }, false, true);
    if ('error' in created) throw new Error(created.error);
    doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...created.edit });
    const s = sketchOf(doc);
    const g = s.patterns![0]!;

    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), 'missing_pat', { kind: 'linear', step: [5, 0], count: 2 })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'circular', c: [0, 0], angle: 360, count: 2 })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'linear', step: [10, 0], count: 1.5 })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'linear', step: [10, 0], count: NaN })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'linear', step: [0, 0], count: 2 })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'linear', step: [10, 0], count: 2, second: { step: [20, 0], count: 1 } })).toBe(true);
    expect('error' in editSketchPatternGroup(s, solver.solve(s).geometry, alloc(doc), g.id, { kind: 'linear', step: [10, 0], count: 200 })).toBe(true);
    expect('error' in unlinkSketchPatternInstance(s, g.id, [9, 9])).toBe(true);

    // Editing down so all slots become skipped is refused with explicit error
    let doc2 = applyCommand(doc, { type: 'editSketch', featureId: 's', ...(unlinkSketchPatternInstance(s, g.id, [1, 0]) as { edit: object }).edit });
    const s2 = sketchOf(doc2);
    expect('error' in editSketchPatternGroup(s2, solver.solve(s2).geometry, alloc(doc2), g.id, { kind: 'linear', step: [10, 0], count: 1 })).toBe(true);

    // Malformed sketch.patterns on insertFeature must be rejected by sketchError / applyCommand
    const badSketch: SketchFeature = {
      ...s,
      id: 'bad_s',
      patterns: [{ ...g, id: 'c1', seeds: ['c1'] }], // collides with entity id
    };
    expect(() => applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: badSketch })).toThrow();
  });

  it('fuzzes 100 random linked group edits and unlinks against analytic transforms (AGENTS.md §3.4)', () => {
    let seed = 424242;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let checked = 0;
    for (let i = 0; i < 100; i++) {
      const cx = rand() * 20 - 10;
      const cy = rand() * 20 - 10;
      const rad = 0.5 + rand() * 3;
      let doc = circleSeedDoc(cx, cy, rad);
      const isLinear = i % 2 === 0;
      const initSpec: PatternSpec = isLinear
        ? { kind: 'linear', step: [5 + rand() * 8, rand() * 4 - 2], count: 2 }
        : { kind: 'circular', c: i % 5 === 0 ? [cx, cy] : [rand() * 4 - 2, rand() * 4 - 2], angle: i % 3 === 0 ? -360 : 180 + rand() * 120, count: 3 };
      const initRes = patternEntities(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), ['c1'], initSpec, false, true);
      if ('error' in initRes) throw new Error(initRes.error);
      doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...initRes.edit });
      const gid = sketchOf(doc).patterns![0]!.id;

      // Optionally unlink slot 1 on every 4th iteration
      const unlinkFirst = i % 4 === 0;
      if (unlinkFirst) {
        const s0 = sketchOf(doc);
        const u = unlinkSketchPatternInstance(s0, gid, s0.patterns![0]!.instances[0]!.slot);
        if ('error' in u) throw new Error(u.error);
        doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...u.edit });
      }

      const editSpec: PatternSpec = isLinear
        ? {
            kind: 'linear',
            step: [4 + rand() * 10, rand() * 6 - 3],
            count: 2 + (i % 3),
            ...(i % 6 === 0 ? { second: { step: [rand() * 2 - 1, 6 + rand() * 5], count: 1 } } : {}),
          }
        : {
            kind: 'circular',
            c: [rand() * 6 - 3, rand() * 6 - 3],
            angle: i % 4 === 1 ? 360 : -(120 + rand() * 200),
            count: 2 + (i % 4),
          };
      const edited = editSketchPatternGroup(sketchOf(doc), solver.solve(sketchOf(doc)).geometry, alloc(doc), gid, editSpec);
      if ('error' in edited) throw new Error(edited.error);
      doc = applyCommand(doc, { type: 'editSketch', featureId: 's', ...edited.edit });
      const s = sketchOf(doc);
      const solved = solver.solve(s);
      expect(solved.status).toBe(unlinkFirst ? 'under' : 'fully');

      const slotMap = new Map(patternSlots(editSpec).map((x) => [x.slot.join(','), x.transform]));
      for (const inst of s.patterns![0]!.instances) {
        const m = slotMap.get(inst.slot.join(','))!;
        const circleId = inst.entities.find((id) => s.entities.some((e) => e.id === id && e.type === 'circle'))!;
        const g = solved.geometry.get(circleId)!;
        expect(g.type).toBe('circle');
        if (g.type === 'circle') {
          const exp = applyTransform(m, [cx, cy]);
          expect(g.c[0]).toBeCloseTo(exp[0], 5);
          expect(g.c[1]).toBeCloseTo(exp[1], 5);
          expect(g.r).toBeCloseTo(rad, 5);
        }
      }
      checked++;
    }
    expect(checked).toBe(100);
  });
});
