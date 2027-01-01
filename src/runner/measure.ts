import type { Started, Tree } from "../platform/tree.ts";
import type { Use } from "../service/protocol.ts";

/**
 * Tells every 2 s what the whole tree of the command uses, without this process, and returns what stops it. Issue #7
 * builds it: until then nothing is measured, and each run counts as an ordinary one.
 */
export function measure(_tree: Tree, _command: Started, _report: (use: Use) => void): () => void {
  return () => {};
}
