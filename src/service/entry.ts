// How the process of the service begins and ends. Nobody sees its output, so everything that goes wrong is written to
// `service.log`, and why it couldn't start also to `service-error.json`, for the command that waits for it.

import { KirokiuError } from "../errors.ts";
import { serviceLogFile, writeStartError } from "./files.ts";
import { explain, openLog } from "./log.ts";
import type { Surroundings } from "./service.ts";

export async function enter(surroundings?: Surroundings): Promise<never> {
  // Made by the command that starts this. On the command line, as Windows can't always pass an environment on. See ADR 0006.
  const home = process.argv[2];
  if (!home) throw new Error("The home folder is missing");
  const log = openLog(serviceLogFile(home));
  const fail = (error: unknown): never => {
    log(`Failed: ${explain(error)}`);
    // The runners start another one, and go on.
    process.exit(1);
  };
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  try {
    // Only now, so that a mistake in any of its files is written down too.
    const { runService } = await import("./service.ts");
    await runService(home, log, surroundings);
  } catch (error) {
    const message = error instanceof KirokiuError ? error.message : `${error}`;
    writeStartError(home, { at: Date.now(), message });
    fail(error);
  }
  process.exit(0);
}
