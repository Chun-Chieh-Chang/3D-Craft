import { z } from 'zod';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { AssemblySession, MAX_ASSEMBLY_COMPONENTS, MAX_ASSEMBLY_MATES, MAX_ASSEMBLY_MOTIONS } from './assemblySession';
import { RENDER_VIEWS } from './render';
import { AgentError, type CadSession } from './session';
import type { LiveOpen } from '@3db/io';

const name = z.string().min(1).max(256);
const filePath = z.string().min(1);
const number = z.number().finite();
const xyz = z.tuple([number, number, number]);
const pose = z.strictObject({ position: xyz, rotation: z.tuple([number, number, number, number]) });
const source = z.strictObject({ id: name, path: filePath });
const element = z.strictObject({
  kind: z.enum(['face', 'datum']), name,
  fingerprint: z.strictObject({ type: name, size: number, center: xyz, dir: xyz.optional() }).optional(),
});
const end = z.strictObject({ component: name.nullable(), ref: element });
const mateBase = {
  id: name, name, suppressed: z.literal(false).default(false),
  a: end, b: end, align: z.enum(['aligned', 'antiAligned']).optional(),
};
/** Square to each other either way round, so there is no `align` to give. */
const { align: _align, ...squareBase } = mateBase;
const motionDriver = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mate'), mate: name }),
  z.strictObject({ kind: z.literal('turn'), axis: end, a: end, b: end }),
]);
const motionStudy = z.strictObject({
  id: name, name, driver: motionDriver, from: name, to: name, suppressed: z.boolean().default(false),
});
const commands = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('insertComponent'), file: source.optional(),
    component: z.strictObject({ id: name, file: name, instance: z.number().int().positive(), fixed: z.boolean(), placement: pose }) }),
  z.strictObject({ type: z.literal('setFixed'), componentIds: z.array(name).min(1).max(MAX_ASSEMBLY_COMPONENTS), value: z.boolean() }),
  z.strictObject({ type: z.literal('setPlacements'),
    placements: z.array(z.strictObject({ componentId: name, placement: pose })).min(1).max(MAX_ASSEMBLY_COMPONENTS) }),
  z.strictObject({ type: z.literal('insertMate'), mate: z.discriminatedUnion('type', [
    z.strictObject({ ...mateBase, type: z.literal('coincident') }),
    z.strictObject({ ...mateBase, type: z.literal('concentric') }),
    z.strictObject({ ...mateBase, type: z.literal('parallel') }),
    z.strictObject({ ...squareBase, type: z.literal('perpendicular') }),
    z.strictObject({ ...mateBase, type: z.literal('distance'), value: name, flip: z.boolean().optional() }),
  ]) }),
  z.strictObject({ type: z.literal('insertMotion'), motion: motionStudy }),
  z.strictObject({ type: z.literal('setMotion'), motion: motionStudy }),
  z.strictObject({ type: z.literal('deleteMotions'), motionIds: z.array(name).min(1).max(MAX_ASSEMBLY_MOTIONS) }),
]);
const preview = z.strictObject({
  view: z.enum(RENDER_VIEWS).optional(), size: z.number().int().min(64).max(2048).optional(),
}).optional();
const timeoutMsSchema = z.number().finite().min(100).max(300_000).optional();
const options = { preview, interference: z.boolean().optional(), motion: name.optional(), timeout_ms: timeoutMsSchema };
const schemas = {
  assembly_new: z.strictObject({}),
  assembly_open: z.strictObject({ path: filePath, timeout_ms: timeoutMsSchema }),
  assembly_query_elements: z.strictObject({ path: filePath.optional(), component: name.optional() }),
  assembly_apply_commands: z.strictObject({
    commands: z.array(commands).min(1).max(MAX_ASSEMBLY_COMPONENTS + MAX_ASSEMBLY_MATES + MAX_ASSEMBLY_MOTIONS),
    dry_run: z.boolean().optional(), ...options,
  }),
  assembly_inspect: z.strictObject(options),
  assembly_save: z.strictObject({ path: filePath }),
  assembly_export: z.strictObject({ path: filePath, format: z.enum(['step', 'bom_csv']) }),
};
type AssemblyToolName = keyof typeof schemas;
const descriptions: Record<AssemblyToolName, string> = {
  assembly_new: 'Start a separate headless assembly. Save uncommitted work before starting again.',
  assembly_open: 'Reopen and solve a workspace .3dba in the supported headless subset (component patterns and mirrors included). A refusal gives every reason. Save uncommitted work first. Optional timeout_ms (100–300000, default 45000) bounds the isolated worker.',
  assembly_query_elements: 'Discover planar and cylindrical references on a workspace .3dbx source or a component instance. Set exactly one of path or component. A planar face\'s normal points out of the part\'s material (datum planes and sketches keep their own direction).',
  assembly_apply_commands:
    'Solve an atomic batch of component, mate and motion-study operations (insertMotion, setMotion, deleteMotions). Set dry_run with preview, interference or motion to inspect the result before committing. Optional timeout_ms (100–300000, default 45000) terminates the isolated assembly worker on timeout and rolls back atomically. ' +
    // the 2026-11-30 client matrix (assembly-mcp-plan §7): told only "the shoulder face", clients picked the top of the head or align aligned, and
    // the pin came out upside down above the plate or sunk 4 mm into it, every mate reported ok
    'A part resting on another (a pin seated on a plate): mate coincident the two faces that touch, the one whose normal points toward the other part ' +
    '(the underside of a pin\'s shoulder, normal down, onto the plate\'s top face, normal up), with align antiAligned. aligned, or the shoulder face ' +
    'that faces away, also solves with every mate ok but sinks the part into the other or turns it over; read interference together with the poses ' +
    '(clear can mean the part floats). ' +
    'parallel and perpendicular only turn a part, never place it: each joins two planar or cylindrical elements (a plane counts by its normal, a cylinder by its axis), ' +
    'for example two side planes made parallel to stop a pin turning in its hole.',
  assembly_inspect: 'Report assembly poses, the copies patterns and mirrors make, totals (parts placed, volume, box), mate status and defined motion studies; optionally check interference, run a motion study (motion: study id) for frame-by-frame clearance/contact, and render the committed assembly. Optional timeout_ms (100–300000, default 45000) terminates the isolated assembly worker on timeout.',
  assembly_save: 'Write a new editable .3dba referencing workspace .3dbx files. Existing files are kept.',
  assembly_export: 'Write the committed, fully solved assembly as a delivery file: format step (.step/.stp, each source part once, each component and pattern copy at its solved pose, face colors kept) or bom_csv (.csv, the flat parts list the app writes). Existing files are kept.',
};
export const ASSEMBLY_TOOLS = (Object.keys(schemas) as AssemblyToolName[]).map((name): Tool => ({
  name,
  description: descriptions[name],
  inputSchema: z.toJSONSchema(schemas[name], { io: 'input' }) as Tool['inputSchema'],
}));
export const isAssemblyTool = (name: string): name is AssemblyToolName => Object.hasOwn(schemas, name);

const assemblies = new WeakMap<CadSession, AssemblySession>();

/** The assembly session of a part session (one each), made when first asked for. */
export function assemblyOf(session: CadSession): AssemblySession {
  let assembly = assemblies.get(session);
  if (!assembly) {
    assembly = new AssemblySession(session);
    assemblies.set(session, assembly);
  }
  return assembly;
}
const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

/**
 * Calls one assembly tool. `app`: what the open app shows while the live link is connected (ADR 0253), null without one: the tools then work only on
 * the app's assembly, and refuse while it shows a part or a drawing.
 */
export async function callAssemblyTool(session: CadSession, name: AssemblyToolName, raw: unknown, app: LiveOpen['kind'] | null = null): Promise<CallToolResult> {
  if (app !== null && app !== 'assembly') {
    throw new AgentError(`the app is connected and shows ${app === 'part' ? 'a part' : 'a drawing'}: the assembly tools work on the assembly open in the app. Ask the user to open the assembly there, or to end the link to work on workspace assemblies.`);
  }
  const assembly = assemblyOf(session);
  const args = raw === undefined ? {} : raw;
  switch (name) {
    case 'assembly_new':
      schemas.assembly_new.parse(args);
      return json(assembly.newAssembly());
    case 'assembly_open': {
      const a = schemas.assembly_open.parse(args);
      const result = await assembly.open(a.path, a.timeout_ms);
      return { ...json(result), ...(result.opened ? {} : { isError: true }) };
    }
    case 'assembly_query_elements': {
      const a = schemas.assembly_query_elements.parse(args);
      if ((a.path === undefined) === (a.component === undefined)) throw new Error('specify exactly one of path or component');
      return json(await assembly.queryElements(a.path !== undefined ? { path: a.path } : { component: a.component! }));
    }
    case 'assembly_save':
      return json(await assembly.save(schemas.assembly_save.parse(args).path));
    case 'assembly_export': {
      const a = schemas.assembly_export.parse(args);
      return json(await assembly.export(a.path, a.format));
    }
    case 'assembly_apply_commands':
    case 'assembly_inspect': {
      const result = name === 'assembly_apply_commands'
        ? await runApply(assembly, args)
        : await runInspect(assembly, args);
      const reply = json(result.report);
      if (!result.report.valid) reply.isError = true;
      if (result.image) reply.content.push({ type: 'image', mimeType: 'image/png', data: Buffer.from(result.image.png).toString('base64') });
      return reply;
    }
  }
}

function runInspect(assembly: AssemblySession, raw: unknown) {
  const { timeout_ms, ...rest } = schemas.assembly_inspect.parse(raw);
  return assembly.inspect({ ...rest, ...(timeout_ms !== undefined ? { timeoutMs: timeout_ms } : {}) });
}

function runApply(assembly: AssemblySession, raw: unknown) {
  const { commands, dry_run, timeout_ms, ...rest } = schemas.assembly_apply_commands.parse(raw);
  return assembly.apply(commands, dry_run === true, { ...rest, ...(timeout_ms !== undefined ? { timeoutMs: timeout_ms } : {}) });
}
