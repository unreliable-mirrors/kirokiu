import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { exitCodes, KirokiuError } from "./errors.ts";

/** The folder with everything that kirokiu keeps: `KIROKIU_HOME`, or else `~/.kirokiu`. It may not exist yet. */
export function kirokiuHome(env: Record<string, string | undefined> = process.env): string {
  const own = env.KIROKIU_HOME;
  if (!own) return join(homedir(), ".kirokiu");
  // A relative one would be another folder, and so another queue, for each folder that kirokiu is called from.
  if (!isAbsolute(own)) {
    throw new KirokiuError(`KIROKIU_HOME must be a full path, but is ${JSON.stringify(own)}`, exitCodes.config);
  }
  return resolve(own);
}
