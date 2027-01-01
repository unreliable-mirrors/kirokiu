// The line in the user's CLAUDE.md through which every agent gets the rules.

import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { copyPath, rulesName } from "./copies.ts";
import { eolOf } from "./json-edit.ts";

/**
 * As Claude Code wants a path: with `/` on all systems, and a `\` before each space. From `~` where that is possible,
 * so that it is the same for everybody.
 */
export function importOf(home: string): string {
  const path = copyPath(home, rulesName);
  const fromUser = relative(homedir(), path);
  const isInside = !fromUser.startsWith("..") && !isAbsolute(fromUser);
  return `@${(isInside ? `~/${fromUser}` : path).replaceAll("\\", "/").replaceAll(" ", "\\ ")}`;
}

export interface Import {
  start: number;
  end: number;
  /** The full path it leads to. */
  path: string;
}

/**
 * Every import of kirokiu's rules, whatever else the user wrote around it. Claude Code doesn't look for imports in
 * code, and takes comments out, so what is in there doesn't count.
 */
export function findImports(text: string, claude: string): Import[] {
  const blank = (part: string) => part.replace(/[^\n]/g, " ");
  const visible = text
    .replace(/^ {0,3}(`{3,}|~{3,}).*(?:\n(?!^ {0,3}\1).*)*(?:\n.*)?/gm, blank)
    .replace(/<!--[^]*?(-->|$)/g, blank)
    .replace(/(`+)(?!`)[^]*?[^`]\1(?!`)/g, blank);
  const found: Import[] = [];
  for (const match of visible.matchAll(/(?<=^|\s)@((?:\\ |[^\s])+)/g)) {
    const written = match[1]!.replaceAll("\\ ", " ");
    if (!written.endsWith(`/${rulesName}`) && written !== rulesName) continue;
    const path = written.startsWith("~/") ? join(homedir(), written.slice(2)) : resolve(claude, written);
    found.push({ start: match.index, end: match.index + match[0].length, path });
  }
  return found;
}

export function leadsHome({ path }: Import, home: string): boolean {
  const own = resolve(copyPath(home, rulesName));
  return process.platform === "win32" ? path.toLowerCase() === own.toLowerCase() : path === own;
}

/** One line more at the end, or an import that leads elsewhere put right. The same text if there is nothing to do. */
export function addImport(text: string, claude: string, home: string): string {
  const line = importOf(home);
  const found = findImports(text, claude);
  if (found.some((each) => leadsHome(each, home))) return text;
  const [other] = found;
  if (other) return text.slice(0, other.start) + line + text.slice(other.end);
  const eol = eolOf(text);
  const isEmpty = /^\uFEFF?$/.test(text);
  const atEnd = isEmpty || text.endsWith("\n") ? text + line + eol : text + eol + line;
  if (findImports(atEnd, claude).length > 0) return atEnd;
  // The end is inside of code or a comment that nobody closed.
  const mark = text.startsWith("\uFEFF") ? 1 : 0;
  return text.slice(0, mark) + line + eol + text.slice(mark);
}

/** Takes the whole line if there is nothing else on it, and otherwise only the import. */
export function removeImports(text: string, claude: string): string {
  for (const { start, end } of findImports(text, claude).reverse()) {
    const lineStart = text.slice(0, start).search(/[^\n\uFEFF]*$/);
    const behind = text.indexOf("\n", end);
    const lineEnd = behind < 0 ? text.length : behind + 1;
    const isAlone = !(text.slice(lineStart, start) + text.slice(end, lineEnd)).trim();
    let from = isAlone ? lineStart : text.slice(0, start).search(/[ \t]*$/);
    const to = isAlone ? lineEnd : end;
    // The last line, without an end of its own: then the one before had none either.
    if (isAlone && behind < 0) from = text.slice(0, lineStart).search(/\r?\n$|$/);
    text = text.slice(0, from) + text.slice(to);
  }
  return text;
}
