// What setup puts into kirokiu's own folder: the rules that the user's CLAUDE.md imports, and the hook.
//
// They are copies, because the path has to stay right and the file has to be there at any moment. While Bun updates
// kirokiu its own files are gone for a while, and where they are depends on how it was installed. A copy is replaced at
// once by a rename. The service looks after them when it starts, and after an update the next command starts a new one.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readTextFile, replaceTextFile } from "./text-file.ts";

/** Their names tell them from anything else in the user's files, whatever stands around them. */
export const rulesName = "kirokiu-rules.md";
export const hookName = "kirokiu-hook.ts";

const sources = {
  [rulesName]: join(import.meta.dir, "../../SOP.md"),
  [hookName]: join(import.meta.dir, "../hook/kirokiu-hook.ts"),
};
export type CopyName = keyof typeof sources;

export const copyPath = (home: string, name: CopyName) => join(home, name);
export const ownText = (name: CopyName) => readFileSync(sources[name], "utf8");

export function isCurrent(home: string, name: CopyName): boolean {
  try {
    return readFileSync(copyPath(home, name), "utf8") === ownText(name);
  } catch {
    return false;
  }
}

export function writeCopy(home: string, name: CopyName): void {
  if (!isCurrent(home, name)) replaceTextFile(readTextFile(copyPath(home, name)), ownText(name));
}

export const removeCopy = (home: string, name: CopyName) => rmSync(copyPath(home, name), { force: true });

/** Only those that are there: whether a computer has them is for setup to decide. */
export function refreshCopies(home: string): void {
  for (const name of [rulesName, hookName] as const) if (existsSync(copyPath(home, name))) writeCopy(home, name);
}
