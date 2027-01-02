// How a person stops the service. One that is busy gets much more time than for other questions, and one that still
// doesn't answer is ended by its process id: nothing else in kirokiu could. The runs go on either way.

import { KirokiuError } from "../errors.ts";
import { NoAnswer, usualPatienceMs, type Service } from "./client.ts";
import { serviceInfoFile } from "./files.ts";

export interface Stopped {
  /** How many runs went on, or null if it never said. */
  runs: { running: number; waiting: number } | null;
  /** Why it was ended by force, or null if it ended by itself. */
  forced: string | null;
}

/** `say` hears that it takes longer than usual. Only tests give another patience. */
export async function stopService(
  service: Service,
  home: string,
  say: (message: string) => void,
  { patienceMs = 30_000, usualMs = usualPatienceMs } = {},
): Promise<Stopped> {
  const giveUpAt = Date.now() + patienceMs;
  const left = () => Math.max(usualMs, giveUpAt - Date.now());
  const late = setTimeout(() => {
    say(`The service (process ${service.pid}) is there, but is busy or hangs. Waiting up to ${patienceMs / 1000} seconds for it.`);
  }, usualMs);
  let runs: Stopped["runs"] = null;
  let trouble: string;
  try {
    for (;;) {
      try {
        const { running, waiting } = await service.status(left());
        runs = { running, waiting };
        await service.stop(left());
        if (await isGone(service, 10_000)) return { runs, forced: null };
        trouble = "it was told to stop, but was still there after 10 seconds";
        break;
      } catch (error) {
        // It may just have been ending, as for a newer version.
        if (await isGone(service, 200)) return { runs, forced: null };
        trouble = (error as Error).message;
        if (error instanceof NoAnswer || Date.now() >= giveUpAt) break;
      }
    }
  } finally {
    clearTimeout(late);
  }
  if (!service.endByForce(home)) {
    if (await isGone(service, 0)) return { runs, forced: null };
    throw new KirokiuError(
      `The service can't be stopped: ${trouble}. And process ${service.pid} wasn't ended, as it can't be shown to be the service.
Delete ${serviceInfoFile(home)}: a service whose file is gone ends by itself, and the next command starts another one.`,
    );
  }
  if (!(await isGone(service, 10_000))) throw new KirokiuError(`Process ${service.pid} of the service was ended by force, but is still there`);
  return { runs, forced: trouble };
}

async function isGone(service: Service, waitMs: number): Promise<boolean> {
  const giveUpAt = Date.now() + waitMs;
  while (service.lives) {
    if (Date.now() >= giveUpAt) return false;
    await Bun.sleep(50);
  }
  return true;
}
