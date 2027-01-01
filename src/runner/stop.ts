// The signals that ask this process to end, and a person who asks for it on the dashboard. Nothing happens by itself
// then: whoever uses this has to end.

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
  readonly #resolve: (exitCode: number) => void;

  constructor() {
    const { promise, resolve } = Promise.withResolvers<number>();
    this.asked = promise;
    this.#resolve = resolve;
    for (const name of names) {
      const number = name === "SIGBREAK" ? 21 : constants.signals[name];
      // Somebody wanted it to outlive this signal, such as `nohup`.
      if (!onWindows && isIgnored(number)) continue;
      process.on(name, () => this.ask(number));
    }
  }

  /** As if this signal had come. Returns whether it is the first. */
  ask(signal: number): boolean {
    const isFirst = this.exitCode === null;
    this.exitCode ??= 128 + signal;
    this.#resolve(this.exitCode);
    return isFirst;
  }
}

/** It ends like one that got SIGTERM, and says who it was: otherwise an agent may take it for a failure and try again. */
export function stoppedByPerson(stop: Stop, say: (line: string) => void, line: string): void {
  if (stop.ask(constants.signals.SIGTERM)) say(line);
}
