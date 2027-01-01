// The signals that ask this process to end. Nothing happens by itself then: whoever uses this has to end.

import { constants } from "node:os";
import { isIgnored } from "../platform/posix.ts";

const onWindows = process.platform === "win32";
/** On Windows they stand for Ctrl+C, Ctrl+Break and a console that is closed. */
const names = onWindows ? (["SIGINT", "SIGBREAK", "SIGHUP"] as const) : (["SIGINT", "SIGTERM", "SIGHUP"] as const);

export class Stop {
  /** The exit code for the first signal that came, as shells have it. Null if none has. */
  exitCode: number | null = null;
  /** Fulfilled with that code when it comes. */
  readonly asked: Promise<number>;

  constructor() {
    const { promise, resolve } = Promise.withResolvers<number>();
    this.asked = promise;
    for (const name of names) {
      const number = name === "SIGBREAK" ? 21 : constants.signals[name];
      // Somebody wanted it to outlive this signal, such as `nohup`.
      if (!onWindows && isIgnored(number)) continue;
      process.on(name, () => {
        this.exitCode ??= 128 + number;
        resolve(this.exitCode);
      });
    }
  }
}
