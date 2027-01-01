// What setup has done that can't be seen from the files afterwards: `setup.json` in kirokiu's folder.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readTextFile, replaceTextFile } from "./text-file.ts";

interface SetupRecord {
  /** Files that weren't there before. */
  created: string[];
  /** Setup turned the bridge on, and not the user. */
  bridge: boolean;
}

const pathOf = (home: string) => join(home, "setup.json");

export function readRecord(home: string): SetupRecord {
  try {
    const { created, bridge } = JSON.parse(readFileSync(pathOf(home), "utf8"));
    return { created: Array.isArray(created) ? created : [], bridge: bridge === true };
  } catch {
    return { created: [], bridge: false };
  }
}

/** Gone once there is nothing left to take back. */
export function writeRecord(home: string, change: Partial<SetupRecord>): void {
  const record = { ...readRecord(home), ...change };
  if (record.created.length === 0 && !record.bridge) return rmSync(pathOf(home), { force: true });
  replaceTextFile(readTextFile(pathOf(home)), `${JSON.stringify(record, null, 2)}\n`);
}
