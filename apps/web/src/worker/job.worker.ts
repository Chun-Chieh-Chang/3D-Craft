/// <reference lib="webworker" />
/** The worker of a job (`job.ts`): a kernel and a solver of its own, used once. See `store.recognizeFeatures`. */
import * as Comlink from 'comlink';
import { setLocale, t } from '@3db/i18n';
import occtWasm from 'libcascade/single/wasm?url';
import gcsWasm from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';
import { Kernel, type ShapeId } from '@3db/kernel';
import { MotionError } from '@3db/assembly';
import { BudgetError, reconstructImported, RecognizeError, Regenerator, sourceFromTree, sweepAssemblyCollisions } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import type { JobApi } from './protocol';

let kernel: Kernel;
let solver: PlaneGcsSolver;

const api: JobApi = {
  async init(locale) {
    setLocale(locale);
    solver = await PlaneGcsSolver.create(gcsWasm);
    kernel = await Kernel.load({ wasmUrl: occtWasm });
  },
  async recognizeFeatures(doc, featureId, blobs, options) {
    const regen = new Regenerator(kernel, solver, blobs);
    try {
      const { commands, report } = reconstructImported(kernel, regen, doc, featureId, solver, undefined, options);
      return { commands, report };
    } catch (e) {
      // the reason itself is what the user is told; anything else came out of the kernel, in its own terms
      if (e instanceof RecognizeError || e instanceof BudgetError) throw new Error(e.message);
      throw new Error(t('job.crashed', { why: e instanceof Error ? e.message : String(e) }));
    }
  },
  async motionSweep(request, progress) {
    const { doc, trees, studyId, parts, components, names } = request;
    const shapes = new Map<string, ShapeId>();
    try {
      for (const [key, data] of Object.entries(parts)) if (data) shapes.set(key, kernel.shapeFromBytes(data.shape));
      const partOfKey = (key: string) => parts[key]?.part ?? null;
      const sources = new Map<string, ReturnType<typeof sourceFromTree>>();
      const partOf = (id: string) => {
        if (!sources.has(id)) sources.set(id, sourceFromTree(trees[id], partOfKey));
        return sources.get(id) ?? null;
      };
      return sweepAssemblyCollisions(kernel, doc, partOf, studyId, components, (k) => shapes.get(k) ?? null, { name: (id) => names[id] ?? id, ...(progress ? { progress: (v: number) => void progress(v) } : {}) });
    } catch (e) {
      // why the study cannot run is what the user is told; anything else came out of the kernel, in its own terms
      if (e instanceof MotionError) throw new Error(e.message);
      throw new Error(t('job.crashed', { why: e instanceof Error ? e.message : String(e) }));
    } finally {
      for (const s of shapes.values()) kernel.release(s);
    }
  },
};

Comlink.expose(api);
