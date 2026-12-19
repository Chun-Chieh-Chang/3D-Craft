import { describe, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, type KnurlFeature } from '@3db/model';
import { t } from '@3db/i18n';
import { KNURL_DIAMOND_MAX_FOR_HINT, knurlSlowHint } from '../../apps/web/src/knurlHint';

const baseKnurl = (over: Partial<KnurlFeature> = {}): KnurlFeature => ({
  id: 'k1',
  type: 'knurl',
  name: '壓花1',
  suppressed: false,
  axis: { kind: 'datum', name: 'axis:z' },
  pattern: 'diamond',
  diameter: '20',
  length: '10',
  count: '8',
  depth: '0.5',
  included: '90',
  angle: '30',
  ...over,
});

describe('knurlSlowHint (ADR 0271 §8, Q4)', () => {
  it('stays silent on fast default, compact, helical, and straight knurls', () => {
    expect(knurlSlowHint(baseKnurl())).toBeNull();
    expect(knurlSlowHint(baseKnurl({ count: '10', length: '10' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ diameter: '40', length: '20', count: '10' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ diameter: '20', length: '17', count: '10', angle: '45' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ pattern: 'helical', diameter: '20', length: '10', count: '20', angle: '30' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ pattern: 'straight', diameter: '20', length: '80', count: '30' }))).toBeNull();
  });

  it('warns on long or small-diameter diamond knurls measured near or past 512 MiB / long rebuilds', () => {
    const h20x20 = knurlSlowHint(baseKnurl({ diameter: '20', length: '20', count: '8', angle: '30' }));
    expect(h20x20?.kind).toBe('diamond');
    expect(knurlSlowHint(baseKnurl({ diameter: '20', length: '30', count: '8', angle: '30' }))?.kind).toBe('diamond');
    expect(knurlSlowHint(baseKnurl({ diameter: '6', length: '13', count: '6', angle: '30' }))?.kind).toBe('diamond');
    expect(knurlSlowHint(baseKnurl({ diameter: '6', length: '10', count: '4', angle: '30' }))?.kind).toBe('diamond');
    expect(knurlSlowHint(baseKnurl({ diameter: '20', length: '10', count: '8', angle: '15' }))?.kind).toBe('diamond');
  });

  it('warns on very long or shallow helical knurls without blocking', () => {
    expect(knurlSlowHint(baseKnurl({ pattern: 'helical', diameter: '20', length: '60', count: '20', angle: '30' }))?.kind).toBe('helical');
    expect(knurlSlowHint(baseKnurl({ pattern: 'helical', diameter: '10', length: '50', count: '8', angle: '15' }))?.kind).toBe('helical');
  });

  it('evaluates document variables when doc is passed and ignores > max diamond count (refused elsewhere)', () => {
    let doc = createEmptyPart();
    doc = applyCommand(doc, { type: 'addVariable', variable: { id: 'vL', name: 'L', expr: '30' } });
    const k = baseKnurl({ length: 'L' });
    expect(knurlSlowHint(k)).toBeNull();
    expect(knurlSlowHint(k, doc)?.kind).toBe('diamond');

    // Above 10 grooves is already hard-blocked by feature.knurlDiamondTooFine
    expect(knurlSlowHint(baseKnurl({ count: String(KNURL_DIAMOND_MAX_FOR_HINT + 1), length: '30' }))).toBeNull();
  });

  it('keeps the 45° boundary evaluable and stays silent above the kernel angle limit', () => {
    // 45° is the largest angle the kernel accepts (`Kernel.KNURL_MAX_ANGLE`): it is still evaluated, and a long knurl
    // at 45° still crosses the advisory threshold
    const at45 = knurlSlowHint(baseKnurl({ diameter: '20', length: '30', count: '8', angle: '45' }));
    expect(at45?.kind).toBe('diamond');
    if (!at45 || at45.kind !== 'diamond') throw new Error('expected a diamond advisory at 45°');
    expect(at45.crossings).toBe(61);
    // 46° and up are refused by the kernel (`feature.knurlBadAngle`), so no advisory is shown for them
    expect(knurlSlowHint(baseKnurl({ diameter: '20', length: '30', count: '8', angle: '46' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ diameter: '20', length: '30', count: '8', angle: '60' }))).toBeNull();
  });

  it('stays silent on the parameters the kernel refuses, so the advisory never contradicts the rebuild error', () => {
    const slow = { diameter: '20', length: '30', count: '8', angle: '30' };
    // a whole number of grooves from 3 (`feature.knurlBadCount`)
    expect(knurlSlowHint(baseKnurl({ ...slow, count: '7.5' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ ...slow, count: '201' }))).toBeNull();
    // a V angle between 10° and 170° (`feature.knurlBadIncluded`)
    expect(knurlSlowHint(baseKnurl({ ...slow, included: '5' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ ...slow, included: '180' }))).toBeNull();
    // a depth above zero (`feature.knurlBadDepth`)
    expect(knurlSlowHint(baseKnurl({ ...slow, depth: '0' }))).toBeNull();
    expect(knurlSlowHint(baseKnurl({ ...slow, depth: '-0.5' }))).toBeNull();
    // the model's own defaults for an empty field are what the kernel builds, so they are what the advisory judges
    expect(knurlSlowHint(baseKnurl({ ...slow, angle: '' }))?.kind).toBe('diamond');
    expect(knurlSlowHint(baseKnurl({ ...slow, included: '' }))?.kind).toBe('diamond');
  });

  it('fills the banner placeholders: the rendered advisory carries the numbers and no leftover token', () => {
    const h = knurlSlowHint(baseKnurl({ diameter: '20', length: '30', count: '8', angle: '30' }));
    if (!h || h.kind !== 'diamond') throw new Error('expected a diamond advisory');
    const text = t('pm.knurl.slowDiamond', { crossings: String(h.crossings), wraps: h.wraps.toFixed(2) });
    expect(text).not.toMatch(/[{}]/);
    expect(text).toContain(String(h.crossings));
    expect(text).toContain(h.wraps.toFixed(2));
  });

  it('returns null safely on invalid or non-finite inputs and never blocks setKnurl commands', () => {
    for (const bad of [
      { length: 'NaN' },
      { length: '0' },
      { length: '-10' },
      { diameter: '0' },
      { count: '2' },
      { angle: '0' },
      { angle: '90' },
      { length: 'invalid_expr((' },
    ]) {
      expect(knurlSlowHint(baseKnurl(bad))).toBeNull();
    }

    // Non-blocking guarantee: long knurls remain completely legal in model commands
    let doc = createEmptyPart();
    doc = applyCommand(doc, { type: 'insertFeature', index: 0, feature: baseKnurl({ diameter: '20', length: '10', count: '8' }) });
    doc = applyCommand(doc, { type: 'setKnurl', featureId: 'k1', knurl: { length: '30' } });
    doc = applyCommand(doc, { type: 'setKnurl', featureId: 'k1', knurl: { diameter: '6', length: '13', count: '6' } });
    const f = doc.features[0] as KnurlFeature;
    expect(f.diameter).toBe('6');
    expect(f.length).toBe('13');
    expect(f.count).toBe('6');
  });
});
