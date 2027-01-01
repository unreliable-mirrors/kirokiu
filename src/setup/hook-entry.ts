// The entry in Claude Code's settings that calls the hook.

import { realpathSync } from "node:fs";
import { aloneFlags } from "../platform/detached.ts";
import { copyPath, hookName } from "./copies.ts";
import { append, parseJson, set, take, type Json, type Path } from "./json-edit.ts";

interface Handler {
  type: string;
  command: string;
  args: string[];
  timeout: number;
  onFailure: string;
}

/** Claude Code has a tool for each, and on Windows agents use both. Commands of its Monitor count as Bash. */
const matcher = "Bash|PowerShell";

/**
 * How the hook is called, and the only place that says so.
 *
 * - With `args` Claude Code starts Bun directly. Otherwise a shell would start first, on Windows Git Bash, and every
 *   shell command of every agent would wait for it too.
 * - Without the flags Bun would use the .env, bunfig.toml and tsconfig.json of the folder that the agent works in, and a
 *   `preload` there would run in the hook, or stop it.
 * - Should the hook fail or take longer than these seconds, the command goes ahead. That is so by default too, except
 *   on Windows without Git Bash.
 */
export function hookHandler(home: string): Handler {
  return {
    type: "command",
    command: bunPath(),
    args: [...aloneFlags, copyPath(home, hookName)],
    timeout: 10,
    onFailure: "continue",
  };
}

/** The one in PATH, if it is this one: behind its real path there may be a version, which an update would take away. */
function bunPath(): string {
  const real = (path: string) => realpathSync(path).toLowerCase();
  const inPath = Bun.which("bun");
  try {
    if (inPath && real(inPath) === real(process.execPath)) return inPath;
  } catch {
    // Then it isn't this one.
  }
  return process.execPath;
}

export interface FoundHook {
  path: Path;
  matcher: unknown;
  handler: Record<string, unknown>;
  /** Its group has no other. */
  isAlone: boolean;
}

type Settings = { hooks?: { PreToolUse?: { matcher?: unknown; hooks?: unknown }[] } };

/** Every handler that calls kirokiu's hook, whatever the user changed around it. */
export function findHooks(settings: unknown): FoundHook[] {
  const groups = (settings as Settings | null)?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group, i) => {
    const handlers = Array.isArray(group?.hooks) ? (group.hooks as (FoundHook["handler"] | null)[]) : [];
    return handlers.flatMap((handler, j) => {
      if (!handler || !JSON.stringify([handler.command, handler.args]).includes(hookName)) return [];
      return [{ path: ["hooks", "PreToolUse", i, "hooks", j], matcher: group.matcher, handler, isAlone: handlers.length === 1 }];
    });
  });
}

/** Whether Claude Code calls it for both tools. Its rules for a matcher are in its documentation of hooks. */
export function coversShells(matcher: unknown): boolean {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  if (typeof matcher !== "string") return false;
  return ["Bash", "PowerShell"].every((tool) => {
    if (/^[\w\-\s,|]*$/.test(matcher)) return matcher.split(/[|,]/).some((name) => name.trim() === tool);
    try {
      return new RegExp(matcher).test(tool);
    } catch {
      return false;
    }
  });
}

export const callsRight = ({ handler }: FoundHook, home: string) => {
  const { command, args } = hookHandler(home);
  return handler.command === command && Bun.deepEquals(handler.args, args);
};

/** The same text if there is nothing to do. `text` has to be right JSON. */
export function addHook(text: string, home: string): string {
  const handler = hookHandler(home);
  const all = findHooks(parseJson(text));
  if (all.some((each) => callsRight(each, home))) return text;
  const [found] = all;
  if (!found) return append(text, ["hooks", "PreToolUse"], { matcher, hooks: [{ ...handler }] });
  // Bun or kirokiu's folder is somewhere else now. What the user set besides stays.
  return set(text, found.path, { ...found.handler, command: handler.command, args: handler.args } as Json);
}

export function removeHooks(text: string): string {
  for (;;) {
    const found = findHooks(parseJson(text)).at(-1);
    if (!found) return text;
    // A group without hooks is of no use. One that has others stays.
    text = take(text, found.isAlone ? found.path.slice(0, 3) : found.path);
  }
}
