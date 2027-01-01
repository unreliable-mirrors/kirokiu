import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RunId } from "../scheduler/types.ts";

const day = 24 * 60 * 60 * 1000;

const idOf = (file: string) => Number(file.match(/^(\d+)\.log$/)?.[1] ?? 0);

/** The highest number of a run that has a log, or 0. Somebody may have deleted the database and kept the logs. */
export const highestLogged = (folder: string): RunId => Math.max(0, ...readdirSync(folder).map(idOf));

/** Deletes the output of runs that nothing was added to for so many days, except of those that still go on. */
export function removeOldLogs(folder: string, keepDays: number, now: number, current: ReadonlySet<RunId>): void {
  for (const file of readdirSync(folder)) {
    const id = idOf(file);
    if (!id || current.has(id)) continue;
    const path = join(folder, file);
    const changed = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (changed !== undefined && changed < now - keepDays * day) rmSync(path, { force: true });
  }
}
