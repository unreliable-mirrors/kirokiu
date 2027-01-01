// What setup would change, and how each change is made and taken back. Nothing is changed here before somebody calls
// `make`, and each change is shown by its `lines` first.

import { existsSync } from "node:fs";
import { parseConfig } from "../config.ts";
import { makeHome } from "../service/files.ts";
import { copyPath, hookName, isCurrent, ownText, removeCopy, rulesName, writeCopy, type CopyName } from "./copies.ts";
import { addHook, removeHooks } from "./hook-entry.ts";
import { parseJson, set, take, type Json } from "./json-edit.ts";
import { configFile, memoryFile, settingsFile, type Places } from "./places.ts";
import { readRecord, writeRecord } from "./record.ts";
import { addImport, removeImports } from "./rules-import.ts";
import { backUp, checkWritable, deleteTextFile, LeftAlone, readTextFile, replaceTextFile, type TextFile } from "./text-file.ts";

export interface Change {
  file: string;
  /** What it is for, in one sentence. */
  why: string;
  /** Exactly what changes, with + or - in front. */
  lines: string[];
  /** Makes it, and returns where the file as it was is kept, if there was one. */
  make(): string | null;
}

export interface Plan {
  changes: Change[];
  /** Files that are left alone, and why. */
  troubles: string[];
}

export function planSetup(places: Places): Plan {
  return collect([
    () => {
      const file = readTextFile(memoryFile(places));
      const text = addImport(file.text ?? "", places.claude, places.home);
      const why = `Agents then read the rules for heavy runs in each session, about ${tokensOf(ownText(rulesName))} tokens.`;
      return [...edit(places, file, text, why, rulesName), ...copy(places, rulesName, file.text === text)];
    },
    () => {
      const file = readTextFile(settingsFile(places));
      settingsIn(file);
      const before = jsonOf(file);
      const text = addHook(before, places.home);
      const why = "Claude Code then stops a command that kirokiu.json of a repo lists as heavy, if it isn't started through kirokiu.";
      return [...edit(places, file, text, why, hookName), ...copy(places, hookName, before === text)];
    },
    () => {
      if (!existsSync(places.older)) return [];
      const file = readTextFile(configFile(places));
      const before = jsonOf(file);
      checkConfig(file);
      // Whoever has written false has decided it already.
      if ("bridge" in (parseJson(before) as object)) return [];
      const why = `The older queue is on this computer (${places.older}). With the bridge, kirokiu and the projects that still use it don't start too much together. The service reads this when it starts: if it runs, kirokiu service stop.`;
      return edit(places, file, set(before, ["bridge"], true), why, undefined, () => record(places, { bridge: true }));
    },
  ]);
}

/** Takes back what `planSetup` has done, and nothing else. */
export function planUndo(places: Places): Plan {
  return collect([
    () => {
      const file = readTextFile(memoryFile(places));
      const text = removeImports(file.text ?? "", places.claude);
      return undo(places, file, text, "Agents no longer get the rules.", rulesName);
    },
    () => {
      const file = readTextFile(settingsFile(places));
      if (file.text !== null) settingsIn(file);
      const text = file.text === null ? "" : removeHooks(jsonOf(file));
      return undo(places, file, text, "Heavy commands outside kirokiu are no longer stopped.", hookName);
    },
    () => {
      // Without the record it was the user who turned it on.
      if (!readRecord(places.home).bridge) return [];
      const file = readTextFile(configFile(places));
      if (file.text === null) return [];
      const before = jsonOf(file);
      if ((parseJson(before) as { bridge?: unknown }).bridge !== true) return [];
      const why = "Kirokiu no longer takes part in the older queue, once the service starts again: kirokiu service stop.";
      return undo(places, file, take(before, ["bridge"]), why, undefined);
    },
  ]);
}

function collect(parts: (() => Change[])[]): Plan {
  const plan: Plan = { changes: [], troubles: [] };
  for (const part of parts) {
    try {
      plan.changes.push(...part());
    } catch (error) {
      if (!(error instanceof LeftAlone)) throw error;
      plan.troubles.push(error.message);
    }
  }
  return plan;
}

function edit(places: Places, file: TextFile, text: string, why: string, name?: CopyName, then = () => {}): Change[] {
  if (file.text === text) return [];
  checkWritable(file);
  const make = () => {
    makeHome(places.home);
    // First what it leads to.
    if (name) writeCopy(places.home, name);
    const kept = backUp(file, places.home);
    replaceTextFile(file, text);
    if (file.text === null) record(places, { created: [...readRecord(places.home).created, file.path] });
    then();
    return kept;
  };
  return [{ file: file.path, why, lines: difference(file.text ?? "", text), make }];
}

/** Where everything leads to the copy already, but it is gone or of another version. */
function copy(places: Places, name: CopyName, isLed: boolean): Change[] {
  if (!isLed || isCurrent(places.home, name)) return [];
  const make = () => {
    makeHome(places.home);
    writeCopy(places.home, name);
    return null;
  };
  return [{ file: copyPath(places.home, name), why: "It is missing, or of another version of kirokiu.", lines: ["+ (as in the installed kirokiu)"], make }];
}

function undo(places: Places, file: TextFile, text: string, why: string, name: CopyName | undefined): Change[] {
  const hasCopy = name !== undefined && existsSync(copyPath(places.home, name));
  const isChanged = file.text !== null && file.text !== text;
  if (!isChanged && !hasCopy) return [];
  if (isChanged) checkWritable(file);
  // Made by setup, and nobody has written anything into it since.
  const isOurs = isChanged && !file.isLink && /^\uFEFF?\s*(\{\s*\})?\s*$/.test(text) && readRecord(places.home).created.includes(file.path);
  const lines = isChanged ? difference(file.text!, text) : [];
  if (isOurs) lines.push("- (the file, which kirokiu setup made and which is empty then)");
  if (hasCopy) lines.push(`- ${copyPath(places.home, name)}`);
  const make = () => {
    let kept: string | null = null;
    if (isChanged) {
      kept = backUp(file, places.home);
      if (isOurs) deleteTextFile(file);
      else replaceTextFile(file, text);
    }
    if (hasCopy) removeCopy(places.home, name);
    const { created, bridge } = readRecord(places.home);
    record(places, { created: created.filter((path) => path !== file.path), bridge: bridge && name !== undefined });
    return kept;
  };
  return [{ file: isChanged ? file.path : copyPath(places.home, name!), why, lines, make }];
}

const record = ({ home }: Places, change: Parameters<typeof writeRecord>[1]) => writeRecord(home, change);

// ---- Reading ----

/** An empty file says as little as `{}`. */
const jsonOf = ({ text }: TextFile) => (text === null ? "{}\n" : /^\uFEFF?\s*$/.test(text) ? `${text}{}\n` : text);

function objectIn(file: TextFile): Record<string, Json> {
  let value: Json;
  try {
    value = parseJson(jsonOf(file));
  } catch (error) {
    const why = (error as Error).message.replace(/^JSON Parse error: /, "");
    throw new LeftAlone(`${file.path} isn't valid JSON (${why}). Comments and a comma at the end aren't allowed either`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new LeftAlone(`${file.path} isn't an object`);
  return value;
}

/** The settings, if hooks can be added to them. */
export function settingsIn(file: TextFile): Record<string, Json> {
  const settings = objectIn(file);
  const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
  const { hooks } = settings as { hooks?: { PreToolUse?: unknown } };
  if (hooks !== undefined && !isObject(hooks)) throw new LeftAlone(`"hooks" in ${file.path} isn't an object`);
  if (hooks?.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) {
    throw new LeftAlone(`"hooks.PreToolUse" in ${file.path} isn't a list`);
  }
  return settings;
}

function checkConfig(file: TextFile): void {
  objectIn(file);
  const { mistakes } = parseConfig(jsonOf(file));
  if (mistakes.length > 0) throw new LeftAlone([`Mistakes in ${file.path}:`, ...mistakes].join("\n- "));
}

/** What is at the beginning and the end of both stays out. */
function difference(before: string, after: string): string[] {
  const [old, now] = [before, after].map((text) => text.split(/\r?\n/)) as [string[], string[]];
  while (old.length > 0 && old[0] === now[0]) old.shift(), now.shift();
  while (old.length > 0 && now.length > 0 && old.at(-1) === now.at(-1)) old.pop(), now.pop();
  return [...old.filter(Boolean).map((line) => `- ${line}`), ...now.filter(Boolean).map((line) => `+ ${line}`)];
}

/** A token is about 4 letters of English. */
export const tokensOf = (text: string) => Math.ceil(text.length / 400) * 100;
