/** Q12 probe: every Kernel.load in the test file gets the native `oc` (approach B). */
import { Kernel } from '@3db/kernel';
import { loadNativeOc } from '../../native/binding/native-oc';

const { oc, loadMs } = loadNativeOc();
console.log(`[q12] native oc loaded in ${loadMs.toFixed(1)} ms`);
(Kernel as unknown as { load: () => Promise<Kernel> }).load = async () => new (Kernel as unknown as new (oc: unknown) => Kernel)(oc);

// proof the test ran on the binding: the WASM instance has `getExceptionMessage` and a heap, the binding has neither
import { afterAll } from 'vitest';
import { writeFileSync } from 'node:fs';
let made = 0;
const load = Kernel.load;
(Kernel as unknown as { load: () => Promise<Kernel> }).load = async () => { made++; return load(); };
afterAll(() => {
  writeFileSync(process.env.Q12_PROOF ?? 'scratch/q12/native-proof.json', JSON.stringify({ kernelsMade: made, ocKeys: Object.keys(oc).length, hasWasmHeap: 'HEAPU8' in oc || 'wasmMemory' in oc, at: new Date().toISOString() }));
});
