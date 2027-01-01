import { availableParallelism, cpus } from "node:os";

/** How many logical processors all programs of this computer use together, on average since the last call. */
export class ProcessorMeter {
  #at = performance.now();
  #busyMs = busyMs();

  read(): number {
    const [at, busy] = [performance.now(), busyMs()];
    const inUse = (busy - this.#busyMs) / Math.max(1, at - this.#at);
    [this.#at, this.#busyMs] = [at, busy];
    return Math.min(Math.max(0, inUse), Math.max(cpus().length, availableParallelism()));
  }
}

function busyMs(): number {
  // On Windows the time for interrupts is a part of `sys`.
  const extra = process.platform !== "win32";
  return cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + (extra ? times.irq : 0), 0);
}
