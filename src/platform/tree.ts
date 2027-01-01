// A command and everything that it starts, as one thing that ends together: with the runner, however that ends. How it
// is done differs between systems, and each detail was tried out: ADR 0006.

import type { Program } from "./program.ts";
import type { TreeUse } from "./tree-use.ts";

/** How long those that are asked to end may take, before they are ended by force. */
export const graceMs = 2_000;

/** Read only as fast as somebody takes it. Who stops taking closes it, and the command hears that when it writes. */
export type Chunks = AsyncIterable<Uint8Array>;

export interface Start {
  program: Program;
  env: Record<string, string | undefined>;
  /** `read`: its output comes to us. `pass`: it goes where ours goes, and we never see it. */
  output: "read" | "pass";
}

export interface Tree {
  /**
   * Starts the command. Throws a `KirokiuError` if that fails, and nothing runs then. Once for each tree, and with
   * its exit code as exact as the system has it: 128 and the number of the signal, if one ended it.
   */
  start(start: Start): Started;
  /** Ends what is left. `isAsked`: the command still runs, and may take a moment to end in its own way. */
  end(isAsked: boolean): Promise<void>;
  /**
   * What it uses now, once it was started. After its end it still tells the time and the peak. Throws if the system
   * doesn't say.
   */
  use(): TreeUse;
  /** Goes around the start of a service, which has to outlive this. See `ClientOptions`. */
  aroundStart(start: () => Promise<void>): Promise<void>;
}

export interface Started {
  pid: number;
  exitCode: Promise<number>;
  /** Null if it isn't read. `error` is also null if both go to the same place: then `output` has both, in their order. */
  output: Chunks | null;
  error: Chunks | null;
}
