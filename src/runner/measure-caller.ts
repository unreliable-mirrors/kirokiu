import type { Use } from "../service/protocol.ts";

/**
 * Tells every 2 s what the tree of the program that called `hold` uses, without `hold` itself, and returns what stops
 * it. It never ends anything there. Issue #7 builds it: until then nothing is measured.
 */
export function measureCaller(_pid: number, _report: (use: Use) => void): () => void {
  return () => {};
}
