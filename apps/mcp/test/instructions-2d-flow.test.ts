/**
 * The "Rebuilding a part from a 2D drawing" rules (command_reference topic 'rebuild') (outline acceptance P3) promises things about tools and their inputs. Each promise is
 * tied here to the code that keeps it, so that a renamed tool, a changed default or a new input format cannot leave the text saying something false
 * (AGENTS.md §4, 2026-10-19: a capability written in a help text must trace to a code path).
 */
import { describe, expect, it } from 'vitest';
import { INSTRUCTIONS, MACHINING_RULE, TOPIC_GUIDES } from '../src/reference';
import { OUTLINE_TOOLS } from '../src/outlineTools';
import { callTool, TOOLS } from '../src/server';

const section = TOPIC_GUIDES.rebuild;
const tool = (name: string) => TOOLS.find((t) => t.name === name);
const props = (name: string): Record<string, any> => {
  const schema = tool(name)!.inputSchema as { properties?: Record<string, any>; anyOf?: { properties?: Record<string, any> }[] };
  return schema.properties ?? Object.assign({}, ...(schema.anyOf ?? []).map((s) => s.properties ?? {}));
};

describe('topic rebuild: rebuilding a part from a 2D drawing', () => {
  it('has the rules', () => {
    expect(section.startsWith('Rebuilding a part from a 2D drawing')).toBe(true);
    expect(section.length).toBeGreaterThan(200);
  });

  it('asks for the form of each feature from two views, and a revolve for a turned form', () => {
    // R1-9035 rehearsal (2026-12-12): a 35° point read from one view was built as two flat cuts; the drawing turns it about the spike axis
    expect(section).toMatch(/at least two views, never from one outline/);
    expect(section).toMatch(/build it with a revolve \(boss or cut, 360°\) about the axis/);
    expect(section.indexOf('Read the drawing before you build')).toBeLessThan(section.indexOf('then check it'));
    expect(section).toMatch(/featureVolumes/);
    expect(section).toMatch(/noEffect/);
  });

  it('points to the close-up with the options render_view takes, and says what it does not do', async () => {
    const props = JSON.stringify(tool('render_view')!.inputSchema);
    for (const option of ['center', 'width']) {
      expect(section).toMatch(new RegExp(`\\b${option}\\b`));
      expect(props).toContain(`"${option}"`);
    }
    expect(JSON.stringify(tool('apply_commands')!.inputSchema)).toContain('"center"');
    expect(section).toMatch(/only crops the picture: material in front of the point still hides it/);
  });

  it('sends two-face angles to includedAngle, and says what measuredOn and near are for', async () => {
    // R1-9035 rehearsal (2026-12-13): the 35° point checked as angle reported the nearest 45 in the view, before and after the fix
    expect(section).toMatch(/checked as includedAngle, not angle/);
    expect(section).toMatch(/a 35° point has 17\.5° flanks and never passes as 35/);
    expect(section).toMatch(/Read measuredOn on every value/);
    expect(section).toMatch(/give near with within/);
    expect(section).toMatch(/A cone is measured from the model/);
    expect(section).toMatch(/Check every angle in two views/);
    // the schema: includedAngle is a kind of check; near and within belong to each check; measuredOn is a report field (verify2d.ts)
    const check = props('part_verify_against_2d').checks.items.properties;
    expect(check.kind.enum).toEqual(expect.arrayContaining(['angle', 'includedAngle']));
    expect(Object.keys(check)).toEqual(expect.arrayContaining(['near', 'within']));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs2 = require('node:fs');
    const verify2dSource = fs2.readFileSync(new URL('../src/verify2d.ts', import.meta.url), 'utf8') as string;
    for (const field of ['includedAngle', 'measuredOn']) expect(verify2dSource, field).toContain(field);
  });

  it('names only tools that exist', () => {
    const named = new Set(section.match(/\b(?:part|drawing|assembly)_[a-z0-9_]+\b/g));
    expect([...named].sort()).toEqual(['part_outline_reference', 'part_verify_against_2d', 'part_verify_outline']);
    for (const n of named) expect(tool(n), n).toBeTruthy();
  });

  it('describes the outline steps with the actions and inputs the tool takes', () => {
    const outline = JSON.stringify(tool('part_outline_reference')!.inputSchema);
    for (const action of ['extract', 'calibrate', 'confirm']) {
      expect(section).toContain(action);
      expect(outline, action).toContain(`"${action}"`);
    }
    // a mirrored view is declared with reflection, which calibrate takes; two point pairs is the smallest calibration the schema accepts
    expect(section).toContain('reflection: true');
    expect(Object.keys(props('part_outline_reference'))).toContain('reflection');
    expect(section).toContain('at least two pixel-to-model');
    expect(outline).toMatch(/"correspondences"[^]*?"minItems":2/);
    // verify takes a sidecar, the views listed and dir/up for another direction
    const verify = props('part_verify_outline');
    expect(Object.keys(verify)).toEqual(expect.arrayContaining(['referencePath', 'view', 'dir', 'up', 'tolerance']));
    for (const view of ['front', 'back', 'top', 'bottom', 'left', 'right', 'isometric']) {
      expect(section, view).toContain(view);
      expect(verify.view.enum, view).toContain(view);
    }
  });

  it('states the default tolerance the tool has', () => {
    expect(props('part_verify_outline').tolerance.default).toBe(0.5);
    expect(section).toContain('default 0.5 mm');
  });

  it('says the report fields that the report has', () => {
    for (const field of ['unmatchedReference', 'unmatchedActual', 'hausdorff']) expect(section).toContain(field);
    // the shared comparison type names them; read both the tool and the type source as the oracle
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs');
    const toolSource = fs.readFileSync(new URL('../src/outlineTools.ts', import.meta.url), 'utf8') as string;
    const compareSource = fs.readFileSync(new URL('../../../packages/regen/src/outlineCompare.ts', import.meta.url), 'utf8') as string;
    expect(toolSource).toContain('compareOutlineSets');
    for (const field of ['unmatchedReference', 'unmatchedActual', 'hausdorff: number', 'mismatchClusterCount']) expect(compareSource, field).toContain(field);
  });

  it('states every reference format the extract tool accepts', () => {
    expect(section).toContain('a PNG, JPEG or vector PDF in the workspace');
    const description = OUTLINE_TOOLS.find((t) => t.name === 'part_outline_reference')!.description;
    for (const format of ['PNG', 'JPEG', 'vector PDF']) expect(description, format).toContain(format);
  });

  it('keeps the two checks apart in the tool text too', () => {
    expect(tool('part_verify_against_2d')!.description).toContain('part_verify_outline');
  });

  it('requires engineering design intent and ties sketchHygiene to verify2d.ts and part_verify_against_2d', () => {
    expect(section).toContain('sketchHygiene');
    expect(section).toContain('constraints: []');
    expect(section).toContain('dof: 0');
    expect(tool('part_verify_against_2d')!.description).toContain('sketchHygiene');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs');
    const verify2dSource = fs.readFileSync(new URL('../src/verify2d.ts', import.meta.url), 'utf8') as string;
    expect(verify2dSource).toContain('sketchHygiene');
  });

  it('documents symmetry/surface-patch heuristics and ties featureMs, offsetSurface 0 and setBody to real code paths', () => {
    expect(section).toContain('1/8 octant');
    expect(section).toContain('offsetSurface with distance "0"');
    expect(section).toContain('fillSurface');
    expect(section).toContain('knit');
    expect(section).toContain('setBody');
    expect(section).toContain('featureMs');
    expect(section).toContain('after.rebuildMs');
    expect(section).toContain('timeout_ms');
    expect(section).toContain('timedOut: true');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs');
    const sessionSource = fs.readFileSync(new URL('../src/session.ts', import.meta.url), 'utf8') as string;
    const cmdTypesSource = fs.readFileSync(new URL('../src/commandTypes.ts', import.meta.url), 'utf8') as string;
    const kernelSource = fs.readFileSync(new URL('../../../packages/kernel/src/kernel.ts', import.meta.url), 'utf8') as string;
    expect(sessionSource).toContain('featureMs');
    expect(sessionSource).toContain('timedOut: true');
    expect(cmdTypesSource).toContain('setBody: true');
    expect(kernelSource).toContain('if (distance === 0)');
    expect(JSON.stringify(tool('apply_commands')!.inputSchema)).toContain('"timeout_ms"');
  });
});

describe('INSTRUCTIONS: machining advice', () => {
  it('is inside what a client that cuts long instructions still reads', () => {
    const line = INSTRUCTIONS.split('\n').find((l) => l.startsWith('- Machining ('))!;
    // Claude Code shows about the first 4096 characters
    expect(INSTRUCTIONS.indexOf(line) + line.length).toBeLessThan(4096);
    for (const part of ['you recommend', 'Hand-offs to another agent']) expect(line).toContain(part);
  });

  it('asks the agent to recommend, to brief other agents, and to claim no check the program does not make', () => {
    for (const part of ['recommend how to make it', 'at least one alternative', 'in its brief', 'never report a part as verified']) expect(MACHINING_RULE).toContain(part);
  });
});

describe('INSTRUCTIONS: fit what a client reads', () => {
  it('is not cut: Claude Code shows about the first 4096 characters', () => {
    expect(INSTRUCTIONS.length).toBeLessThan(4096);
  });

  it('points to every rule topic, and command_reference serves each one', async () => {
    const enumerated = props('command_reference').topic.enum as string[];
    for (const [topic, guide] of Object.entries(TOPIC_GUIDES)) {
      expect(INSTRUCTIONS).toContain(`topic '${topic}'`);
      expect(enumerated).toContain(topic);
      const answer = await callTool({} as never, 'command_reference', { topic });
      expect((answer.content[0] as { text: string }).text).toBe(guide);
    }
  });
});
