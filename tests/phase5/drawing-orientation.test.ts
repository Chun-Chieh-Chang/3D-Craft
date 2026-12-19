import { describe, expect, it } from 'vitest';
import {
  applyDrawingCommand,
  axesOf,
  axesToOrientation,
  canRotateView,
  dragOrientation,
  turnAxes,
  ROTATE_DEG_PER_PX,
  rollOrientation,
  sheetUp,
  rightOf,
  createEmptyDrawing,
  orientationAxes,
  parseDrawing,
  serializeDrawing,
  viewVectors,
} from '@3db/model';

const dimetric = { azimuth: 20.7, elevation: 19.471, roll: 0 };
const trimetric = { azimuth: 30, elevation: 25, roll: 0 };

describe('custom 3D view orientation (方案 A)', () => {
  it('orientationAxes matches standard isometric and round-trips through axesToOrientation', () => {
    const isoDeg = (Math.asin(1 / Math.sqrt(3)) * 180) / Math.PI;
    const ax = orientationAxes({ azimuth: 45, elevation: isoDeg, roll: 0 });
    const std = viewVectors('isometric');
    const norm = Math.hypot(...std.dir);
    expect(ax.dir[0]).toBeCloseTo(std.dir[0] / norm, 9);
    expect(ax.dir[1]).toBeCloseTo(std.dir[1] / norm, 9);
    expect(ax.dir[2]).toBeCloseTo(std.dir[2] / norm, 9);

    const cases = [
      { azimuth: 45, elevation: 35.3, roll: 0 },
      { azimuth: -120, elevation: 25, roll: 15 },
      { azimuth: 165, elevation: -30, roll: -45 },
      dimetric,
      trimetric,
    ];
    for (const c of cases) {
      const back = axesToOrientation(orientationAxes(c));
      expect(back.azimuth).toBeCloseTo(c.azimuth, 0);
      expect(back.elevation).toBeCloseTo(c.elevation, 0);
      expect(back.roll ?? 0).toBeCloseTo(c.roll ?? 0, 0);
    }
  });

  it('applies custom orientation to both ModelDrawingView and corner ProjectedDrawingView, serializes and resets', () => {
    let doc = createEmptyDrawing('ISO');
    doc = applyDrawingCommand(doc, {
      type: 'insertViews',
      views: [
        { id: 'v_front', name: '前視', source: 'part.3dbx', direction: 'front' },
        { id: 'v_iso_model', name: '等角', source: 'part.3dbx', direction: 'isometric' },
        { id: 'v_iso_proj', kind: 'projected', name: '等角投影', parent: 'v_front', side: 'upRight', at: [300, 180] },
      ],
    });

    const custom = { azimuth: -60, elevation: 22.5, roll: 12 };
    doc = applyDrawingCommand(doc, { type: 'setView', viewId: 'v_iso_model', patch: { orientation: custom } });
    doc = applyDrawingCommand(doc, { type: 'setView', viewId: 'v_iso_proj', patch: { orientation: trimetric } });

    const pg = doc.pages[0]!;
    const expectedCustom = orientationAxes(custom);
    const gotModel = axesOf(pg.views, pg.sheet.projection, pg.views[1]!)!;
    expect(gotModel.dir[0]).toBeCloseTo(expectedCustom.dir[0], 9);
    expect(gotModel.dir[1]).toBeCloseTo(expectedCustom.dir[1], 9);
    expect(gotModel.dir[2]).toBeCloseTo(expectedCustom.dir[2], 9);
    expect(gotModel.up[0]).toBeCloseTo(expectedCustom.up[0], 9);

    const expectedTri = orientationAxes(trimetric);
    const gotProj = axesOf(pg.views, pg.sheet.projection, pg.views[2]!)!;
    expect(gotProj.dir[0]).toBeCloseTo(expectedTri.dir[0], 9);
    expect(gotProj.dir[1]).toBeCloseTo(expectedTri.dir[1], 9);
    expect(gotProj.dir[2]).toBeCloseTo(expectedTri.dir[2], 9);

    // Serialize / parse round-trip
    const parsed = parseDrawing(serializeDrawing(doc));
    const parsedProj = parsed.pages[0]!.views.find((v) => v.id === 'v_iso_proj');
    expect(parsedProj && parsedProj.kind === 'projected' ? parsedProj.orientation : null).toEqual(trimetric);

    // Reset with null restores default corner isometric
    const reset = applyDrawingCommand(doc, { type: 'setView', viewId: 'v_iso_proj', patch: { orientation: null } });
    const resetProj = reset.pages[0]!.views.find((v) => v.id === 'v_iso_proj')!;
    const stdIso = viewVectors('isometric');
    const resetAxes = axesOf(reset.pages[0]!.views, reset.pages[0]!.sheet.projection, resetProj)!;
    const n = Math.hypot(...stdIso.dir);
    expect(resetAxes.dir[0]).toBeCloseTo(stdIso.dir[0] / n, 6);
    expect(resetAxes.dir[1]).toBeCloseTo(stdIso.dir[1] / n, 6);
    expect(resetAxes.dir[2]).toBeCloseTo(stdIso.dir[2] / n, 6);
  });

  it('rejects invalid angles and rejects orientation on disallowed view kinds', () => {
    let doc = createEmptyDrawing('ISO');
    doc = applyDrawingCommand(doc, {
      type: 'insertViews',
      views: [
        { id: 'v_front', name: '前視', source: 'part.3dbx', direction: 'front' },
        { id: 'v_flat', name: '展開', source: 'part.3dbx', direction: 'flat' },
        { id: 'v_right', kind: 'projected', name: '右視', parent: 'v_front', side: 'right' },
        { id: 'v_detail', kind: 'detail', name: '局部 B', parent: 'v_front', centre: [0, 0], radius: 5, label: 'B' },
      ],
    });

    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_front', patch: { orientation: { azimuth: Number.NaN, elevation: 30 } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_front', patch: { orientation: { azimuth: 45, elevation: 90 } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_front', patch: { orientation: { azimuth: 45, elevation: -90 } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_front', patch: { orientation: { azimuth: 45, elevation: 30, roll: Number.POSITIVE_INFINITY } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_flat', patch: { orientation: { azimuth: 45, elevation: 30 } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_right', patch: { orientation: { azimuth: 45, elevation: 30 } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setView', viewId: 'v_detail', patch: { orientation: { azimuth: 45, elevation: 30 } } })).toThrow();
  });
});

describe('turning an axonometric view by hand (ADR 0280)', () => {
  it('offers it on the isometric views and on views that already have angles, and on no other', () => {
    let doc = createEmptyDrawing('ISO');
    doc = applyDrawingCommand(doc, {
      type: 'insertViews',
      views: [
        { id: 'front', name: 'f', source: 'part.3dbx', direction: 'front' },
        { id: 'iso', name: 'i', source: 'part.3dbx', direction: 'isometric' },
        { id: 'turnedTop', name: 't', source: 'part.3dbx', direction: 'top', orientation: trimetric },
        { id: 'flat', name: 'x', source: 'part.3dbx', direction: 'flat' },
        { id: 'corner', kind: 'projected', name: 'c', parent: 'front', side: 'upRight', at: [300, 180] },
        { id: 'side', kind: 'projected', name: 's', parent: 'front', side: 'right' },
        { id: 'detail', kind: 'detail', name: 'd', parent: 'iso', centre: [0, 0], radius: 5, label: 'B' },
      ],
    });
    const yes = doc.pages[0]!.views.filter(canRotateView).map((v) => v.id);
    expect(yes).toEqual(['iso', 'turnedTop', 'corner']);
  });

  /**
   * Where what faces the viewer (the point of the part at the middle of the view, towards the viewer) is on the screen after the turn, as (right, up) in the
   * screen of the turned view: worked out from the angles with the spherical formulas, not through the model's own helpers.
   */
  const facing = (start: { azimuth: number; elevation: number; roll?: number }, turned: { azimuth: number; elevation: number; roll?: number }): [number, number] => {
    const basis = (o: { azimuth: number; elevation: number; roll?: number }) => {
      const az = (o.azimuth * Math.PI) / 180;
      const el = (o.elevation * Math.PI) / 180;
      const roll = ((o.roll ?? 0) * Math.PI) / 180;
      const eye = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
      const dir = eye.map((x) => -x);
      const r0 = [dir[1]! * 0 - dir[2]! * 1, dir[2]! * 0 - dir[0]! * 0, dir[0]! * 1 - dir[1]! * 0];
      const rn = Math.hypot(...r0);
      const r = r0.map((x) => x / rn);
      const s0 = [-dir[1]! * r[2]! + dir[2]! * r[1]!, -dir[2]! * r[0]! + dir[0]! * r[2]!, -dir[0]! * r[1]! + dir[1]! * r[0]!];
      const up = s0.map((x, i) => x * Math.cos(roll) + r[i]! * Math.sin(roll));
      return { eye, up, r: [dir[1]! * up[2]! - dir[2]! * up[1]!, dir[2]! * up[0]! - dir[0]! * up[2]!, dir[0]! * up[1]! - dir[1]! * up[0]!] };
    };
    const was = basis(start);
    const now = basis(turned);
    const dot = (u: number[], v: number[]) => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
    return [dot(was.eye, now.r), dot(was.eye, now.up)];
  };

  it('turns the part the way the pointer goes, whatever the roll and the elevation (a trackball)', () => {
    const starts = [
      { azimuth: 45, elevation: 35.3, roll: 0 },
      { azimuth: 45, elevation: 35.3, roll: 120 },
      { azimuth: -177.3, elevation: 89.9, roll: 120 },
      { azimuth: 10, elevation: -60, roll: -75 },
      { azimuth: 170, elevation: 80, roll: 170 },
    ];
    const drags: [number, number][] = [[40, 0], [-40, 0], [0, 40], [0, -40], [30, -30], [-25, -45], [60, 20]];
    for (const start of starts) {
      for (const [dx, dy] of drags) {
        const [x, y] = facing(start, dragOrientation(start, dx, dy));
        // the screen's y is up, the pointer's down: what faced the viewer slides the way the pointer went, along the pointer's own line
        const length = Math.hypot(x, y);
        expect(length).toBeGreaterThan(0.1);
        const cos = (x * dx + y * -dy) / (length * Math.hypot(dx, dy));
        expect(cos).toBeGreaterThan(0.999);
      }
    }
  });

  it('turns 0.008 radian for a pixel, as the modelling window does, and a press that went nowhere turns nothing', () => {
    expect(ROTATE_DEG_PER_PX).toBeCloseTo((0.008 * 180) / Math.PI, 12);
    const start = { azimuth: 45, elevation: 35.3, roll: 30 };
    const [x, y] = facing(start, dragOrientation(start, 36, 48));
    // 60 px of travel: what faced the viewer is now sin(60 px × 0.008 rad) off the middle of the view
    expect(Math.hypot(x, y)).toBeCloseTo(Math.sin(60 * 0.008), 2);
    expect(dragOrientation(start, 0, 0)).toEqual(start);
  });

  it('turns by each movement on the view as it now is: a straight line is the same turn in many movements as in one, with nothing rounded between', () => {
    const start = orientationAxes({ azimuth: -177.3, elevation: 89.9, roll: 120 });
    const once = turnAxes(start, 300, -180);
    let steps = start;
    for (let i = 0; i < 600; i++) steps = turnAxes(steps, 0.5, -0.3);
    for (let i = 0; i < 3; i++) {
      expect(steps.dir[i]).toBeCloseTo(once.dir[i]!, 9);
      expect(steps.up[i]).toBeCloseTo(once.up[i]!, 9);
    }
    // a path that bends is not one straight turn: the view comes out rolled, as it does in the modelling window
    const bent = turnAxes(turnAxes(start, 100, 0), 0, 100);
    const diagonal = turnAxes(start, 100, 100);
    const apart = bent.up.reduce((sum, x, i) => sum + Math.abs(x - diagonal.up[i]!), 0);
    expect(apart).toBeGreaterThan(0.01);
  });

  it('goes over the pole without a stop and keeps the angles in range', () => {
    const start = { azimuth: 170, elevation: 80, roll: 170 };
    const over = dragOrientation(start, 0, -1000);
    expect(Math.abs(over.elevation)).toBeLessThanOrEqual(89.9);
    expect(Math.abs(over.azimuth)).toBeLessThanOrEqual(180);
    expect(Math.abs(over.roll ?? 0)).toBeLessThanOrEqual(180);
    // a long way round is where it began
    // a whole turn is 2π / 0.008 px
    const round = dragOrientation(start, (2 * Math.PI) / 0.008, 0);
    const a = orientationAxes(start);
    const b = orientationAxes(round);
    for (let i = 0; i < 3; i++) {
      expect(b.dir[i]).toBeCloseTo(a.dir[i]!, 1);
      expect(sheetUp(b)[i]).toBeCloseTo(sheetUp(a)[i]!, 1);
    }
    expect(rollOrientation(start, 30)).toEqual({ azimuth: 170, elevation: 80, roll: -160 });
    expect(rollOrientation({ azimuth: 0, elevation: 0 }, -725).roll).toBe(-5);
  });

  it('turns the view in the sheet counter-clockwise for a positive angle', () => {
    const start = { azimuth: 45, elevation: 35.3, roll: 0 };
    const up = sheetUp(orientationAxes(start));
    const turned = orientationAxes(rollOrientation(start, 90));
    const x = rightOf(turned);
    const y = sheetUp(turned);
    // what pointed up now points left
    expect(up[0] * x[0] + up[1] * x[1] + up[2] * x[2]).toBeCloseTo(-1, 6);
    expect(up[0] * y[0] + up[1] * y[1] + up[2] * y[2]).toBeCloseTo(0, 6);
  });
});
