// Finds the program of a command before anything waits for it, and says how to start it. Shells do this for what is
// typed into them. What they alone know, such as `cd` or `a && b`, isn't a program.

import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { exitCodes, KirokiuError } from "../errors.ts";

export interface Program {
  /** The file to start. */
  path: string;
  /** What it gets, its own name first. */
  words: string[];
  /** The words are parts of a command line already, and nothing may be quoted again. Only on Windows. */
  isVerbatim?: boolean;
}

const onWindows = process.platform === "win32";

/** Throws with the exit code that shells use: 127 if there is no such program, and 126 if it can't be started. */
export function findProgram(command: readonly string[], env: Record<string, string | undefined> = process.env): Program {
  const [name = "", ...args] = command;
  const found = look(name, env.PATH ?? "");
  if (!found) throw new KirokiuError(missing(name), exitCodes.notFound);
  if (!found.canStart) throw new KirokiuError(unable(found.path), exitCodes.cannotStart);
  if (/\.(cmd|bat)$/i.test(found.path)) return throughCmd(found.path, args);
  return { path: found.path, words: [name, ...args] };
}

/** What to say, and the exit code, if the system itself refuses to start it. */
export function refused(program: Program, error: unknown): KirokiuError {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOENT") return new KirokiuError(`${program.path} is gone, or what it needs to start`, exitCodes.notFound);
  return new KirokiuError(`${program.path} can't be started: ${message}`, exitCodes.cannotStart);
}

function missing(name: string): string {
  const shell = onWindows ? "cmd /c" : "sh -c";
  const hint = /\s/.test(name)
    ? `\nAfter -- goes one program, and each argument apart. For a line of the shell: ${shell} "..."`
    : `\nIf it is a part of the shell: ${shell} "${name} ..."`;
  return `There is no program ${JSON.stringify(name)}${isPath(name) ? "" : " in PATH"}. Nothing was run.${hint}`;
}

const unable = (path: string) =>
  onWindows
    ? `Windows can't start ${path} by itself. Nothing was run.\nPut the program that reads it in front, such as: bash ${path}`
    : `${path} isn't a program, or you may not run it. Nothing was run.`;

const isPath = (name: string) => name.includes("/") || (onWindows && /[\\:]/.test(name));

interface Found {
  path: string;
  canStart: boolean;
}

/** In the folders of PATH, or only there where a path leads. Never in the working folder by the name alone. */
function look(name: string, path: string): Found | null {
  if (name === "") return null;
  const folders = isPath(name) ? [""] : path.split(delimiter).map((folder) => folder.replace(/^"(.*)"$/, "$1"));
  let second: Found | null = null;
  for (const folder of folders) {
    if (folder === "" && !isPath(name)) continue;
    const file = isAbsolute(name) ? name : resolve(join(folder, name));
    const found = onWindows ? lookOnWindows(file) : lookOnUnix(file);
    if (found?.canStart) return found;
    second ??= found;
  }
  return second;
}

function lookOnUnix(path: string): Found | null {
  const info = statSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  try {
    accessSync(path, constants.X_OK);
    return { path, canStart: info.isFile() };
  } catch {
    return { path, canStart: false };
  }
}

/** `npm` is a script for other systems, and `npm.cmd` beside it the one for Windows. So the endings go first. */
function lookOnWindows(path: string): Found | null {
  const startable = [".com", ".exe", ".bat", ".cmd"];
  const isStartable = startable.includes(extname(path).toLowerCase());
  for (const ending of isStartable ? ["", ...startable] : startable) {
    if (isFile(path + ending)) return { path: path + ending, canStart: true };
  }
  return isFile(path) ? { path, canStart: false } : null;
}

/** Without following links: what the Microsoft Store puts into PATH can be started, but not looked into. */
function isFile(path: string): boolean {
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A .cmd or .bat file is read by cmd.exe, which looks at the whole line once more: outside of quotes `&` begins another
 * command, and even inside them `%PATH%` is filled in. So every word is quoted, a quote is doubled, and `%cd:~,%`,
 * which stands for nothing, comes between a percent sign and what follows. There is no way to pass on a new line.
 */
function throughCmd(path: string, args: readonly string[]): Program {
  if (args.some((arg) => /[\r\n]/.test(arg))) {
    throw new KirokiuError(
      `${path} is read by cmd.exe, which can't take an argument with more than one line. Nothing was run.`,
      exitCodes.cannotStart,
    );
  }
  const line = [path, ...args].map(quoteForCmd).join(" ");
  return {
    path: join(process.env.SystemRoot ?? "C:\\Windows", "System32\\cmd.exe"),
    // Without what the registry may add: commands at each start, and `!` as another percent sign.
    words: ["cmd.exe", "/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`],
    isVerbatim: true,
  };
}

/** Backslashes count double before a quote, also before the one at the end. */
const quoteForCmd = (word: string) =>
  `"${word.replace(/(\\*)"/g, '$1$1""').replace(/%/g, "%%cd:~,%").replace(/(\\+)$/, "$1$1")}"`;
