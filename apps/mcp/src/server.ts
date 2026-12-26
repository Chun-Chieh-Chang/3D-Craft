/**
 * The MCP server (ADR 0237): the tools an AI agent such as Claude Code uses to build, check, look at and save a part. Each tool is a thin layer over
 * `CadSession`, which does the work and the checks. A refusal comes back as a tool error with the reason (`isError`), never as a silent change.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { ASSEMBLY_TOOLS, assemblyOf, callAssemblyTool, isAssemblyTool } from './assemblyTools';
import type { LiveAssembly } from './assemblySession';
import { AgentError, EXPORT_FORMATS, messageOf, type CadSession, type ElementQuery, type ExportFormat } from './session';
import { RENDER_VIEWS, renderView, type RenderOptions } from './render';
import { commandReference, exampleReference, INSTRUCTIONS, MACHINING_RULE, TOPIC_GUIDES, typeReference } from './reference';
import { isTrap } from '@3db/kernel';
import type { LiveBridge } from './bridge';
import { CAD_TOOLS, callCadTool } from './cadTools';
import { DRAWING_TOOLS, callDrawingTool, isDrawingTool } from './drawingTools';
import { OUTLINE_TOOLS, callOutlineTool, isOutlineTool } from './outlineTools';
import { parseVerify2dChecks, verifyPartAgainst2d } from './verify2d';

const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } as const;
const path = { type: 'string', description: 'A file path relative to the workspace folder.' } as const;
const viewProps = { view: { type: 'string', enum: [...RENDER_VIEWS] }, dir: vec3, up: vec3, size: { type: 'integer', minimum: 64, maximum: 2048 }, hidden: { type: 'boolean', description: 'Hidden edges as thin grey lines.' }, center: { ...vec3, description: 'Close-up: a model point (mm) the picture is centred on, given with width.' }, width: { type: 'number', exclusiveMinimum: 0, description: 'Close-up: how many mm across the square picture shows round center, as a detail view of a drawing does.' } } as const;

export const TOOLS: Tool[] = [
  ...ASSEMBLY_TOOLS,
  ...CAD_TOOLS,
  ...DRAWING_TOOLS,
  ...OUTLINE_TOOLS,
  { name: 'part_new', description: 'Starts a new, empty part (the open part is closed without saving).', inputSchema: { type: 'object', properties: {} } },
  { name: 'part_open', description: 'Opens a .3dbx part file from the workspace folder and rebuilds it.', inputSchema: { type: 'object', properties: { path }, required: ['path'] } },
  { name: 'part_save', description: 'Saves the part as a .3dbx file (to its own file when no path is given).', inputSchema: { type: 'object', properties: { path } } },
  { name: 'part_summary', description: 'The part as built: every feature with its status, the bodies, the volume, area, center of mass and box.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'part_verify_against_2d',
    description:
      'Projects the open 3D part onto orthographic views using the native OCCT kernel and verifies 2D engineering drawing callouts (width, height, diameter, radius, angle, includedAngle, distance, and optional feature count) against the actual projected geometry. Each callout takes the nearest value anywhere in the view: measuredOn names the faces it was read from and where it is in the view (x right, y up, mm), so check that it is the feature the callout points at, or give near and within to look only there. angle is one slanted line against the horizontal or vertical of the view (a 45° flank); the angle between two flanks that a drawing writes at a point, a countersink or a V is includedAngle (a cone seen from the side gives its whole apex angle). Returns pass/fail per callout, exact measured values and deviations, view bounding boxes, and optional rendered PNGs for visual comparison. The report fails as a whole, whatever the callouts, when the mesh of the part is not closed: a face with no triangles (meshIntegrity.unmeshedFaces) or a torn one (meshIntegrity.openEdges, edges one triangle alone uses), or when any active sketch is not fully defined (sketchHygiene.pass is false: dof > 0 or constraints empty). It checks the sizes written on the drawing only: the shape of a view (a profile, a contour no callout fixes) is checked with part_outline_reference and part_verify_outline.',
    inputSchema: {
      type: 'object',
      properties: {
        checks: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Callout description from the 2D drawing.' },
              view: { type: 'string', enum: ['front', 'back', 'top', 'bottom', 'left', 'right'] },
              kind: { type: 'string', enum: ['width', 'height', 'diameter', 'radius', 'angle', 'includedAngle', 'distance'] },
              nominal: { type: 'number', description: 'Nominal target value (mm, or degrees for angle and includedAngle).' },
              tolerance: { type: 'number', description: 'Allowed absolute tolerance (default 0.05 mm or 0.1 deg).' },
              count: { type: 'integer', minimum: 1, description: 'Expected number of matching features (e.g. 4 for 4xØ9).' },
              axis: { type: 'string', enum: ['x', 'y'], description: "Measurement axis (required for kind='distance'): the axis of the view. The pairs may be parallel faces, but also the extreme ends of the view's own edges and vertices (a width across two corners or an arc's tangent extremes)." },
              near: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Only features whose place is within `within` mm of this point of the view (x right, y up, mm, as measuredOn.at gives). For diameter, radius, angle and includedAngle.' },
              within: { type: 'number', exclusiveMinimum: 0, description: 'The radius (mm) round near; given with near.' },
            },
            required: ['label', 'view', 'kind', 'nominal'],
          },
        },
        pictures: { type: 'boolean', description: 'Also return orthographic rendered PNGs of each checked view (default false).' },
      },
      required: ['checks'],
    },
  },
  {
    name: 'command_reference',
    description: "The TypeScript source of what commands take. topic 'commands': the Command union; 'types': the named types (Feature, SketchEntity, ExtrudeFeature, DrawingCommand, Dimension, DrawingRef, ...); 'example': a worked example; 'drawing', 'rebuild', 'assembly': the rules to read before that kind of task.",
    inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: ['commands', 'types', 'example', ...Object.keys(TOPIC_GUIDES)] }, names: { type: 'array', items: { type: 'string' }, description: "Type names, for topic 'types'." } }, required: ['topic'] },
  },
  {
    name: 'apply_commands',
    description:
      'Applies commands to the part as one transaction and rebuilds it. The batch is kept only when every command applies, no feature breaks, and every new or modified sketch passes sketchHygiene (fully defined at dof 0 with real driving dimensions and no fix/block shortcuts; pass allow_underdefined: true only when intentionally saving a work-in-progress draft). dry_run: never kept, shows the result and hygiene diagnostics. preview: a picture of the result too (as render_view takes it). timeout_ms: optional rebuild time budget in ms (100–300000, default 45000); exceeding it terminates the isolated rebuild worker (even mid-feature), rolls back atomically, and returns timedOut: true with featureMs completed so far.',
    inputSchema: { type: 'object', properties: { commands: { type: 'array', items: { type: 'object' }, minItems: 1 }, dry_run: { type: 'boolean' }, allow_underdefined: { type: 'boolean' }, timeout_ms: { type: 'number', minimum: 100, maximum: 300000 }, preview: { type: 'object', properties: viewProps } }, required: ['commands'] },
  },
  { name: 'undo', description: 'Takes back the last batch that was kept.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'recognize_features',
    description:
      'Replaces an imported body (a STEP or IGES file read into the part) by native, fully defined sketches, extrusions, revolves, holes (straight, counterbore, countersink), fillets and chamfers that rebuild the same solid: checked against it (volume, area and the volume not shared within 1e-6 relative) and kept as one batch, which undo takes back. Freeform or drafted faces, several solids, or anything else that cannot be rebuilt the same is refused with the reason and nothing changes.',
    inputSchema: { type: 'object', properties: { feature: { type: 'string', description: "The id of the importedBody feature (part_summary lists the features)." }, approximate_splines: { type: 'boolean', description: 'Make the spline outline of an extrusion of arcs. The result is then close to the original, not the same: read recognized.approximation for the bound and the measured distance. Off unless asked for.' } }, required: ['feature'] },
  },
  {
    name: 'query_elements',
    description: "Faces, edges or vertices of the part as built, with the 'ref' a command takes (copy it as is). Filter by type (plane, cylinder, line, circle, ...), by direction (a planar face's outward normal, or a straight edge's direction, within 1 degree) and by body.",
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['face', 'edge', 'vertex'] }, type: { type: 'string' }, direction: vec3, body: { type: 'string' }, limit: { type: 'integer', minimum: 1 } }, required: ['kind'] },
  },
  {
    name: 'render_view',
    description: 'A shaded picture of the part with its visible edges (PNG), from a named view or from a direction of your own.',
    inputSchema: { type: 'object', properties: viewProps },
  },
  {
    name: 'export_file',
    description: "Writes the part's own bodies to the workspace folder: STEP AP214 with colors, binary STL in mm, 3MF for 3D printing (y up in the model is z up in the file), OBJ in mm (face colors in an .mtl beside it) or GLB (metres, y up, face colors).",
    inputSchema: { type: 'object', properties: { path, format: { type: 'string', enum: [...EXPORT_FORMATS] } }, required: ['path', 'format'] },
  },
  {
    name: 'rebuild_events',
    description: 'The last rebuilds of the part (newest last): what caused each, whether it was kept, which features failed, the volume. Each is also sent as a log notification when it happens.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } } },
  },
  {
    name: 'live_status',
    description:
      "The live link to the open 3D-Craft app (ADR 0238). Not connected: give the user the connection code to type into the app (AI 控制…, in the 工具 menu). Connected: your batches are applied to the part or assembly on the user's screen as one undo step each, and the user's own changes come back to you. open says which document the app shows.",
    inputSchema: { type: 'object', properties: {} },
  },
  { name: 'session_status', description: 'The kernel heap (bytes), the shapes the session holds, and how many times the kernel was loaded again because its heap grew.', inputSchema: { type: 'object', properties: {} } },
];

const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] });
const refused = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

/** The arguments as an object, with no keys other than those the tool knows: a misspelt key is refused, not ignored. */
function argsOf(tool: Tool, raw: unknown): Record<string, unknown> {
  const args = raw === undefined ? {} : raw;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new AgentError('the arguments must be an object');
  const known = Object.keys((tool.inputSchema.properties ?? {}) as object);
  for (const k of Object.keys(args)) if (!known.includes(k)) throw new AgentError(`${tool.name} takes no argument ${k}${known.length ? ` (it takes ${known.join(', ')})` : ''}`);
  for (const k of (tool.inputSchema.required ?? []) as string[]) if (!(k in args)) throw new AgentError(`${tool.name} needs ${k}`);
  return args as Record<string, unknown>;
}

const label = (n: number) => `AI: ${n} command${n === 1 ? '' : 's'}`;

/** What a refusal of the app means for the agent. */
function appRefusal(r: { reason: string; message: string }): string {
  const why: Record<string, string> = {
    conflict: 'the user changed the document in the meantime; read it again (part_summary or assembly_inspect) and send the batch again if it still fits',
    busy: "the user is editing a sketch, a feature or an assembly's PropertyManager; wait until they finish, then send it again",
    notPart: 'the app shows an assembly or a drawing, not the part',
    wrongDocument: 'the app no longer shows an assembly',
    invalid: 'a command failed in the app',
  };
  return `${why[r.reason] ?? r.reason} (${r.message})`;
}

/** The app's assembly as the assembly session works on it (ADR 0253): batches and undo go to the app, part files come from it. */
function liveAssembly(live: LiveBridge): LiveAssembly {
  return {
    blobs: live.received,
    read: (path) => live.readFile(path),
    apply: async (commands) => {
      const r = await live.request({ kind: 'apply', target: 'assembly', commands, label: label(commands.length) });
      if (!r.ok) throw new AgentError(appRefusal(r));
    },
    undo: async () => {
      const r = await live.request({ kind: 'undo', target: 'assembly' });
      if (!r.ok) throw new AgentError(appRefusal(r));
    },
  };
}

/** Tools that do not use the open part: they answer whatever the app shows. */
const ANY_DOCUMENT = new Set(['command_reference', 'live_status', 'session_status', 'rebuild_events', 'undo']);

/** Calls one tool. Exported so that tests drive it the same way the transport does. `live`: the link to the open app, when there is one (ADR 0238). */
export async function callTool(
  session: CadSession,
  name: string,
  raw: unknown,
  live: LiveBridge | null = null,
  onProgress?: (p: { progress: number; total: number; message: string }) => void,
): Promise<CallToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return refused(`no tool ${name}`);
  try {
    // what the app sent before this call is in the copies first: its part, and the assembly it shows (ADR 0253)
    const pending = live?.takePending();
    if (pending) await session.load(pending.doc, pending.blobs);
    const linked = live?.connected === true;
    const shows = linked ? live!.open : null;
    assemblyOf(session).follow(linked ? liveAssembly(live!) : null, shows?.kind === 'assembly' ? { doc: shows.doc, sources: shows.sources, fresh: pending !== null && pending !== undefined } : null);
    if (isAssemblyTool(name)) return await callAssemblyTool(session, name, raw, shows?.kind ?? null);
    // the drawing tools work on the drawing of the session's part and its file, whatever the app shows (ADR 0256)
    if (isDrawingTool(name)) return await callDrawingTool(session, name, raw);
    if (isOutlineTool(name)) {
      if (name === 'part_verify_outline' && shows && shows.kind !== 'part') {
        throw new AgentError(`the app is connected and shows ${shows.kind === 'assembly' ? 'an assembly' : 'a drawing'}; part_verify_outline works on a part open in the app`);
      }
      return await callOutlineTool(session, name, raw);
    }
    if (shows && shows.kind !== 'part' && !ANY_DOCUMENT.has(name)) {
      throw new AgentError(`the app is connected and shows ${shows.kind === 'assembly' ? 'an assembly: use the assembly_* tools' : 'a drawing'}; the part tools work on a part open in the app`);
    }
    const a = CAD_TOOLS.some((t) => t.name === name) ? (raw ?? {}) as Record<string, unknown> : argsOf(tool, raw);
    if (CAD_TOOLS.some((t) => t.name === name)) return await callCadTool(session, name, a, linked ? async (commands) => {
      const result = await live!.request({ kind: 'apply', target: 'part', commands, label: label(commands.length) });
      if (!result.ok) throw new AgentError(appRefusal(result));
    } : undefined);
    switch (name) {
      case 'part_new':
        if (linked) throw new AgentError('the app is connected: you work on the part open in it. The user opens another part there, or ends the link.');
        return json({ ...(await session.newPart()), machining: MACHINING_RULE });
      case 'part_open':
        if (linked) throw new AgentError('the app is connected: you work on the part open in it. The user opens another part there, or ends the link.');
        return json(await session.open(a.path as string));
      case 'part_save':
        return json(await session.save(a.path as string | undefined));
      case 'part_summary':
        return json(session.summary(undefined, true));
      case 'command_reference': {
        if (a.topic === 'commands') return { content: [{ type: 'text', text: commandReference() }] };
        if (a.topic === 'example') return { content: [{ type: 'text', text: exampleReference() }] };
        if (a.topic === 'types') {
          const names = a.names;
          if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === 'string')) throw new AgentError("topic 'types' needs names: a list of type names");
          return { content: [{ type: 'text', text: typeReference(names as string[]) }] };
        }
        if (typeof a.topic === 'string' && Object.hasOwn(TOPIC_GUIDES, a.topic)) return { content: [{ type: 'text', text: TOPIC_GUIDES[a.topic as keyof typeof TOPIC_GUIDES] }] };
        throw new AgentError(`topic must be commands, types, example, ${Object.keys(TOPIC_GUIDES).join(', ')}, not ${JSON.stringify(a.topic)}`);
      }
      case 'apply_commands': {
        if (a.dry_run !== undefined && typeof a.dry_run !== 'boolean') throw new AgentError('dry_run must be true or false');
        if (a.allow_underdefined !== undefined && typeof a.allow_underdefined !== 'boolean') throw new AgentError('allow_underdefined must be true or false');
        if (a.timeout_ms !== undefined && (typeof a.timeout_ms !== 'number' || !Number.isFinite(a.timeout_ms) || a.timeout_ms < 100 || a.timeout_ms > 300_000)) {
          throw new AgentError('timeout_ms must be a finite number between 100 and 300000');
        }
        if (a.preview !== undefined && (typeof a.preview !== 'object' || a.preview === null || Array.isArray(a.preview))) throw new AgentError('preview must be an object of render_view options ({} for the isometric view)');
        const options = a.preview as RenderOptions | undefined;
        const gate = linked
          ? async (commands: unknown[]) => {
              const r = await live!.request({ kind: 'apply', target: 'part', commands: commands as never, label: label(commands.length) });
              if (!r.ok) throw new AgentError(appRefusal(r));
            }
          : undefined;
        const report = await session.apply(a.commands, {
          dryRun: a.dry_run === true,
          enforceSketchHygiene: a.allow_underdefined !== true,
          ...(a.timeout_ms !== undefined ? { timeoutMs: a.timeout_ms as number } : {}),
          ...(onProgress ? { onProgress } : {}),
          ...(options ? { preview: () => renderView(session, options) } : {}),
          ...(gate ? { gate } : {}),
        });
        const { preview, ...rest } = report;
        const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(preview && 'error' in preview ? { ...rest, preview } : rest, null, 1) }];
        if (preview && !('error' in preview)) content.push({ type: 'image', data: Buffer.from(preview.png).toString('base64'), mimeType: 'image/png' });
        return { content, ...(report.error && (!report.dryRun || report.timedOut) ? { isError: true } : {}) };
      }
      case 'recognize_features': {
        const gate = linked
          ? async (commands: unknown[]) => {
              const r = await live!.request({ kind: 'apply', target: 'part', commands: commands as never, label: 'AI: recognize features' });
              if (!r.ok) throw new AgentError(appRefusal(r));
            }
          : undefined;
        if (a.approximate_splines !== undefined && typeof a.approximate_splines !== 'boolean') return refused('approximate_splines must be true or false');
        const report = await session.recognize(a.feature, { ...(gate ? { gate } : {}), approximateSplines: a.approximate_splines === true });
        return { ...json(report), ...(report.error ? { isError: true } : {}) };
      }
      case 'undo':
        if (shows?.kind === 'assembly') return json(await assemblyOf(session).undoLive());
        if (shows?.kind === 'other') throw new AgentError('the app shows a drawing: there is no batch of yours to take back there');
        return json(
          await session.undo(
            linked
              ? async () => {
                  const r = await live!.request({ kind: 'undo', target: 'part' });
                  if (!r.ok) throw new AgentError(appRefusal(r));
                }
              : undefined,
          ),
        );
      case 'live_status':
        return json(
          live
            ? { listening: true, connected: linked, code: live.code, ...(linked ? { appVersion: live.version, open: live.open.kind } : { tell: 'In 3D-Craft: 工具 → AI 控制…, type this code, then 連線.' }) }
            : { listening: false, why: 'the live link is off (THREEDB_LIVE=off)' },
        );
      case 'query_elements':
        return json(session.elements(a as unknown as ElementQuery));
      case 'part_verify_against_2d': {
        const checks = parseVerify2dChecks(a.checks);
        const report = verifyPartAgainst2d(session, checks);
        const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(report, null, 1) }];
        if (a.pictures === true) {
          const uniqueViews = [...new Set(checks.map((c) => c.view))];
          for (const view of uniqueViews) {
            const pic = await renderView(session, { view, hidden: true, size: 768 });
            content.push({ type: 'image', data: Buffer.from(pic.png).toString('base64'), mimeType: 'image/png' });
          }
        }
        return { content };
      }
      case 'render_view': {
        const r = await renderView(session, a as RenderOptions);
        return {
          content: [
            { type: 'image', data: Buffer.from(r.png).toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: JSON.stringify({ width: r.width, height: r.height, lookingAlong: r.axes.dir, up: r.axes.up }) },
          ],
        };
      }
      case 'export_file': {
        return json(await session.exportFile(a.path as string, a.format as ExportFormat));
      }
      case 'rebuild_events': {
        const limit = a.limit ?? 10;
        if (!(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= 50)) throw new AgentError(`limit must be a whole number from 1 to 50, not ${String(limit)}`);
        return json(session.events.slice(-(limit as number)));
      }
      case 'session_status':
        return json({ heapBytes: session.heapBytes(), liveShapes: session.liveShapes(), kernelRestarts: session.restarts });
    }
    return refused(`no tool ${name}`);
  } catch (e) {
    if (isTrap(e)) await session.recoverFromCrash().catch(() => undefined);
    return refused(messageOf(e));
  }
}

/** Runs jobs one at a time, in order: the tool calls and what the app sends share one part and one kernel. */
export function serial(): <T>(job: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return (job) => {
    const run = queue.then(job);
    queue = run.catch(() => undefined);
    return run;
  };
}

export function createServer(session: CadSession, version: string, live: LiveBridge | null = null, run = serial()): Server {
  const server = new Server({ name: '3d-craft', version }, { capabilities: { tools: {}, logging: {} }, instructions: INSTRUCTIONS });
  // every rebuild as it happens (a notification; the client may show it or not): rebuild_events has the same, to ask for
  session.onEvent = (event) => {
    server.sendLoggingMessage({ level: event.failed.length && event.committed ? 'warning' : 'info', logger: 'rebuild', data: event }).catch(() => undefined);
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  // one call at a time: the session has one part and one kernel, and a batch must not see another half done
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const progressToken = request.params._meta?.progressToken;
    const onProgress =
      progressToken !== undefined
        ? (p: { progress: number; total: number; message: string }) => {
            server.notification({ method: 'notifications/progress', params: { progressToken, progress: p.progress, total: p.total, message: p.message } }).catch(() => undefined);
          }
        : undefined;
    return run(() => callTool(session, request.params.name, request.params.arguments, live, onProgress));
  });
  return server;
}
