import type { Tree } from "../platform/tree.ts";
import type { Use } from "../service/protocol.ts";
import { watch } from "./watch.ts";

/**
 * Tells every 2 s what the whole tree of the command uses, without this process, and returns what stops it. Stop it
 * after the end of the tree: the last report has the final numbers, also of a run that was shorter than 2 s.
 */
export function measure(tree: Tree, report: (use: Use) => void): () => void {
  return watch(() => tree.use(), report);
}
