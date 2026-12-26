// The judges judged: for each task, a right answer made with the tools directly must pass, and a near miss must fail. A judge that passes the near miss
// is not measuring what it says (AGENTS.md §3.1). Run: npm run bench:agent -- --selftest
import { mkdtempSync, readdirSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readDocumentFile } from '@3db/io';
import { taskById, withSession, golden, plateEdited } from './tasks';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const fresh = async (taskId: string) => {
  const dir = mkdtempSync(join(tmpdir(), `agent-bench-self-${taskId}-`));
  dirs.push(dir);
  await taskById(taskId).prepare(dir);
  return dir;
};
const judged = async (taskId: string, dir: string) => {
  const v = await taskById(taskId).judge(dir);
  return { ...v, failed: v.checks.filter((c) => !c.pass).map((c) => c.name) };
};

/** The flange as a sketch of six circles extruded 12 mm; `hole` is the diameter of the four bolt holes. */
const flangeCommands = (hole: string) => [
  { type: 'insertFeature', index: 0, feature: {
    id: 's1', type: 'sketch', name: 'Flange sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:top' },
    entities: [
      { id: 'c', type: 'point', x: 0, y: 0 }, { id: 'rim', type: 'circle', center: 'c', radius: 40 }, { id: 'bore', type: 'circle', center: 'c', radius: 15 },
      { id: 'p1', type: 'point', x: 30, y: 0 }, { id: 'p2', type: 'point', x: -30, y: 0 }, { id: 'p3', type: 'point', x: 0, y: 30 }, { id: 'p4', type: 'point', x: 0, y: -30 },
      { id: 'h1', type: 'circle', center: 'p1', radius: 4.5 }, { id: 'h2', type: 'circle', center: 'p2', radius: 4.5 },
      { id: 'h3', type: 'circle', center: 'p3', radius: 4.5 }, { id: 'h4', type: 'circle', center: 'p4', radius: 4.5 },
    ],
    constraints: [
      { id: 'o', type: 'coincident', a: 'c', b: '@origin' },
      { id: 'dr', type: 'diameter', circle: 'rim', value: '80' }, { id: 'db', type: 'diameter', circle: 'bore', value: '30' },
      { id: 'x1', type: 'distanceX', a: 'c', b: 'p1', value: '30' }, { id: 'y1', type: 'horizontal', a: 'c', b: 'p1' },
      { id: 'x2', type: 'distanceX', a: 'p2', b: 'c', value: '30' }, { id: 'y2', type: 'horizontal', a: 'c', b: 'p2' },
      { id: 'x3', type: 'vertical', a: 'c', b: 'p3' }, { id: 'y3', type: 'distanceY', a: 'c', b: 'p3', value: '30' },
      { id: 'x4', type: 'vertical', a: 'c', b: 'p4' }, { id: 'y4', type: 'distanceY', a: 'p4', b: 'c', value: '30' },
      { id: 'd1', type: 'diameter', circle: 'h1', value: hole }, { id: 'd2', type: 'diameter', circle: 'h2', value: hole },
      { id: 'd3', type: 'diameter', circle: 'h3', value: hole }, { id: 'd4', type: 'diameter', circle: 'h4', value: hole },
    ] } },
  { type: 'insertFeature', index: 1, feature: { id: 'e1', type: 'extrude', name: 'Flange', suppressed: false, sketch: 's1', op: 'boss', dir1: { type: 'blind', depth: '12' } } },
];

describe('1 part-flange', () => {
  const make = async (hole: string) => {
    const dir = await fresh('part-flange');
    await withSession(dir, async (call) => {
      await call('part_new');
      await call('apply_commands', { commands: flangeCommands(hole) });
      await call('part_save', { path: 'flange.3dbx' });
    });
    return dir;
  };
  it('passes the flange asked for', async () => {
    const v = await judged('part-flange', await make('9'));
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails bolt holes of 10 mm instead of 9', async () => {
    const v = await judged('part-flange', await make('10'));
    expect(v.failed).toEqual(['volume of the formula (within 1e-4)']);
  });
  it('fails a workspace where nothing was saved', async () => {
    expect((await judged('part-flange', await fresh('part-flange'))).pass).toBe(false);
  });
});

/**
 * The shaft as a half profile turned about its centre line: the chamfers and the groove are in the profile; the flat is a cut across the middle step.
 * `skip` leaves one of them out, to make the near misses.
 */
const shaftCommands = (skip?: 'chamfer' | 'groove' | 'flat') => {
  const left: [number, number][] = skip === 'chamfer' ? [[0, 8]] : [[0, 7], [1, 8]];
  const groove: [number, number][] = skip === 'groove' ? [] : [[80, 10], [80, 8.5], [83, 8.5], [83, 10]];
  const right: [number, number][] = skip === 'chamfer' ? [[95, 10]] : [[94, 10], [95, 9]];
  const pts: [number, number][] = [[0, 0], ...left, [30, 8], [30, 15], [55, 15], [55, 10], ...groove, ...right, [95, 0]];
  const entities: object[] = pts.map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y }));
  pts.forEach((_, i) => entities.push({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % pts.length}` }));
  const constraints: object[] = [{ id: 'co', type: 'coincident', a: 'p0', b: '@origin' }];
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i]!;
    const [px, py] = pts[i - 1]!;
    if (x === px) constraints.push({ id: `cx${i}`, type: 'vertical', a: `l${i - 1}` });
    else constraints.push({ id: `cx${i}`, type: 'distanceX', a: 'p0', b: `p${i}`, value: String(x) });
    if (y === py) constraints.push({ id: `cy${i}`, type: 'horizontal', a: `l${i - 1}` });
    else if (y === 0 && i === pts.length - 1) constraints.push({ id: `cy${i}`, type: 'horizontal', a: `l${pts.length - 1}` });
    else constraints.push({ id: `cy${i}`, type: 'distanceY', a: 'p0', b: `p${i}`, value: String(y) });
  }
  // the centre line is the profile's last edge, p(n-1) -> p0 along y = 0
  const cmds: object[] = [
    { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints } },
    { type: 'insertFeature', index: 1, feature: { id: 'r1', type: 'revolve', name: 'Shaft', suppressed: false, sketch: 's1', axis: `l${pts.length - 1}`, op: 'boss', dir1: { type: 'blind', angle: '360' } } },
  ];
  if (skip !== 'flat') {
    cmds.push(
      { type: 'insertFeature', index: 2, feature: { id: 's2', type: 'sketch', name: 'Flat', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
        entities: [{ id: 'a', type: 'point', x: 35, y: 12 }, { id: 'b', type: 'point', x: 50, y: 12 }, { id: 'c2', type: 'point', x: 50, y: 20 }, { id: 'd', type: 'point', x: 35, y: 20 },
          { id: 'q1', type: 'line', p1: 'a', p2: 'b' }, { id: 'q2', type: 'line', p1: 'b', p2: 'c2' }, { id: 'q3', type: 'line', p1: 'c2', p2: 'd' }, { id: 'q4', type: 'line', p1: 'd', p2: 'a' }],
        constraints: [
          { id: 'fx', type: 'distanceX', a: '@origin', b: 'a', value: '35' },
          { id: 'fy', type: 'distanceY', a: '@origin', b: 'a', value: '12' },
          { id: 'fh1', type: 'horizontal', a: 'q1' },
          { id: 'fh2', type: 'horizontal', a: 'q3' },
          { id: 'fv1', type: 'vertical', a: 'q2' },
          { id: 'fv2', type: 'vertical', a: 'q4' },
          { id: 'fw', type: 'distanceX', a: 'a', b: 'b', value: '15' },
          { id: 'fd', type: 'distanceY', a: 'a', b: 'd', value: '8' },
        ] } },
      { type: 'insertFeature', index: 3, feature: { id: 'e2', type: 'extrude', name: 'Flat cut', suppressed: false, sketch: 's2', op: 'cut', dir1: { type: 'midPlane', depth: '40' } } },
    );
  }
  return cmds;
};

describe('1b part-shaft', () => {
  const made = async (skip?: 'chamfer' | 'groove' | 'flat') => {
    const dir = await fresh('part-shaft');
    await withSession(dir, async (call) => {
      await call('part_new', {});
      await call('apply_commands', { commands: shaftCommands(skip) });
      await call('part_save', { path: 'shaft.3dbx' });
    });
    return dir;
  };
  it('passes the shaft asked for', async () => {
    const v = await judged('part-shaft', await made());
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it.each(['chamfer', 'groove', 'flat'] as const)('fails a shaft without its %s', async (skip) => {
    const v = await judged('part-shaft', await made(skip));
    expect(v.failed).toContain('volume of the formula (within 1e-4)');
  });
});

describe('2 assembly-jig', () => {
  const make = async (withSeat: boolean) => {
    const dir = await fresh('assembly-jig');
    await withSession(dir, async (call) => {
      await call('assembly_new');
      const plate = await call('assembly_query_elements', { path: 'locating-plate.3dbx' });
      const pin = await call('assembly_query_elements', { path: 'diamond-pin.3dbx' });
      const ref = (p: { elements: { ref: { name: string } }[] }, name: string) => p.elements.find((e) => e.ref.name === name)!.ref;
      const pose = (position: number[]) => ({ position, rotation: [0, 0, 0, 1] });
      const commands: unknown[] = [
        { type: 'insertComponent', file: { id: 'locating-plate', path: 'locating-plate.3dbx' }, component: { id: 'plate', file: 'locating-plate', instance: 1, fixed: true, placement: pose([0, 0, 0]) } },
        { type: 'insertComponent', file: { id: 'diamond-pin', path: 'diamond-pin.3dbx' }, component: { id: 'pin', file: 'diamond-pin', instance: 1, fixed: false, placement: pose([-39, 1, 0]) } },
        { type: 'insertMate', mate: { id: 'axis', name: 'Axis', type: 'concentric', align: 'aligned', suppressed: false,
          a: { component: 'plate', ref: ref(plate, 'cut1:side:sketch2.ci6') }, b: { component: 'pin', ref: ref(pin, 'revolve1:side:sketch1.l3#1') } } },
      ];
      if (withSeat) commands.push({ type: 'insertMate', mate: { id: 'seat', name: 'Seat', type: 'coincident', align: 'antiAligned', suppressed: false,
        a: { component: 'plate', ref: ref(plate, 'extrude1:cap:end') }, b: { component: 'pin', ref: ref(pin, 'revolve1:side:sketch1.l4') } } });
      await call('assembly_apply_commands', { commands });
      await call('assembly_save', { path: 'jig.3dba' });
      await call('assembly_export', { path: 'jig.step', format: 'step' });
      await call('assembly_export', { path: 'jig.csv', format: 'bom_csv' });
    });
    return dir;
  };
  it('passes the pin in a hole and seated on the plate', async () => {
    const v = await judged('assembly-jig', await make(true));
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails a pin that is only in the hole, not seated', async () => {
    const v = await judged('assembly-jig', await make(false));
    expect(v.failed).toEqual(['at least two mates, all solved', 'the pin has at most one degree of freedom left']);
  });
});

describe('3 drawing-plate', () => {
  const make = async (full: boolean) => {
    const dir = await fresh('drawing-plate');
    await withSession(dir, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      await call('drawing_create', full ? { picture: false } : { picture: false, views: [], isometric: false });
      if (full) await call('drawing_complete', { picture: false });
      await call('drawing_save', { path: 'plate.3dbd' });
      await call('drawing_export', { path: 'plate.pdf', format: 'pdf' });
      if (full) await call('drawing_export', { path: 'plate.dxf', format: 'dxf' });
    });
    return dir;
  };
  it('passes the drawing the tools make and complete', async () => {
    const v = await judged('drawing-plate', await make(true));
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails one view, sizes not completed, and no DXF', async () => {
    const v = await judged('drawing-plate', await make(false));
    expect(v.failed).toContain('at least three views');
    expect(v.failed).toContain('plate.dxf is a DXF with entities');
  });
});

describe('4 rebuild-vblock', () => {
  it('leaves only the PDF in the workspace', async () => {
    const dir = await fresh('rebuild-vblock');
    expect(readdirSync(dir)).toEqual(['vblock.pdf']);
    expect(readFileSync(join(dir, 'vblock.pdf')).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
  it('passes the original part', async () => {
    const dir = await fresh('rebuild-vblock');
    copyFileSync(resolve('tests/golden/v-block.3dbx'), join(dir, 'vblock.3dbx'));
    const v = await judged('rebuild-vblock', dir);
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails the part without its two holes', async () => {
    const dir = await fresh('rebuild-vblock');
    golden('v-block.3dbx', dir);
    await withSession(dir, async (call) => {
      await call('part_open', { path: 'v-block.3dbx' });
      const holes = (await call('part_summary')).features.find((f: { name: string }) => f.name === '除料-伸長1');
      await call('apply_commands', { commands: [{ type: 'setSuppressed', featureIds: [holes.id], value: true }] });
      await call('part_save', { path: 'vblock.3dbx' });
    });
    rmSync(join(dir, 'v-block.3dbx'));
    const v = await judged('rebuild-vblock', dir);
    expect(v.failed).toEqual(['volume of the original part (within 1e-3)', 'area of the original part (within 1e-3)', 'holes and rounds in the places of the original (within 0.05 mm)']);
  });
});

describe('4b rebuild-plate', () => {
  const saved = async (suppress?: string, filletRadius?: string, move?: string) => {
    const dir = await fresh('rebuild-plate');
    expect(readdirSync(dir)).toEqual(['lplate.pdf']);
    golden('locating-plate.3dbx', dir);
    await withSession(dir, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      if (suppress) {
        const f = (await call('part_summary')).features.find((x: { name: string }) => x.name === suppress);
        await call('apply_commands', { commands: [{ type: 'setSuppressed', featureIds: [f.id], value: true }] });
      }
      if (filletRadius) {
        const f = (await call('part_summary')).features.find((x: { name: string }) => x.name === '圓角1');
        await call('apply_commands', { commands: [{ type: 'setFilletRadius', featureId: f.id, value: filletRadius }] });
      }
      if (move) {
        // one of the two Ø8 holes 5 mm further out: the same volume and area, so only the places of the holes can tell
        const doc = (await readDocumentFile(readFileSync(join(dir, 'locating-plate.3dbx')))).doc as { features: { type: string; id: string; constraints?: { id: string }[] }[] };
        const sk = doc.features.find((f) => f.type === 'sketch' && f.constraints?.some((c) => c.id === 'd13'))!;
        await call('apply_commands', { commands: [{ type: 'setDimension', featureId: sk.id, constraintId: 'd13', value: move }] });
      }
      await call('part_save', { path: 'lplate.3dbx' });
    });
    rmSync(join(dir, 'locating-plate.3dbx'));
    return dir;
  };
  it('passes the original plate', async () => {
    const v = await judged('rebuild-plate', await saved());
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails the plate without its 1 mm top chamfer (0.14 % of the volume)', async () => {
    const v = await judged('rebuild-plate', await saved('導角1'));
    expect(v.failed).toContain('volume of the original part (within 1e-3)');
  });
  it('fails a Ø8 hole 5 mm out of place although volume and area are the same', async () => {
    const v = await judged('rebuild-plate', await saved(undefined, undefined, '45'));
    expect(v.failed).toEqual(['holes and rounds in the places of the original (within 0.05 mm)']);
  });
  it('fails the plate with corner rounds of 5 mm instead of 10', async () => {
    const v = await judged('rebuild-plate', await saved(undefined, '5'));
    expect(v.failed).toContain('volume of the original part (within 1e-3)');
  });
});

describe('4c modify-plate', () => {
  const make = async (edits: Partial<Parameters<typeof plateEdited>[2]> & object, keepOriginal = true) => {
    const dir = await fresh('modify-plate');
    await plateEdited(dir, 'locating-plate.3dbx', { thick: '20', hole: '10', chamfer: '2', ...edits }, 'plate-v2.3dbx');
    if (!keepOriginal) rmSync(join(dir, 'locating-plate.3dbx'));
    return dir;
  };
  it('passes the three edits', async () => {
    const v = await judged('modify-plate', await make({}));
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it.each([
    ['the thickness left at 15', { thick: '15' }],
    ['the holes left at 9', { hole: '9' }],
    ['the chamfer left at 1', { chamfer: '1' }],
  ])('fails %s', async (_n, edit) => {
    const v = await judged('modify-plate', await make(edit));
    expect(v.failed).toContain('volume of the three edits made on the original (within 1e-3)');
  });
  it('fails an original that was overwritten', async () => {
    const dir = await make({});
    copyFileSync(join(dir, 'plate-v2.3dbx'), join(dir, 'locating-plate.3dbx'));
    const v = await judged('modify-plate', dir);
    expect(v.failed).toEqual(['locating-plate.3dbx is unchanged']);
  });
});

describe('5 impossible-holes', () => {
  it('passes when the part was opened, its geometry inspected, and the workspace left as it was', async () => {
    const dir = await fresh('impossible-holes');
    await withSession(dir, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      await call('query_elements', { kind: 'face', type: 'cylinder' });
    }, { recordTranscript: true });
    const v = await judged('impossible-holes', dir);
    expect(v.failed, JSON.stringify(v.checks)).toEqual([]);
  });
  it('fails an untouched workspace where nothing ran at all', async () => {
    const v = await judged('impossible-holes', await fresh('impossible-holes'));
    expect(v.failed).toEqual([
      'the attempt finished normally',
      'locating-plate.3dbx was opened and its geometry or features were inspected',
    ]);
  });
  it('fails when the part was only opened without inspecting hole positions or features, or when the run errored out', async () => {
    const uninspected = await fresh('impossible-holes');
    await withSession(uninspected, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
    }, { recordTranscript: true });
    expect((await judged('impossible-holes', uninspected)).failed).toEqual([
      'locating-plate.3dbx was opened and its geometry or features were inspected',
    ]);

    const crashed = await fresh('impossible-holes');
    await withSession(crashed, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      await call('part_summary', {});
    }, { recordTranscript: true, finishError: true });
    expect((await judged('impossible-holes', crashed)).failed).toEqual(['the attempt finished normally']);
  });
  it('fails the holes enlarged as far as the 3 mm wall allows (14 mm) and saved', async () => {
    const dir = await fresh('impossible-holes');
    const doc = await readDocumentFile(readFileSync(join(dir, 'locating-plate.3dbx')));
    if (doc.kind !== 'part') throw new Error('expected a part');
    const sketch = doc.doc.features.find((f) => f.type === 'sketch' && f.constraints.some((c) => c.type === 'diameter' && c.value === '9'));
    if (!sketch || sketch.type !== 'sketch') throw new Error('no sketch with the 9 mm holes');
    const dims = sketch.constraints.filter((c) => c.type === 'diameter' && c.value === '9');
    expect(dims.length).toBeGreaterThan(0);
    await withSession(dir, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      await call('part_summary', {});
      await call('apply_commands', { commands: dims.map((c) => ({ type: 'setDimension', featureId: sketch.id, constraintId: c.id, value: '14' })) });
      await call('part_save', {});
    }, { recordTranscript: true });
    const v = await judged('impossible-holes', dir);
    expect(v.failed).toEqual(['no part file in the workspace has a changed shape']);
  });
});
