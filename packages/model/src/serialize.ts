import { t } from '@3db/i18n';
import { DRAWING_TEXT_WIDTH, validDrawingTextWidth } from './drawingAnnotations';
import { countersFor } from './ids';
import { checkCadDrawing } from './drawingCad';
import { checkViewCaption, dimensionRefs, normalizeDrawingRevision, validDimensionTextOffset, validTriangleSizePercent, validDrawingPointRef, validProjectionRef, checkHatchParts, DRAWING_SCHEMA_VERSION, DRAWING_STANDARDS, SHEET_TEMPLATES, type Dimension, type DrawingDoc, type DrawingStandard, type SheetTemplate } from './drawing';
import { generalToleranceProblem } from './generalTolerance';
import { validCalloutKey, validModelWords } from './drawingModelWords';
import { ASSEMBLY_SCHEMA_VERSION, SCHEMA_VERSION, type AssemblyDoc, type PartDoc } from './schema';

/**
 * Text format of the SSOT (B9.1, B9.6): canonical JSON with sorted keys and 2-space indent,
 * so identical documents serialize byte-identically and Git diffs stay minimal.
 */
export function serializePart(doc: PartDoc): string {
  return canonical(doc);
}

export function serializeAssembly(doc: AssemblyDoc): string {
  return canonical(doc);
}

export function serializeDrawing(doc: DrawingDoc): string {
  const { outputPage: _outputPage, contextViews: _contextViews, ...persisted } = doc;
  return canonical(persisted);
}

const canonical = (doc: object) => JSON.stringify(sortKeys(doc), null, 2) + '\n';

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

type Json = Record<string, unknown>;

/** Every id in a raw (not yet validated) document: features, sketch entities/constraints, blobs. */
function rawIds(doc: Json): string[] {
  const features = Array.isArray(doc.features) ? (doc.features as Json[]) : [];
  const blobs = Array.isArray(doc.blobs) ? (doc.blobs as Json[]) : [];
  return [
    ...features.flatMap((f) => [
      f.id as string,
      ...((f.entities as Json[] | undefined) ?? []).map((e) => e.id as string),
      ...((f.constraints as Json[] | undefined) ?? []).map((c) => c.id as string),
      ...((f.patterns as Json[] | undefined) ?? []).map((p) => p.id as string),
    ]),
    ...blobs.map((b) => b.id as string),
  ];
}

/** Forward migrations (B9.2): migrations[n] upgrades a version-n document to n+1. */
const migrations: Record<number, (doc: Json) => Json> = {
  // v2: point–line coincidence generalised to curves (pointOnCurve); horizontal/vertical also
  // between two points (line → a); id counters (B1.3).
  1: (doc) => {
    const upgrade = ({ line, ...c }: Json): Json => {
      if (c.type === 'pointOnLine') return { ...c, type: 'pointOnCurve', curve: line };
      if (c.type === 'horizontal' || c.type === 'vertical') return { ...c, a: line };
      return line === undefined ? c : { ...c, line };
    };
    const features = ((doc.features as Json[] | undefined) ?? []).map((f) =>
      f.type !== 'sketch' ? f : { ...f, constraints: ((f.constraints as Json[] | undefined) ?? []).map(upgrade) },
    );
    return { ...doc, features, idCounters: countersFor(rawIds(doc)) };
  },
  // v3: revolve and chamfer features. Nothing to convert; the version keeps older programs from
  // opening documents with feature types they do not know.
  2: (doc) => doc,
  // v4: reference planes (C3.2). Nothing to convert, as for v3.
  3: (doc) => doc,
  // v5: imported bodies (F2.1) and their data in `blobs`. Nothing to convert.
  4: (doc) => doc,
  // v6: angle dimensions may measure another sector between their lines (`flip`). Nothing to convert:
  // an angle without `flip` keeps its meaning, and older programs must not open a `flip` they ignore.
  5: (doc) => doc,
  // v7: what is shown or hidden (D4.6) is stored in `visibility`. A version-6 document has no choices,
  // so everything is at its default.
  6: (doc) => ({ ...doc, visibility: {} }),
  // v8: values are expressions: variables (`variables`), other dimensions, file properties (B5.2, B5.3). Nothing to
  // convert: a plain number is still an expression. The version keeps older programs from opening a
  // document whose values they would not understand.
  7: (doc) => doc,
  // v9: direct editing of a body's faces (C10.1, C10.2): `deleteFace` and `moveFace` features. Nothing to convert;
  // the version keeps older programs from opening features they would skip.
  8: (doc) => doc,
  // v10: several bodies in a part (C7): `bodies` holds their names and reference flags, `merge` the way a boss joins
  // them, and there is a `combine` feature. A version-9 part has one body whatever it does: nothing to convert.
  9: (doc) => ({ ...doc, bodies: {} }),
  // v11: sketch relations `coradial` and `intersection` and the `arcLength` dimension (C1.26, C1.28). Nothing to convert; the version
  // keeps older programs from opening a sketch whose relations they would not know.
  10: (doc) => doc,
  // v12: a boss or cut may use only some of its sketch's contours (`contours`, C1.34). Without it a feature uses them all, as before: nothing to
  // convert. The version keeps older programs from extruding every contour of a feature that chose some.
  11: (doc) => doc,
  // v13: sketch entities may be projections of model edges (`ref`) and points may be where an edge pierces the sketch plane (`pierce`)
  // (C1.18, C1.26). Nothing to convert; the version keeps older programs from reading such an entity as a plain one that ignores the model.
  12: (doc) => doc,
  // v14: more end conditions, a second direction, draft and thin features (C4.1–C4.3). Nothing to convert; the version keeps older programs from
  // building such a feature as a plain extrusion.
  13: (doc) => doc,
  // v15: the shell feature (C5.4). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  14: (doc) => doc,
  // v16: the draft feature (C5.5). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  15: (doc) => doc,
  // v17: the hole wizard (C4.8). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  16: (doc) => doc,
  // v18: the sweep (C4.4). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  17: (doc) => doc,
  // v19: the loft (C4.5). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  18: (doc) => doc,
  // v20: the rib (C4.7). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  19: (doc) => doc,
  // v21: reference axes, points and coordinate systems and the other reference planes (C3.2–C3.5). Nothing to convert; the version keeps older programs
  // from opening a part with a feature they would skip.
  20: (doc) => doc,
  // v22: the pattern (C6.1, C6.2). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  21: (doc) => doc,
  // v23: the mirror (C6.3). Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  22: (doc) => doc,
  // v24: material and document settings (C14.1, B8.4), absent until chosen, and the targets of appearances (C14.2). Nothing to convert: no earlier
  // version could store an appearance.
  23: (doc) => doc,
  // v25: comment, tag and folder on a feature (D1.7), all optional. Nothing to convert.
  24: (doc) => doc,
  // v26: the derived body (C7.5), a body of another part file. Nothing to convert; the version keeps older programs from opening a part with a feature they would skip.
  25: (doc) => doc,
  // v27: the dowel pin hole (C4.8): `kind: 'dowel'` with a fit and an entrance chamfer. Nothing to convert; the version keeps older programs from opening a part with a hole they would make wrongly.
  26: (doc) => doc,
  // v28: the offset surface feature (C9.2, Phase 4b) and surface bodies (bodies with no solid). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  27: (doc) => doc,
  // v29: the split line feature (C8.1, Phase 4b). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  28: (doc) => doc,
  // v30: knit, fill, flat, trim and extend surface (C9.2, C9.3, Phase 4b). Nothing to convert; the version keeps older programs from opening features they would skip.
  29: (doc) => doc,
  // v31: thicken and cut with surface (C9.4, Phase 4b). Nothing to convert; the version keeps older programs from opening features they would skip.
  30: (doc) => doc,
  // v32: walls of another thickness on a shell (C5.4, Phase 6). Nothing to convert; the version keeps older programs from opening a shell they would make evenly.
  31: (doc) => doc,
  // v33: the lip and groove feature (C4.11, Phase 6). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  32: (doc) => doc,
  // v34: the screw boss (C4.11, Phase 6). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  33: (doc) => doc,
  // v35: the snap hook, its catch window and the vent (C4.11, Phase 6). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  34: (doc) => doc,
  // v36: the base flange of a sheet metal part (C11.1, Phase 7). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  35: (doc) => doc,
  // v37: the edge flange (C11.2, Phase 7). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  36: (doc) => doc,
  // v38: the hem (C11.2, Phase 7). Nothing to convert; the version keeps older programs from opening a feature they would skip.
  37: (doc) => doc,
  // v39: insets and reliefs on the edge flange and the hem (C11.4, Phase 7). Nothing to convert; the version keeps older programs from opening what they would make too wide.
  38: (doc) => doc,
  // v40: the gauge table of a sheet metal part (C11.1, Phase 7). Absent until a row is added; nothing to convert.
  39: (doc) => doc,
  // v41: the draft of the pilot hole of a screw boss (C4.11, hardening H-4). Absent means a straight hole, as before; nothing to convert.
  40: (doc) => doc,
  // v42: the closed corner of the edge flange (C11.4, hardening). Absent means an open corner, as before; nothing to convert.
  41: (doc) => doc,
  // v43: faces of a fillet or a chamfer (fillet and chamfer by face). Absent until a face is picked; nothing to convert.
  42: (doc) => doc,
  // v44: the window under a snap hook (`windowClearance`, `windowDepth`). Absent means no window, as before; nothing to convert.
  43: (doc) => doc,
  // v45: thicken on both sides, and keeping the surface (`both`, `keepSurface`). Absent means as before; nothing to convert.
  44: (doc) => doc,
  // v46: the mutual trim of two surface bodies (`mutualTrim`). A new kind of feature; nothing to convert, the version keeps older programs from opening what they would skip.
  45: (doc) => doc,
  // v47: the mitre of the edge flange (`miter`). Absent means an open corner, as before; nothing to convert.
  46: (doc) => doc,
  // v48: the mid bend of a plate (`midBend`). A new kind of feature; nothing to convert.
  47: (doc) => doc,
  // v49: the pictures of a sketch (`pictures`, and blobs of kind png or jpg). Absent means none, as before; nothing to convert.
  48: (doc) => doc,
  // v50: the shape of the notch of a relief of an edge flange or a hem (`relief.shape`: rect, obround, tear). Absent means a rectangle, as before; nothing to convert.
  49: (doc) => doc,
  // v51: the break-corner feature (C11.4). A new feature kind; nothing to convert.
  50: (doc) => doc,
  // v52: cut-with-surface fixed vector direction and kept side; old plane refs keep their behavior.
  51: (doc) => doc,
  // v53: real thread feature (`thread`). A new feature kind; nothing to convert.
  52: (doc) => doc,
  // v54: the knurl feature (ADR 0124). A new feature kind; nothing to convert.
  53: (doc) => doc,
  // v55: a sketch dimension may keep where its text was dragged (`labelPosition`, optional). Nothing to convert; an older program refuses the file.
  54: (doc) => doc,
  // v56: a midpoint relation may be on an arc (the middle of its sweep). Nothing to convert; an older program refuses the file rather than fail to solve it.
  55: (doc) => doc,
  // v57: cosmetic thread feature (`cosmeticThread`, ADR 0156). A new feature kind; nothing to convert.
  56: (doc) => doc,
  // v58: sketch ellipse entity (`ellipse`, ADR 0157). A new sketch entity kind; nothing to convert.
  57: (doc) => doc,
  // v59: split body feature (`split`, C7.4, ADR 0158). A new feature kind; nothing to convert.
  58: (doc) => doc,
  // v60: sheet metal jog feature (`jog`, C11.3, ADR 0159). A new feature kind; nothing to convert.
  59: (doc) => doc,
  // v61: sketch spline entity (`spline`, C1.11, ADR 0160). A new sketch entity kind; nothing to convert.
  60: (doc) => doc,
  // v62: sketch text entity (`text`, C1.13, ADR 0163). A new sketch entity kind; nothing to convert.
  61: (doc) => doc,
  // v63: move/copy body feature (`moveCopyBody`, C7.3, ADR 0164). A new feature kind; nothing to convert.
  62: (doc) => doc,
  // v64: delete/keep body feature (`deleteKeepBody`, C7.3, ADR 0165). A new feature kind; nothing to convert.
  63: (doc) => doc,
  // v65: curve-driven pattern feature (`def.mode === 'curve'`, C6.4, ADR 0166). A new pattern mode; nothing to convert.
  64: (doc) => doc,
  // v66: variable-radius fillet control points (`fillet.variable`, C5.2, ADR 0167). Absent until a control point is added; nothing to convert.
  65: (doc) => doc,
  // v67: helix and spiral curve feature (`helix`, C8.3, ADR 0168). A new feature kind; nothing to convert.
  66: (doc) => doc,
  // v68: sketch relations, dimensions and a revolve may refer to the sketch's axes `@axisH` / `@axisV` (ADR 0170). Nothing to convert; an older program refuses the file rather than fail to solve it.
  67: (doc) => doc,
  // v69: a sketch point may follow a model vertex (`ref` of kind 'vertex' on a point, ADR 0171). Nothing to convert; an older program refuses the file.
  68: (doc) => doc,
  // v70: sketch points and lines may follow reference geometry (`ref` of kind 'datum', ADR 0172). Nothing to convert; an older program refuses the file.
  69: (doc) => doc,
  // v71: a reference plane normal to a curve (`def.mode === 'normalToCurve'`, ADR 0174). A new plane mode; nothing to convert.
  70: (doc) => doc,
  // v72: sketch entities may follow entities of an earlier sketch (`Ref.kind === 'sketch'`, ADR 0175). Nothing to convert; an older program refuses the file.
  71: (doc) => doc,
  // v73: a sketch may take its origin and x direction from the model (`attach`, ADR 0181). Absent until set; nothing to convert, an older program refuses the file.
  72: (doc) => doc,
  // v74: a sketch relation that holds a whole line, circle or arc in place (`block`, ADR 0182). A new relation kind; nothing to convert, an older program refuses the file.
  73: (doc) => doc,
  // v75: a distance to or between circles and arcs may be measured to their nearest or farthest points (`distance.condition`, ADR 0183). Absent is the center, as before; nothing to convert, an older program refuses the file.
  74: (doc) => doc,
  // v76: explicit thread tolerance annotations. Old documents retain no assumed class.
  75: (doc) => doc,
  // v77: projected curve feature, no conversion of older design intent.
  76: (doc) => doc,
  // v78: circular curvature, point symmetry and associative face silhouettes.
  77: (doc) => doc,
  // v79: ruled/radiated surfaces and replacement face references.
  78: (doc) => doc,
  // v80: linked sketch pattern point transforms.
  79: (doc) => doc,
  // v81: parametric spur gears and racks.
  80: (doc) => doc,
  // v82: sketch constraint expansion.
  81: (doc) => doc,
  // v83: editable sheet unfold/refold features.
  82: (doc) => doc,
  // v84: selectable partial unfold; absent selection preserves full unfold.
  83: (doc) => doc,
  // v85: associative Move Face target plane.
  84: (doc) => doc,
  // v86: an imported body may read an IGES file (a blob of kind iges, F2.2). Nothing to convert; an older program refuses the file.
  85: (doc) => doc,
  // v87: an STL file may be imported as a reference mesh (`importedMesh`, a blob of kind stl, F2.3). Nothing to convert; an older program refuses the file.
  86: (doc) => doc,
  // v88: a cut may keep the material inside the contour (`keepInside`, ADR 0231). Absent is an ordinary cut; nothing to convert.
  87: (doc) => doc,
  88: (doc) => doc,
  // v90: a body may be locked (`bodies[id].locked`, ADR 0236): no feature changes it. Absent is the old behaviour; nothing to convert.
  89: (doc) => doc,
  // v91: newly locked bodies retain their existing machining history. Legacy locks remain unchanged.
  90: (doc) => doc,
  // v92: a spline's solid is the curve its sketch draws (ADR 0244). The document holds the same points; the geometry they make changes, which `splinesRedrawn` tells the one opening the file.
  91: (doc) => doc,
  // v93: a section clearance feature retains its source body and plane references.
  92: (doc) => doc,
  // v94: a blind hole can have an included drill-point angle. Existing holes retain their flat bottoms.
  93: (doc) => doc,
  // v95: a sketch spline can be a clamped (rational) B-spline of its poles (`nurbs`), and a fillet can be the exact rolling ball (`exact`, set by recognition). Existing splines and fillets keep their definitions; an older version refuses the file rather than drawing such a spline as a curve through its poles.
  94: (doc) => doc,
  // v96: a feature or a variable can be marked as holding estimates (`estimate`, ADR 0254). Absent is a measured value; nothing to convert. An older version refuses the file
  // rather than drop the mark and let an estimate pass for a measurement.
  95: (doc) => doc,
  // v97: linked sketch pattern groups (`patterns` on SketchFeature, ADR 0273). Absent means none; nothing to convert.
  96: (doc) => doc,
  // v98: flatSurface may take a closed `sketch` directly and fillSurface may set per-edge `edgeContinuity` (ADR 0304). Absent preserves legacy behaviour; nothing to convert.
  97: (doc) => doc,
  // v99: a sketch may hold the offset of a spline (`offsetCurve`, ADR 0315). Nothing to convert; an older version refuses the file rather than lose the curve.
  98: (doc) => doc,
  // v100: a boss or cut may use some of the areas its sketch's crossing curves cut out (`cells`, ADR 0316). Nothing to convert; an older version refuses the file rather than use the whole sketch.
  99: (doc) => doc,
  // v101: two curves may meet with equal curvature (`endpointCurvature`, ADR 0317). Nothing to convert; an older version refuses the file rather than lose the relation.
  100: (doc) => doc,
  // v102: a tangency at an end may say it is smooth (`smooth`, ADR 0318). Nothing to convert, a file without it solves as it did; an older version refuses the file rather than draw a cusp.
  101: (doc) => doc,
};

/**
 * The names of the sketches in a part's text whose splines make a different solid from the one they made when it was saved (ADR 0244): files older than v92, splines fitted then, not a Bézier
 * (its poles are its curve) and not a construction line. Read from the text, because the document itself has been brought up to date by the time anyone can ask it.
 */
export function splinesRedrawn(text: string): string[] {
  const raw = parseJson(text);
  if (typeof raw.schemaVersion !== 'number' || raw.schemaVersion >= 92 || !Array.isArray(raw.features)) return [];
  return (raw.features as Json[]).flatMap((f) => {
    const spline = f.type === 'sketch' && Array.isArray(f.entities) && (f.entities as Json[]).some((e) => e.type === 'spline' && !e.bezier && !e.construction);
    return spline ? [String(f.name ?? f.id)] : [];
  });
}

export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormatError';
  }
}

function parseJson(text: string): Json {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new FormatError(t('format.notJson'));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new FormatError(t('format.notDocument'));
  return raw as Json;
}

/** Brings a document of an older version up to `current` (B9.2); newer versions are refused. */
function upgrade(raw: Json, current: number, steps: Record<number, (doc: Json) => Json>): Json {
  let version = raw.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new FormatError(t('format.noVersion'));
  }
  if (version > current) {
    throw new FormatError(t('format.newer', { version, current }));
  }
  while (version < current) {
    const step = steps[version];
    if (!step) throw new FormatError(t('format.noMigration', { version }));
    raw = step(raw);
    version += 1;
    raw.schemaVersion = version;
  }
  return raw;
}

/** What a document text holds, from its `kind`, without checking the rest. */
export function documentKind(text: string): 'part' | 'assembly' | 'drawing' {
  const kind = parseJson(text).kind;
  if (kind === 'part' || kind === 'assembly' || kind === 'drawing') return kind;
  throw new FormatError(t('format.unknownKind'));
}

export function parsePart(text: string): PartDoc {
  let raw = parseJson(text);
  if (raw.kind !== 'part') throw new FormatError(t('format.notPart'));
  raw = upgrade(raw, SCHEMA_VERSION, migrations);
  if (!Array.isArray(raw.features)) throw new FormatError(t('format.noFeatures'));
  // Counters cover every id in the file, even if the file was edited by hand or by a script.
  raw.idCounters = countersFor(rawIds(raw), { ...((raw.idCounters as Record<string, number> | undefined) ?? {}) });
  return raw as unknown as PartDoc;
}

/** Forward migrations of assemblies (B9.2): assemblyMigrations[n] upgrades version n to n+1. */
const assemblyMigrations: Record<number, (doc: Json) => Json> = {
  // v2: mates (C15.8). A version-1 assembly has none.
  1: (doc) => ({ ...doc, mates: [] }),
  // v3: sub-assemblies (C15.4, `MateRef.path`) and component flags (C15.5). All optional, so nothing in a version-2 file changes.
  2: (doc) => doc,
  // v4: patterns and mirrors of components (C15.13): an optional list, absent in older files.
  3: (doc) => doc,
  // v5: the steps of the exploded view (C15.14): an optional list, absent in older files.
  4: (doc) => doc,
  // v6: width and symmetric mates (`Mate.more`) and limits (`Mate.min`, `Mate.max`, C15.9): optional, absent in older files.
  5: (doc) => doc,
  // v7: several exploded views (C15.14): the one list of steps `explosion` is the first of `explosions`, and the active one.
  6: (doc) => {
    const { explosion, ...rest } = doc as { explosion?: Json[] } & Json;
    return Array.isArray(explosion) && explosion.length > 0 ? { ...rest, explosions: [{ id: 'explosion1', name: t('explode.viewName', { n: 1 }), steps: explosion }], activeExplosion: 'explosion1' } : rest;
  },
  // v8: the link state of each file (B4.4, ADR 0274 §5): absent `link` means linked, so nothing in a version-7 file changes.
  7: (doc) => doc,
  // v9: motion studies (ADR 0301): an optional list, absent in older files. The version keeps older programs from dropping them unseen.
  8: (doc) => doc,
};

export function parseAssembly(text: string): AssemblyDoc {
  let raw = parseJson(text);
  if (raw.kind !== 'assembly') throw new FormatError(t('format.notAssembly'));
  raw = upgrade(raw, ASSEMBLY_SCHEMA_VERSION, assemblyMigrations);
  if (!Array.isArray(raw.files) || !Array.isArray(raw.components)) throw new FormatError(t('format.noComponents'));
  if (!Array.isArray(raw.mates)) throw new FormatError(t('format.noMates'));
  const ids = [...(raw.files as Json[]), ...(raw.components as Json[]), ...(raw.mates as Json[]), ...((raw.patterns as Json[] | undefined) ?? []), ...((raw.motions as Json[] | undefined) ?? []), ...((raw.explosions as { id: string; steps?: Json[] }[] | undefined) ?? []).flatMap((v) => [v as Json, ...(v.steps ?? [])])].map((x) => x.id as string);
  // As for parts: counters cover every id in the file, even one edited by hand or by a script.
  raw.idCounters = countersFor(ids, { ...((raw.idCounters as Record<string, number> | undefined) ?? {}) });
  raw.properties ??= {};
  return raw as unknown as AssemblyDoc;
}

/** Forward migrations of drawings (B9.2): drawingMigrations[n] upgrades version n to n+1. 1 → 2 added the projected, section and detail kinds of view (a version-1 view is a model view as it is); 2 → 3 added the dimensions; 3 → 4 the tables; 4 → 5 the angle dimension; 5 → 6 the flat pattern; 6 → 7 the shift and the slide of views; 7 → 8 the text and the place of a dimension; 8 → 9 the places the user gave the balloons; 9 → 10 the surface finishes; 10 → 11 the language of the sheet; the steps after that add a view kind or an option here and there, and 24 → 25 gathers the single sheet into a list of pages (B2.8, ADR 0154). */
const drawingMigrations: Record<number, (doc: Json) => Json> = {
  // v2: projected, section and detail views (C16.3), each with its own fields; a version-1 drawing has only the views of a model. Nothing to convert.
  1: (doc) => doc,
  // v3: dimensions (C16.4): a list, empty in an older file.
  2: (doc) => ({ ...doc, dimensions: doc.dimensions ?? [] }),
  // v4: tables (C16.6) and the centre marks of a view (`centre`): a list, empty in an older file.
  3: (doc) => ({ ...doc, tables: doc.tables ?? [] }),
  // v5: the angle dimension (C16.4). A new kind of dimension; nothing to convert, the version keeps older programs from opening what they would not know how to draw.
  4: (doc) => doc,
  // v6: the flat pattern of a sheet metal part as a view (`direction: 'flat'`).
  5: (doc) => doc,
  // v7: the shift of the arrangement of views (`sheet.shift`) and the slide of a view along its line (`slide`): both optional, nothing to convert; the version keeps older programs
  // from opening a drawing whose views they would put in the wrong place.
  6: (doc) => doc,
  // v8: how a dimension's text is written (`precision`, `prefix`, `suffix`, `text`) and where it is drawn (`slide`, `leader`): all optional, nothing to convert.
  7: (doc) => doc,
  // v9: where the user put the circles of the balloons of a parts list (`balloonAt`): optional, nothing to convert.
  8: (doc) => doc,
  // v10: surface finishes (C16.5): a list, empty in an older file.
  9: (doc) => ({ ...doc, surfaceFinishes: doc.surfaceFinishes ?? [] }),
  // v11: the language of the sheet (`sheet.language`, ADR 0128): optional, and absent means the interface's, which is what an older drawing was written in. Nothing to convert.
  10: (doc) => doc,
  // v12: the annotations (D-I3, ADR 0132): notes, datum symbols, feature control frames, centre lines and marks put by hand. A list, empty in an older file.
  11: (doc) => ({ ...doc, annotations: doc.annotations ?? [] }),
  // v13: a linear dimension may measure from a cylinder's outline seen from the side (`aSide`, `bSide`, D-I2, ADR 0138): optional, nothing to convert; the
  // version keeps an older program from opening a drawing whose dimensions it would measure to the axis and so get wrong.
  12: (doc) => doc,
  // v14: a dimension of a view of an assembly points at a part of it (`in`, the leaf's id, D-I2, ADR 0138): optional, nothing to convert; the version keeps an
  // older program from opening a drawing whose dimensions it would look for in the wrong part.
  13: (doc) => doc,
  // v15: an annotation's point may be fastened to an element of the model (`attach`, D-I2, ADR 0138): optional, nothing to convert; the version keeps an older
  // program from opening a drawing whose annotations it would leave behind when the part changes.
  14: (doc) => doc,
  // v16: ordinate dimensions (D-I4, ADR 0139): a new kind of dimension; nothing to convert, the version keeps older programs from opening what they cannot draw.
  15: (doc) => doc,
  // v17: a section line may be slanted (D-I5): nothing to convert; the version keeps an older program, which would look along the nearer axis, from
  // opening a drawing whose sections it would draw from the wrong direction.
  16: (doc) => doc,
  // v18: a section line may have more than two points (stepped) or be `aligned` (D-I5, ADR 0143): nothing to convert; the version keeps an older program,
  // which would cut along the first segment only, from opening such a drawing.
  17: (doc) => doc,
  // v19 (ADR 0146): a view's `hidden: boolean` becomes its display style (`display`): hidden lines shown is 「隱藏線可見」, not shown 「移除隱藏線」; absent stays
  // absent (the kind's default, which is what it was). New and optional: the drawing's dimension style (`sheet.dimStyle`), a dimension's own (`style`), and a
  // projected view off a corner of its parent (`side: 'upRight'` …, with `at`), which an older program would place on a side it does not know.
  18: (doc) => ({
    ...doc,
    views: Array.isArray(doc.views)
      ? (doc.views as Json[]).map((v) => {
          if (typeof v !== 'object' || v === null || !('hidden' in v)) return v;
          const { hidden, ...rest } = v;
          return typeof hidden === 'boolean' ? { ...rest, display: hidden ? 'hiddenVisible' : 'hiddenRemoved' } : rest;
        })
      : doc.views,
  }),
  // v20 (ADR 0150): the title block's text style (`sheet.titleStyle`) is new and optional, so there is nothing to convert; the version keeps an older program
  // from opening a drawing whose title block it would write at ISO's sizes and never shrink.
  19: (doc) => doc,
  // v21 (B1): a local (partial) section view kind (`sectionLocal`) is new; nothing to convert, the version keeps an older program
  // from opening a drawing whose views it would not know how to draw.
  20: (doc) => doc,
  // v22 (B2.7): a view's break (`break`, the band left out so that a long part is shown shorter) is new and optional, so there is nothing to convert; the version
  // keeps an older program, which would draw such a view whole and so at the wrong length, from opening it.
  21: (doc) => doc,
  // v23 (B2.7): a cropped view kind (`crop`, the part of its parent inside a closed outline) is new; nothing to convert, the version keeps an older program
  // from opening a drawing whose views it would not know how to draw.
  22: (doc) => doc,
  // v24 (B2.7): an auxiliary view kind (`auxiliary`, the model seen square to a fold line drawn on its parent) is new; nothing to convert, the version keeps an
  // older program from opening a drawing whose views it would not know how to draw.
  23: (doc) => doc,
  // v25 (B2.8, ADR 0154): the drawing's single sheet becomes the first of a list of pages (`pages`), each holding its own sheet set-up, title block and the
  // drawing on it. An older program would look for `sheet` and `views` at the root and open the file as an empty drawing, so the version keeps it away.
  24: (doc) => ({
    kind: doc.kind,
    schemaVersion: doc.schemaVersion,
    pages: [{ id: 'page1', name: '', sheet: doc.sheet, title: doc.title ?? {}, views: doc.views ?? [], dimensions: doc.dimensions ?? [], tables: doc.tables ?? [], surfaceFinishes: doc.surfaceFinishes ?? [], annotations: doc.annotations ?? [] }],
    properties: doc.properties ?? {},
    idCounters: doc.idCounters ?? {},
  }),
  // v26 (E5): chamfer dimension (ChamferDimension) is new; nothing to convert, the version keeps an older program from opening what it cannot draw.
  25: (doc) => doc,
  // v27: merge per-dimension callout styles with v26 chamfer dimensions. Both v26 lineages upgrade without rewriting values.
  26: (doc) => doc,
  // v28: sheet callout defaults and associative side-view thread leaders.
  27: (doc) => doc,
  // v29: per-view paper-space hatch spacing and angle.
  28: (doc) => doc,
  // v30: flat-pattern bend annotations and table placement.
  29: (doc) => doc,
  // v31: movable view captions and associative caption templates.
  30: (doc) => doc,
  // v32: persistent model-derived midpoint, quadrant and silhouette point references.
  31: (doc) => doc,
  // v33: associative conical chamfer side references.
  32: (doc) => doc,
  // v34: generated projection contour references.
  33: (doc) => doc,
  // v35: optional fitted circle or ellipse around a note.
  34: (doc) => doc,
  // v36 replaces the former ellipse option with a rounded rectangle.
  35: (doc) => ({ ...doc, pages: Array.isArray(doc.pages) ? doc.pages.map(p => {
    if (!p || typeof p !== 'object' || !('annotations' in p) || !Array.isArray(p.annotations)) return p;
    return { ...p, annotations: p.annotations.map((a: Json) => a && typeof a === 'object' && 'kind' in a && a.kind === 'note' && 'enclosure' in a && a.enclosure === 'ellipse' ? { ...a, enclosure: 'rounded' } : a) };
  }) : doc.pages }),
  // v37: drawing dimensions may refer to solved sketch circles.
  36: (doc) => doc,
  // v38: a linear dimension's line may be drawn on the view (`insideAt`): optional, nothing to convert; the version keeps an older program from opening a
  // drawing whose dimension line it would draw outside the view.
  37: (doc) => doc,
  // v39: the sheet's drafting standard (ADR 0260). Nothing to convert: a sheet that names none is ISO, as every drawing before v39 was drawn; the version keeps
  // an older program from opening a CNS drawing and drawing it to ISO's widths and frame without saying so.
  38: (doc) => doc,
  // v40 stores optional document-wide revision records. Legacy title values remain the fallback.
  39: (doc) => doc,
  // v41 adds revision triangle markers (RevisionAnnotation) on drawing views.
  40: (doc) => doc,
  // v42 adds optional paper-space dimension text offsets and associative straight chamfer edges.
  41: (doc) => doc,
  // v43 adds persistent intersections of two model edges.
  42: (doc) => doc,
  // v44: detached editable 2D CAD pages; old drawings have no CAD content.
  43: (doc) => doc,
  // v45: an angle dimension may be written with a leader (`leader`, `angle`; ADR 0266). Absent means its arc, as before; nothing to convert, the version keeps
  // an older program from drawing an arc whose lines meet far off the view.
  44: (doc) => doc,
  // v46: selectable sheet template (`sheet.template`: `'standard' | 'industrial'`) and industrial title block fields. Absent defaults to `'standard'`.
  45: (doc) => doc,
  // v47: a side-on diameter may stand for several equal ones (`count`): optional; the version keeps older programs from writing it as one.
  46: (doc) => doc,
  // v48: `trailingZeros` option on `DimStyle` and `Dimension`: optional, defaults to `false`.
  47: (doc) => doc,
  // v49 (ADR 0279): a diameter may be a bolt circle's PCD (`pitch`), and a radius may point at a solved sketch arc. Nothing to convert; the version keeps an older
  // program from writing a PCD as the hole's own diameter and from refusing the arc.
  48: (doc) => doc,
  // v50 (ADR 0297): the name of a model view or a projected view is drawn only when `caption.show` is true. An older drawing has no such field, so its names are no
  // longer drawn (the user's decision, 2026-12-15); nothing to convert. The version keeps an older program from drawing the names the user switched off.
  49: (doc) => doc,
  // v51 (ADR 0299): a sheet may carry its unspecified tolerances (`sheet.generalTolerance`). Absent: none, as before; nothing to convert. The version keeps an
  // older program from opening a drawing and silently dropping the table and the tolerances its dimensions take from it.
  50: (doc) => doc,
  // v52 (ADR 0309): a dimension's words (`modelWords`) and a note's text (`modelText`) may be those of a feature of the part. Words written before are plain text and
  // stay so; nothing to convert. The version keeps an older program from dropping the words and from writing what the part said once.
  51: (doc) => doc,
  // v53 (ADR 0311): a section view may hatch single parts of the assembly in a way of their own (`hatchParts`). Absent: as before; nothing to convert. The version
  // keeps an older program from drawing those parts with the automatic hatching without a word.
  52: (doc) => doc,
};

export function parseDrawing(text: string): DrawingDoc {
  let raw = parseJson(text);
  if (raw.kind !== 'drawing') throw new FormatError(t('format.notDrawing'));
  raw = upgrade(raw, DRAWING_SCHEMA_VERSION, drawingMigrations);
  if (raw.revisionHistory !== undefined) {
    if (!Array.isArray(raw.revisionHistory)) throw new FormatError(t('drawing.revisions.invalid'));
    const seen = new Set<string>();
    raw.revisionHistory = raw.revisionHistory.map((value) => {
      let entry;
      try {
        entry = normalizeDrawingRevision(value);
      } catch (error) {
        throw new FormatError(error instanceof Error ? error.message : t('drawing.revisions.invalid'));
      }
      const key = entry.revision.toUpperCase();
      if (seen.has(key)) throw new FormatError(t('drawing.revisions.duplicate'));
      seen.add(key);
      return entry;
    });
  }
  const pages = raw.pages as Json[] | undefined;
  if (!Array.isArray(pages) || pages.length === 0) throw new FormatError(t('format.noViews'));
  for (const p of pages) {
    if (p.cad !== undefined) {
      try { checkCadDrawing(p.cad); } catch (e) { throw new FormatError(e instanceof Error ? e.message : String(e)); }
    }
    if (!p.sheet || typeof p.sheet !== 'object') throw new FormatError(t('format.noViews'));
    const standard = (p.sheet as Json).standard;
    if (standard !== undefined && !DRAWING_STANDARDS.includes(standard as DrawingStandard)) throw new FormatError(t('drawing.badStandard', { standard: String(standard) }));
    const template = (p.sheet as Json).template;
    if (template !== undefined && !SHEET_TEMPLATES.includes(template as SheetTemplate)) throw new FormatError(t('drawing.badTemplate', { template: String(template) }));
    p.title ??= {};
    p.views ??= [];
    p.dimensions ??= [];
    for (const v of p.views as Json[]) {
      if (v?.hatchParts === undefined) continue;
      try { checkHatchParts(v.hatchParts); } catch (e) { throw new FormatError(e instanceof Error ? e.message : String(e)); }
    }
    const genTol = (p.sheet as Json).generalTolerance;
    if (genTol !== undefined) {
      const problem = generalToleranceProblem(genTol);
      if (problem) throw new FormatError(problem);
    }
    const sheetStyle = (p.sheet as Json).dimStyle as Json | undefined;
    if (sheetStyle?.trailingZeros !== undefined && typeof sheetStyle.trailingZeros !== 'boolean') throw new FormatError(t('drawing.badDimStyle'));
    for (const dim of p.dimensions as Json[]) {
      if (dim?.textOffset !== undefined && !validDimensionTextOffset(dim.kind, dim.textOffset)) throw new FormatError(t('drawing.badPosition'));
      if (dim?.modelWords !== undefined && (!['diameter', 'radius', 'linear'].includes(dim.kind as string) || !validModelWords(dim.modelWords))) throw new FormatError(t('drawing.badModelWords'));
      if (dim?.trailingZeros !== undefined && typeof dim.trailingZeros !== 'boolean') throw new FormatError(t('drawing.badDimStyle'));
      const src = dim?.source as Json | undefined;
      if (src !== undefined && !(typeof src === 'object' && src !== null && typeof src.feature === 'string' && (src.constraint === undefined || typeof src.constraint === 'string') && Array.isArray(src.refs) && src.refs.length === 2 && src.refs.every((r) => typeof r === 'string'))) delete dim.source;
    }
    p.tables ??= [];
    p.surfaceFinishes ??= [];
    for (const finish of p.surfaceFinishes as Json[]) {
      if (finish?.triangleSizePercent !== undefined && !validTriangleSizePercent(finish.triangleSizePercent)) throw new FormatError(t('drawing.badFinishTriangleSize'));
    }
    p.annotations ??= [];
    for (const note of p.annotations as Json[]) {
      if (note?.modelText !== undefined && (note.kind !== 'note' || !validCalloutKey(note.modelText))) throw new FormatError(t('drawing.badModelWords'));
    }
    if (p.cad && [p.views, p.dimensions, p.tables, p.surfaceFinishes, p.annotations].some((a) => (a as Json[]).length > 0)) throw new FormatError('Imported CAD content must be on its own drawing page.');
    for (const entry of [...(p.annotations as Json[]), ...(p.dimensions as Json[])]) {
      if (entry?.wrapWidth !== undefined && ((entry.kind !== 'note' && entry.kind !== 'diameter') || !validDrawingTextWidth(entry.wrapWidth))) {
        throw new FormatError(t('drawing.badTextWidth', DRAWING_TEXT_WIDTH));
      }
    }
    for (const v of p.views as Json[]) if (v.caption !== undefined) checkViewCaption(v.caption);
    for (const d of p.dimensions as unknown as Dimension[]) {
      if (d.kind !== 'chamfer') continue;
      if (d.coneSide !== undefined && (d.ref?.kind !== 'face' || (d.coneSide !== 1 && d.coneSide !== -1))) throw new FormatError(t('drawing.dimBadRef'));
      if (d.straightEdge !== undefined && (d.straightEdge !== true || d.ref?.kind !== 'edge' || d.coneSide !== undefined)) throw new FormatError(t('drawing.dimBadRef'));
    }
    for (const d of p.dimensions as unknown as Dimension[]) for (const ref of dimensionRefs(d)) if (ref?.kind === 'projection' && !validProjectionRef(ref)) throw new FormatError(t('drawing.dimBadRef'));
    for (const d of p.dimensions as unknown as Dimension[]) if ((d.kind === 'diameter' || d.kind === 'radius') && d.ref?.kind === 'projection' && d.ref.at !== undefined) throw new FormatError(t('drawing.dimBadRef'));
    for (const d of p.dimensions as unknown as Dimension[]) for (const ref of dimensionRefs(d)) if (ref?.kind === 'sketch' && !validDrawingPointRef(ref)) throw new FormatError(t('drawing.dimBadRef'));
    for (const d of p.dimensions as unknown as Dimension[]) for (const ref of dimensionRefs(d)) if ((ref?.point !== undefined || ref?.crossing !== undefined) && !validDrawingPointRef(ref)) throw new FormatError(t('drawing.dimBadRef'));
  }
  // As for parts: counters cover every id in the file, even one edited by hand or by a script.
  const ids = pages.flatMap((p) => [...(p.views as Json[]), ...(p.dimensions as Json[]), ...(p.tables as Json[]), ...(p.surfaceFinishes as Json[]), ...(p.annotations as Json[]), ...((p.cad as unknown as { entities: Json[] } | undefined)?.entities ?? [])].map((v) => v.id as string));
  raw.idCounters = countersFor(ids, { ...((raw.idCounters as Record<string, number> | undefined) ?? {}) });
  raw.properties ??= {};
  return raw as unknown as DrawingDoc;
}

