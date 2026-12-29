export interface StartState {
  origin: string;
  version: string | null;
  overlay: string | null;
  canvas: { width: number; height: number } | null;
  kernelMs: number | null;
}
export function startProblems(state: StartState, version: string): string[];
export function verifyInstalledDesktop(exe: string, version: string, debugPort?: number | null): Promise<StartState>;
