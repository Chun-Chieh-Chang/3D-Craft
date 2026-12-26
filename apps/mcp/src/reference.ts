/**
 * What the agent reads to write commands (ADR 0237): the TypeScript source of the command union, of the document types and of the drawing types, taken from the source
 * files when the server is built. There is no second description to keep in step with the code: the reference is the code. (A JSON Schema made from the types
 * would need the compiler's API, which TypeScript 7 does not offer to JavaScript.)
 */
import commandsSource from '../../../packages/model/src/commands.ts?raw';
import drawingSource from '../../../packages/model/src/drawing.ts?raw';
import annotationsSource from '../../../packages/model/src/drawingAnnotations.ts?raw';
import modelWordsSource from '../../../packages/model/src/drawingModelWords.ts?raw';
import cadSource from '../../../packages/model/src/drawingCad.ts?raw';
import idsSource from '../../../packages/model/src/ids.ts?raw';
import generalToleranceSource from '../../../packages/model/src/generalTolerance.ts?raw';
import schemaSource from '../../../packages/model/src/schema.ts?raw';
import i18nSource from '../../../packages/i18n/src/index.ts?raw';
import { PLATE_WITH_HOLE, PLATE_WITH_HOLE_VOLUME } from './examples';

const SOURCES = [schemaSource, commandsSource, drawingSource, annotationsSource, modelWordsSource, cadSource, idsSource, generalToleranceSource,
  // of the translations only the one type a drawing command uses
  declaration('Locale', i18nSource) ?? ''];

/** The declaration `interface name` or `type name`, exported or not (`DimensionCommon` is not), with the comment above it, or null. */
export function declaration(name: string, source: string): string | null {
  const lines = source.split('\n');
  const head = new RegExp(`^(export )?(interface|type) ${name.replace(/[^A-Za-z0-9_]/g, '')}\\b`);
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return null;
  let from = at;
  if (lines[at - 1]?.trim().endsWith('*/')) {
    while (from > 0 && !lines[from - 1]!.trim().startsWith('/**')) from--;
    from--;
  }
  // an interface ends where its braces close (it may be one line); a type alias at its semicolon
  const braced = /^(export )?interface /.test(lines[at]!);
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    // a comment's words do not count: its brackets and its full stops are prose
    const code = lines[i]!.trim().startsWith('*') || lines[i]!.trim().startsWith('/*') ? '' : lines[i]!.replace(/\/\/.*$|\/\*.*?\*\//g, '');
    for (const ch of code) {
      if ('{(['.includes(ch)) depth++;
      else if ('})]'.includes(ch)) depth--;
    }
    const end = code.trimEnd();
    if (depth <= 0 && end.endsWith(braced ? '}' : ';')) return lines.slice(from, i + 1).join('\n');
  }
  return lines.slice(from).join('\n');
}

/** The names of every type these files declare: what `typeNames` may ask for. */
export const TYPE_NAMES: string[] = SOURCES.flatMap((s) => [...s.matchAll(/^(?:export )?(?:interface|type) ([A-Za-z0-9_]+)/gm)].map((m) => m[1]!)).sort();

export function commandReference(): string {
  return declaration('Command', commandsSource) ?? 'Command union not found';
}

/** The names `commands.ts` imports under another name (`Draft as WallDraft`): a command is written with the local name, the source declares the other. */
const ALIASES = new Map<string, string>(
  [...commandsSource.matchAll(/^import [^;]*?;/gm)].flatMap((i) => [...i[0].matchAll(/\b([A-Za-z0-9_]+) as ([A-Za-z0-9_]+)\b/g)]).map((m) => [m[2]!, m[1]!] as [string, string]),
);

export function typeReference(names: readonly string[]): string {
  return names
    .map((asked) => {
      const n = ALIASES.get(asked) ?? asked;
      for (const s of SOURCES) {
        const d = declaration(n, s);
        if (d) return d;
      }
      return `// ${asked}: no such type. Known types: ${TYPE_NAMES.join(', ')}`;
    })
    .join('\n\n');
}

export function exampleReference(): string {
  return [
    '// A 60 x 40 x 10 plate with a 10 mm hole through it. apply_commands with this array builds it;',
    `// its volume is then ${PLATE_WITH_HOLE_VOLUME.toFixed(4)} mm^3 (60*40*10 - pi*5^2*10).`,
    JSON.stringify(PLATE_WITH_HOLE, null, 1),
  ].join('\n');
}

/** The whole requirement, sent where an agent starts a part (part_new): clients may cut long server instructions. */
export const MACHINING_RULE = 'For a part that is to be made (from a photo or a drawing; skip this when the user only wants the shape): before modelling, recommend how to make it. Give the method (turning, milling, sheet metal, moulding, printing), the stock, and an operation list (number, method, features made, clamping face or datum), with your reasons and at least one alternative and its trade-off; do not only ask the user. Ask what equipment, quantity and material they have when it changes the advice, mark what you assumed or inferred, and get their agreement. Then order the features like the operations, make one folder per operation instead of per region, and write setFeatureNote { featureId, comment: <clamping face or tool>, tag: <method> }. Where the model cannot follow that order, keep the geometry right and state the real order in that feature\'s comment and to the user. If you hand any of this to another agent, put this requirement and the agreed list in its brief. The program has no stock, fixture or tool model and checks no tool access, inside corner radius or clamping: never report a part as verified to be machinable.';

/** The rules of one kind of task, served by command_reference: they are too long for the server instructions, which clients cut (about 4096 characters). */
export const TOPIC_GUIDES = {
  drawing: `Engineering drawings of the open part, made with the user (ADR 0256). The rule: the drawing must fully determine every size of the part, meet every annotation the user asks for, and you create the views, sections and dimensions yourself.
1. The part must be saved (part_save) first: the drawing refers to its file.
2. drawing_plan: show the user the pictures of the best main directions with one line each on why (the metrics), and ask the one question it gives (usually only which main view, or 「照建議」). Do not ask about anything the plan already settles.
3. drawing_create with the user's choice (or the plan's). Look at the picture and read drawing.checks: coverage.complete must be true; when it is not, coverage lists what is not determined (a place along a way, a round's size, a slant). Add those (drawing_complete, or drawing_apply for a chamfer or angle dimension) and say plainly what still is not determined and why.
4. The user adds tolerances and annotations in words at any time: drawing_tolerance (「Ø10 加 H7」, 「長度 ±0.05」: the dimension by its text or id), drawing_annotate (surface finish Ra, geometric tolerance with datums, datum letters, notes; the element by its ref from drawing_inspect, or by a dimension of it). Use drawing_inspect to find which plane is meant (its 'end' says which side of the view it is).
5. Every change is saved to the .3dbd at once and comes back with the checks and a picture: look at it, and fix overlaps (drawing_apply setDimension offset) before you report.
6. drawing_export writes PDF, DXF or SVG for the user. A drawing of several pages: the PDF holds every page; DXF and SVG are one file per page (files lists them). drawing_inspect gives each item its page; drawing_apply takes pageIndex for commands on a page other than the first.`,
  rebuild: `Rebuilding a part from a 2D drawing the user gives you. Read the drawing before you build, and write down what you read:
- Title block and notes first: the units (convert a drawing in inches, and say so), the projection (first or third angle), the general tolerances, notes such as TYP, n PLCS and REF, and every view, section and detail view with its scale.
- Decide the form of each feature from at least two views, never from one outline. A V or a slope seen in one view is a cone when the view along its axis shows a circle, and two flats (a wedge) when it shows straight edges. A size marked Ø, a centre line through the outline, or a circle in the end view mean a form turned about that axis: build it with a revolve (boss or cut, 360°) about the axis, not with straight cuts. When the views that would decide the form are missing or unreadable, the form is an estimate: say so and ask the user.
- Read a small feature (a point, a groove, a run-out, a dimple) from its detail view, cropped or zoomed to it; verify subtracted depths (e.g. step minus lip) and whether a bottom is a circular arc/sphere or flat before the first commit. With a vector PDF, compare the numbers you read with the PDF's text. When an external PDF MCP (such as pdfcraft) is available, render each page at 300–600 DPI to inspect views and detail callouts visually, and cross-check numbers with region text extraction (symbols or stacked +/- tolerances can drop characters in raw text layers, so always verify against the rendered image).
- Check each chain of sizes against the overall size it adds up to.
- Choose the lightest modeling strategy before writing commands (Symmetry & Surface-Patch heuristic):
  - Check for 3-plane symmetry first: model one 1/8 octant and finish with mirror (bodies) rather than repeating heavy booleans on all 8 corners.
  - When the drawing shows seam lines, title cues (such as Surface-*), or flat-to-curved corner patches, build with surface patches (offsetSurface with distance "0" to copy faces in place, flatSurface directly from a closed sketch or edge loop, fillSurface with per-edge edgeContinuity when mixing G1 tangent and C0 contact edges, knit into a solid, then setBody if you want to override the default knit solid name) instead of expensive drafted spline extrudes or sphere intersections.
- Give the user, with the proposal, a table of the features: the form, the views it was read from, each size with the view it was read in, and what is uncertain.
- Model with engineering design intent (simple sketches, more features):
  - Drive the primary drawing dimensions from variables (addVariable), and group features into logical folders (arrange).
  - Keep each sketch focused on one feature intent: never pack an outer bounding-box frame + multi-quadrant island into one giant sketch; draw one side or half-profile and use mirror or pattern for symmetric or repeated geometry.
  - Never pre-compute tangent or intersection coordinates in code and drop them in with constraints: [] or fix/block shortcuts: use real tangent, tangentInternal, symmetric, coincident, equal, and variable-driven driving dimensions (distance, distanceX, distanceY, radius, diameter, angle) so PlaneGCS solves exact geometry at dof: 0. apply_commands rejects committing any new or modified sketch that fails sketchHygiene (unconstrained, under_defined, fixed_geometry, or no_dimensions), and part_verify_against_2d fails the whole report until every active sketch passes sketchHygiene.pass.
  - Never damage an existing barrel or wall with an oversized cut and patch it back with a later boss.
- After each operation, render the part from the direction of the drawing's view that shows that feature (and all 6 orthographic views when features sit on every side) and compare the shapes, not only the numbers. Read both featureVolumes and featureMs returned by apply_commands (and after.rebuildMs / after.features[].ms): a feature that reports ok and changes no volume (noEffect), or a volume far from what its sizes give, did not make what you meant; a single feature taking several seconds is an early warning to switch strategy (e.g. symmetry, chaining mirror/pattern seeds, or surface patches) before queuing a large batch. You can pass timeout_ms to apply_commands to bound speculative dry_run batches cleanly (returns timedOut: true with completed featureMs without stalling the session).
- To see a small feature of the part, give render_view (or the preview of apply_commands) center, a model point in mm, and width, the mm across, as the drawing's detail view does. A close-up only crops the picture: material in front of the point still hides it, so look from a direction where nothing is in front (the direction of the detail view, or another).
Build the part with the commands above, then check it against the drawing in two ways that do not replace each other; a picture only ever checks, it never makes geometry:
1. Callouts: part_verify_against_2d takes the sizes written on the drawing (width, height, diameter, radius, angle, distance, a count) per orthographic view and measures them on the real projection. It also fails the whole report when the mesh of the part is not closed. An angle written between two faces of one feature (a needle point, a V groove) is checked as includedAngle, not angle: angle is one line against the view's axes, so a 35° point has 17.5° flanks and never passes as 35. Read measuredOn on every value (the features and the place in the view each number was measured on), and give near with within to look only there. A cone is measured from the model, so it verifies even when later cuts left no slant to read. Check every angle in two views.
2. Outline, one view at a time, for a view whose shape matters (a profile, a slot, a contour no callout fixes). The drawing must be a PNG, JPEG or vector PDF in the workspace (PDF paths are read as vectors, not rasterised): part_outline_reference extract (use page for multi-page PDFs, crop to isolate one view from sheet borders/title blocks, and minLineWidth when thin hatch/dimension lines share a thicker outline; for scanned PDFs or dense same-width cross-hatching, render that view to a 300 DPI PNG and extract as a raster; it writes candidate outer contours and an overlay to look at), calibrate (at least two pixel-to-model point pairs; say reflection: true when the view is mirrored), confirm (the candidate ids you checked on the overlay: candidates stay needs_review until you do). Then part_verify_outline with that sidecar and the same view (front, back, top, bottom, left, right or isometric; dir and up for another direction). Do this for each view that you check.
3. Read the outline report, not just its verdict: unmatchedReference and unmatchedActual (a contour on one side only), hausdorff and chamfer against the tolerance (default 0.5 mm), the length outside the tolerance band, and the mismatch clusters, which say where. A smooth join can split one contour into several, and the report lists those as unmatched; it does not merge them. A failed check is a report, the part is unchanged: say which view, how far and where, then change the part and verify again. Do not widen the tolerance to make a view pass, and do not call a view verified that you did not run.
4. The calibration points come from sizes on the drawing; a scale you guessed is an estimate (see Estimates), and so is a view whose outline you did not confirm.`,
  assembly: `For assemblies, start with assembly_new. Use assembly_query_elements on .3dbx sources to discover persistent face and plane references. Use assembly_apply_commands with dry_run, preview and interference to review component poses, remaining degrees of freedom and overlaps. Mates: coincident, concentric, distance, parallel and perpendicular; the last two only turn a part (parallel side planes stop a pin turning in its hole). Motion studies can be created/edited/deleted with insertMotion, setMotion and deleteMotions (driving a distance mate in mm or a turn about an axis in degrees) and swept for clearance/contact with assembly_inspect({ motion: '<studyId>' }). An assembly made in the app may have component patterns and mirrors: their copies are listed under patterns with ids like pin@pattern1#2, and are in the totals, interference, preview, motion studies, STEP and parts list. A copy follows its seed, so move, fix, mate or query the seed. You cannot create or change a pattern. A pattern with a problem has no copies: interference and motion list it in unchecked, and exports are refused. At most 32 components, and 256 components and copies together. After confirmation, apply the same batch and save with assembly_save. A successful solve can still report interference. While the live link is connected and the app shows an assembly (live_status), the assembly tools work on that assembly instead: source paths are relative to its folder and read from the app, a kept batch is applied in the app as one undo step, undo takes back your last batch, and the user opens and saves files (assembly_new, assembly_open and assembly_save are refused).`,
};

/** How to work with the part, sent to the agent when it connects. */
export const INSTRUCTIONS = `3D-Craft is a parametric CAD program. Part and headless assembly work each have their own session.

Read the rules of these tasks before you start them, with command_reference:
- topic 'drawing' before any engineering drawing (drawing_* tools);
- topic 'rebuild' before rebuilding a part from a 2D drawing the user gives you;
- topic 'assembly' before the assembly_* tools.

Rules of the model:
- Machining (a part to be made, from a photo or a drawing; skip for shape only): you recommend the method, stock and operation list with clamping faces, with reasons and one alternative; mark assumptions, get the user's OK, then order the features that way. Hand-offs to another agent must carry this requirement and the agreed list.
- Units are mm and degrees. The model's y axis is up. Datum planes: plane:front (normal +z), plane:top (normal +y), plane:right (normal +x).
- A sketch's entities are points, lines, circles, arcs, ... that refer to points by id. Dimensions are expressions (strings) like "60" or "W/2".
- Make every sketch fully defined (dof 0): fix each point with relations and dimensions; '@origin' is the sketch origin.
- Every id in the part must be unique, and so must every feature name: an insertFeature or renameFeature with a name another feature has is refused, and the error offers a free one. Insert a new feature with { type: 'insertFeature', index: <number of features>, feature }.
- Estimates: a value you guessed (from a photo, a common size, a standard you could not read) is an estimate. Put such sizes in variables (addVariable) and mark them { estimate: true } on the variable, or setFeatureNote { featureId, estimate: true } on a feature whose geometry is guessed; the tree shows the mark and the user can list them. Never write 估, est or (估) into a name: clear the mark (estimate: false) when the user gives a measured value.
- Design intent: drive the main sizes from variables; build a repeated feature once and repeat it with a pattern (circular: def { mode: 'circular', axis, count, angle, equal: true }, where axis is a refAxis feature or a straight edge, not the origin's axes: e.g. a refAxis { mode: 'planes', plane: plane:front, plane2: plane:right } is the Y axis; seeds can be extrude, revolve, sweep, loft, hole, fillet, chamfer ...; cuts repeat reliably, a fillet or chamfer seed may fail on a complex body, then build each copy) or a mirror rather than building each copy; group the features of one region (a shank, a head) in a folder with arrange { order, folders: { <featureId>: '<folder name>' } }.
- A cut (extrude op 'cut') on a datum plane goes into the material only with reverse: true; on a model face it goes into the material by default.

How to work:
1. Read command_reference (topic 'commands'), then the types you use (topic 'types'), and the worked example (topic 'example').
2. Send a batch with apply_commands. Use dry_run first when you are not sure. A batch is kept only when every command applies and no feature breaks.
3. Read the answer: 'broken' lists features that fail and why; 'after' has the volume, area and box. Compare them with what you expect.
4. To pick a face, edge or vertex (for fillets, shells, sketch planes), ask query_elements and copy its 'ref' into the command as is.
5. Look at the part with render_view when the numbers alone do not tell you enough.
6. Save with part_save (a .3dbx file), or write STEP, STL, 3MF, OBJ or GLB with export_file. Files are read and written only inside the workspace folder.
7. A part with an imported body (an importedBody feature, from a STEP or IGES file) can be turned into native features with recognize_features: it either rebuilds the same solid or says why not.`;
