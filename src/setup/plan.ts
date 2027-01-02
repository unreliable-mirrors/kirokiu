// What setup would change, and how each change is made and taken back. Nothing is changed here before somebody calls
// `make`, and each change is shown by its `lines` first.

import { existsSync } from "node:fs";
import { parseConfig } from "../config.ts";
import { makeHome } from "../service/files.ts";
import { copyPath, hookName, isCurrent, ownText, removeCopy, rulesName, writeCopy, type CopyName } from "./copies.ts";
import { addHooks, callsRight, findHooks, hookEvents, isStart, removeHooks } from "./hook-entry.ts";
import { parseJson, set, take, type Json } from "./json-edit.ts";
import { configFile, memoryFile, settingsFile, type Places } from "./places.ts";
import { readRecord, writeRecord } from "./record.ts";
import { addImport, findImports, leadsHome, removeImports } from "./rules-import.ts";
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
  /** What starts it, for whoever has to call it again. */
  command: string;
  /** Which projects it is about. Nothing if it takes back. */
  scope?: string;
  changes: Change[];
  /** Files that are left alone, and why. */
  troubles: string[];
}

const allProjects = "kirokiu setup --all-projects";

/**
 * Agents get the rules in one of two ways: in projects with a `kirokiu.json` from the hook, which looks for it when they
 * start, or everywhere from the user's CLAUDE.md. Which one is set can be seen from that file, and is written nowhere else.
 */
export function planSetup(places: Places, forAll = false): Plan {
  const rules = `the rules for heavy runs, about ${tokensOf(ownText(rulesName))} tokens`;
  const stops = "Claude Code then stops a command that kirokiu.json of a repo lists as heavy, if it isn't started through kirokiu.";
  const hooks = () => {
    const file = readTextFile(settingsFile(places));
    settingsIn(file);
    const before = jsonOf(file);
    const text = addHooks(before, places.home, forAll);
    const gives = `When an agent starts in a project with a kirokiu.json, the hook also gives it ${rules}.`;
    const noLonger = findHooks(parseJson(before)).some(isStart) ? " The hook no longer gives agents the rules, as they have them from CLAUDE.md." : "";
    const why = forAll ? stops + noLonger : `${stops} ${gives}`;
    return editWithCopies(places, file, before, text, why, forAll ? [hookName] : [hookName, rulesName]);
  };
  const everywhere = () => {
    const file = readTextFile(memoryFile(places));
    const text = addImport(file.text ?? "", places.claude, places.home);
    return editWithCopies(places, file, file.text, text, `Agents then read ${rules}, in each session and in every project.`, [rulesName]);
  };
  const notEverywhere = () => {
    const file = readTextFile(memoryFile(places));
    const text = removeImports(file.text ?? "", places.claude);
    const why = "Until now agents got the rules in every project. Without this line they get them only in those with a kirokiu.json, from the hook.";
    return remove(places, file, text, why, [], () => {
      if (!handsOverRules(places)) throw new LeftAlone(`${file.path} keeps the line, as the hook that takes its place isn't set up`);
    });
  };
  const command = forAll ? allProjects : "kirokiu setup";
  const scope = forAll
    ? "This is for every project on this computer: agents get the rules in all of them, also without a kirokiu.json.\nFor only the projects with that file: kirokiu setup"
    : `This is only for projects with a kirokiu.json. In all others agents work as if kirokiu weren't installed.\nTo give them the rules in every project: ${allProjects}`;
  // What gives the rules comes before what takes them away.
  return collect({ command, scope }, [
    ...(forAll ? [everywhere, hooks] : [hooks, notEverywhere]),
    () => {
      if (!existsSync(places.older)) return [];
      const file = readTextFile(configFile(places));
      const before = jsonOf(file);
      checkConfig(file);
      // Whoever has written false has decided it already.
      if ("bridge" in (parseJson(before) as object)) return [];
      const why = `The older queue is on this computer (${places.older}). With the bridge, kirokiu and the projects that still use it don't start too much together. The service reads this when it starts: if it runs, kirokiu service stop.`;
      return edit(places, file, set(before, ["bridge"], true), why, [], () => record(places, { bridge: true }));
    },
  ]);
}

/** Takes back what `planSetup` has done, and nothing else. */
export function planUndo(places: Places): Plan {
  // The rules go with what leads to them.
  const isImported = concernsAll(places);
  return collect({ command: "kirokiu setup --undo" }, [
    () => {
      const file = readTextFile(memoryFile(places));
      const text = removeImports(file.text ?? "", places.claude);
      return remove(places, file, text, "Agents no longer get the rules.", isImported ? [rulesName] : []);
    },
    () => {
      const file = readTextFile(settingsFile(places));
      if (file.text !== null) settingsIn(file);
      const text = file.text === null ? "" : removeHooks(jsonOf(file));
      const why = `Heavy commands outside kirokiu are no longer stopped${isImported ? "" : ", and agents no longer get the rules"}.`;
      return remove(places, file, text, why, isImported ? [hookName] : [hookName, rulesName]);
    },
    () => {
      // Without the record it was the user who turned it on.
      if (!readRecord(places.home).bridge) return [];
      const file = readTextFile(configFile(places));
      if (file.text === null) return [];
      const before = jsonOf(file);
      if ((parseJson(before) as { bridge?: unknown }).bridge !== true) return [];
      const why = "Kirokiu no longer takes part in the older queue, once the service starts again: kirokiu service stop.";
      return remove(places, file, take(before, ["bridge"]), why, [], () => {}, () => record(places, { bridge: false }));
    },
  ]);
}

/** Whether agents get the rules in every project, and not only in those with a `kirokiu.json`. */
export function concernsAll(places: Places): boolean {
  try {
    return findImports(readTextFile(memoryFile(places)).text ?? "", places.claude).some((each) => leadsHome(each, places.home));
  } catch (error) {
    if (error instanceof LeftAlone) return false;
    throw error;
  }
}

/** Whether the hook is called for both, the sessions and their subagents. */
function handsOverRules(places: Places): boolean {
  const right = findHooks(settingsIn(readTextFile(settingsFile(places)))).filter((each) => callsRight(each, places.home));
  return new Set(right.filter(isStart).map(({ event }) => event)).size === hookEvents.length - 1;
}

function collect(head: Pick<Plan, "command" | "scope">, parts: (() => Change[])[]): Plan {
  const plan: Plan = { ...head, changes: [], troubles: [] };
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

/** And where everything leads to the copies already, but one is gone or of another version, only that one. */
function editWithCopies(places: Places, file: TextFile, before: string | null, text: string, why: string, names: CopyName[]): Change[] {
  return before === text ? names.flatMap((name) => copy(places, name)) : edit(places, file, text, why, names);
}

function edit(places: Places, file: TextFile, text: string, why: string, names: CopyName[], then = () => {}): Change[] {
  if (file.text === text) return [];
  checkWritable(file);
  const make = () => {
    makeHome(places.home);
    // First what it leads to.
    for (const name of names) writeCopy(places.home, name);
    const kept = backUp(file, places.home);
    replaceTextFile(file, text);
    if (file.text === null) record(places, { created: [...readRecord(places.home).created, file.path] });
    then();
    return kept;
  };
  return [{ file: file.path, why, lines: difference(file.text ?? "", text), make }];
}

function copy(places: Places, name: CopyName): Change[] {
  if (isCurrent(places.home, name)) return [];
  const make = () => {
    makeHome(places.home);
    writeCopy(places.home, name);
    return null;
  };
  return [{ file: copyPath(places.home, name), why: "It is missing, or of another version of kirokiu.", lines: ["+ (as in the installed kirokiu)"], make }];
}

/** `check` may still throw when it is to be made, and `then` comes last. */
function remove(places: Places, file: TextFile, text: string, why: string, names: CopyName[], check = () => {}, then = () => {}): Change[] {
  const copies = names.filter((name) => existsSync(copyPath(places.home, name)));
  const isChanged = file.text !== null && file.text !== text;
  if (!isChanged && copies.length === 0) return [];
  if (isChanged) checkWritable(file);
  // Made by setup, and nobody has written anything into it since.
  const isOurs = isChanged && !file.isLink && /^\uFEFF?\s*(\{\s*\})?\s*$/.test(text) && readRecord(places.home).created.includes(file.path);
  const lines = isChanged ? difference(file.text!, text) : [];
  if (isOurs) lines.push("- (the file, which kirokiu setup made and which is empty then)");
  for (const name of copies) lines.push(`- ${copyPath(places.home, name)}`);
  const make = () => {
    check();
    let kept: string | null = null;
    if (isChanged) {
      kept = backUp(file, places.home);
      if (isOurs) deleteTextFile(file);
      else replaceTextFile(file, text);
    }
    for (const name of copies) removeCopy(places.home, name);
    record(places, { created: readRecord(places.home).created.filter((path) => path !== file.path) });
    then();
    return kept;
  };
  return [{ file: isChanged ? file.path : copyPath(places.home, copies[0]!), why, lines, make }];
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
  const { hooks } = settings as { hooks?: Record<string, unknown> };
  if (hooks !== undefined && !isObject(hooks)) throw new LeftAlone(`"hooks" in ${file.path} isn't an object`);
  for (const event of hookEvents) {
    if (hooks?.[event] !== undefined && !Array.isArray(hooks[event])) throw new LeftAlone(`"hooks.${event}" in ${file.path} isn't a list`);
  }
  return settings;
}

function checkConfig(file: TextFile): void {
  objectIn(file);
  const { mistakes } = parseConfig(jsonOf(file));
  if (mistakes.length > 0) throw new LeftAlone([`Mistakes in ${file.path}:`, ...mistakes].join("\n- "));
}

/** Only the lines that are new or gone, in their order. The user's own between them stay out, as settings may hold secrets. */
function difference(before: string, after: string): string[] {
  const [old, now] = [before, after].map((text) => text.split(/\r?\n/)) as [string[], string[]];
  while (old.length > 0 && old[0] === now[0]) old.shift(), now.shift();
  while (old.length > 0 && now.length > 0 && old.at(-1) === now.at(-1)) old.pop(), now.pop();
  // How many lines can stay from here to the end of both.
  const stay = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      stay[i]![j] = old[i] === now[j] ? stay[i + 1]![j + 1]! + 1 : Math.max(stay[i + 1]![j]!, stay[i]![j + 1]!);
    }
  }
  const lines: string[] = [];
  for (let [i, j] = [0, 0]; i < old.length || j < now.length; ) {
    if (i < old.length && old[i] === now[j]) i++, j++;
    else if (j === now.length || (i < old.length && stay[i + 1]![j]! >= stay[i]![j + 1]!)) lines.push(`- ${old[i++]}`);
    else lines.push(`+ ${now[j++]}`);
  }
  return lines.filter((line) => line.trim().length > 1);
}

/** A token is about 4 letters of English. */
export const tokensOf = (text: string) => Math.ceil(text.length / 400) * 100;
