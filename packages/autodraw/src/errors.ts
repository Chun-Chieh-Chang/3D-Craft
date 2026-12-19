/** A refusal the caller can act on: what was wrong, said plainly. The part is not changed. */
export class AgentError extends Error {
  override readonly name = 'AgentError';
}

export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
