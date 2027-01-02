// The hook that Claude Code calls
// - before every shell command of every agent. It stops one that `kirokiu.json` of the repo lists as heavy and that
//   isn't started through kirokiu, and says what to write instead.
// - when a session or a subagent starts. In a project with a `kirokiu.json` it hands over the rules, and nowhere else.
//
// - `kirokiu setup` copies this one file into kirokiu's folder. So it may import nothing of kirokiu, and as little as
//   possible besides: each import is time that every shell command waits.
// - It guards against mistakes and isn't a wall. Where it can't be sure, it lets the command through. It does so too if
//   anything is wrong with itself: a broken kirokiu.json is for `kirokiu doctor` to explain.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type Shell = "bash" | "powershell";

interface Word {
  /** Without its quotes. */
  text: string;
  /** Where it begins in what the agent wrote. */
  start: number;
}

/** One program with its arguments, as it stands between `&&`, `|` and the like. */
interface Call {
  words: string[];
  /** Where `kirokiu run` has to be put in. */
  at: number;
  /** Where it would run. */
  folder: string;
}

// ---- kirokiu.json ----

export interface Heavy {
  written: string;
  words: string[];
  /** It ends in ` *`: whatever follows, it is heavy. */
  withAnything: boolean;
}

/** What is right in it counts, also beside a mistake. */
export function parseProject(text: string): { heavy: Heavy[]; mistakes: string[] } {
  const heavy: Heavy[] = [];
  const mistakes: string[] = [];
  let given: unknown;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { heavy, mistakes: [`it isn't valid JSON: ${(error as Error).message.replace(/^JSON Parse error: /, "")}`] };
  }
  if (typeof given !== "object" || given === null || Array.isArray(given)) {
    return { heavy, mistakes: ['it must be an object, such as { "heavy": ["bun run test:slow"] }'] };
  }
  for (const name of Object.keys(given)) {
    if (name !== "heavy") mistakes.push(`${JSON.stringify(name)} is not a setting. There is only "heavy"`);
  }
  const list = (given as { heavy?: unknown }).heavy;
  if (!Array.isArray(list)) {
    return { heavy, mistakes: [...mistakes, '"heavy" must be a list of commands, such as ["bun run test:slow"]'] };
  }
  for (const written of list as unknown[]) {
    const mistake = (why: string) => mistakes.push(`${JSON.stringify(written)} in "heavy" ${why}`);
    if (typeof written !== "string" || !written.trim()) {
      mistake("must be a command in quotes");
      continue;
    }
    const withAnything = /\s\*\s*$/.test(written);
    // Read like PowerShell, where a backslash is only a backslash.
    const calls = callsIn(written.replace(/\s\*\s*$/, ""), "powershell", "");
    if (calls.length !== 1) mistake(startsKirokiu(written) ? ownTurn : "must be one command, without && or the like");
    else heavy.push({ written, words: calls[0]!.words, withAnything });
  }
  return { heavy, mistakes };
}

const ownTurn = "asks for its turn by itself, so it doesn't belong in the list";
const startsKirokiu = (text: string) => /^\s*kirokiu(\.exe)?\s/i.test(text);

/** That of the repo: the next one upwards, but not above the folder that has `.git`, which in a worktree is a file. */
export function findProjectFile(folder: string): string | null {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const file = join(at, "kirokiu.json");
    if (existsSync(file)) return file;
    if (existsSync(join(at, ".git")) || dirname(at) === at) return null;
  }
}

// ---- Is it heavy? ----

/**
 * Options may stand anywhere, and behind it too. But a name or a file behind it is most often only a part of the work:
 * `bun test` doesn't mean `bun test one.test.ts`, which should start at once.
 */
export function isHeavy({ words: listed, withAnything }: Heavy, words: readonly string[]): boolean {
  let found = 0;
  let next = 0;
  for (; next < words.length && found < listed.length; next++) {
    if (isSame(words[next]!, listed[found]!, found === 0)) found++;
    else if (found === 0 || !words[next]!.startsWith("-")) return false;
  }
  if (found < listed.length) return false;
  const rest = words.slice(next).filter((word) => word !== "--");
  if (rest.some((word) => word === "--help" || word === "-h")) return false;
  if (withAnything || rest.length === 0) return true;
  return rest[0]!.startsWith("-") && !rest.some((word) => !word.startsWith("-") && /[/\\]|\.[a-z]\w*$/i.test(word));
}

function isSame(word: string, listed: string, isProgram: boolean): boolean {
  if (!isProgram) return asPath(word) === asPath(listed);
  // `/usr/bin/bun` is `bun`, but not if the list says which one.
  return /[/\\]/.test(listed) ? asPath(word) === asPath(listed) : nameOf(word) === nameOf(listed);
}

const asPath = (word: string) => word.replaceAll("\\", "/").replace(/^\.\//, "");
/** The program's own name, without its folder and the ending that Windows allows to leave out. */
const nameOf = (word: string) => word.replace(/^.*[/\\]/, "").replace(/\.(exe|cmd|bat)$/i, "");

/** The same work should always get the same name: the last word of the listed command that isn't an option. */
function runName({ words }: Heavy): string {
  const word = words.findLast((each) => !each.startsWith("-")) ?? words[0]!;
  return word.replace(/^.*[/\\](?=.)/, "").replace(/[^\w:.-]/g, "-").replace(/^-+|-+$/g, "") || "heavy";
}

// ---- Reading the command ----

/** What may stand before a program without being one that kirokiu could start. */
const skipped = new Set("if then elif else while until do time ! { exec command builtin return try finally".split(" "));
/** Programs that start the one behind them. */
const wrappers = new Set("env timeout gtimeout nohup nice ionice stdbuf setsid caffeinate xvfb-run winpty sudo".split(" "));
const isAssignment = (word: string) => /^[A-Za-z_]\w*\+?=/.test(word);

/** Every program that the text starts, as far as that can be seen from the text. */
export function callsIn(text: string, shell: Shell, folder: string): Call[] {
  const calls: Call[] = [];
  const onPowerShell = shell === "powershell";
  const escape = onPowerShell ? "`" : "\\";
  /** What ends a word, outside of quotes. */
  const ends = onPowerShell ? /[\s;&|<>(){}]/ : /[\s;&|<>()]/;
  let at = 0;
  let hereDocuments: { end: string; mayIndent: boolean }[] = [];

  const readAll = (isInside: boolean): void => {
    let words: Word[] = [];
    const finish = () => {
      if (words.length > 0) add(words);
      words = [];
    };
    while (at < text.length) {
      const char = text[at]!;
      if (char === "\n") {
        finish();
        at++;
        skipHereDocuments();
      } else if (/\s/.test(char)) at++;
      else if (char === escape && /^\r?\n/.test(text.slice(at + 1, at + 3))) at += text[at + 1] === "\r" ? 3 : 2;
      else if (char === "#") at = behind("\n") - (text.includes("\n", at) ? 1 : 0);
      else if (onPowerShell && text.startsWith("<#", at)) at = behind("#>");
      else if (char === "<" || char === ">" || (!onPowerShell && /^&>/.test(text.slice(at, at + 2)))) {
        // `2>` and, in PowerShell, `*>`.
        const last = words.at(-1);
        if (last && /^(\d|\*)$/.test(last.text) && last.start === at - 1) words.pop();
        redirect();
      } else if (/[;&|]/.test(char)) {
        finish();
        at++;
      } else if (char === "(" || (onPowerShell && char === "{")) {
        at++;
        inside();
      } else if (char === ")" || (onPowerShell && char === "}")) {
        finish();
        at++;
        if (isInside) return;
      } else words.push(readWord());
    }
    finish();
  };

  /** A `cd` in brackets counts only there. */
  const inside = () => {
    const before = folder;
    readAll(true);
    folder = before;
  };

  /** Where it goes on behind the next of these, or the end of the text. */
  const behind = (end: string, from = at + 1): number => {
    const found = text.indexOf(end, from);
    return found < 0 ? text.length : found + end.length;
  };

  /** Its target is a file and no argument. */
  const redirect = () => {
    const sign = /^(&?>>?[&|]?|<<<|<<-?|<>|<&?)/.exec(text.slice(at, at + 4))![0];
    at += sign.length;
    // `<(...)` holds commands.
    if (text[at] === "(") return;
    while (text[at] === " " || text[at] === "\t") at++;
    if (at >= text.length || ends.test(text[at]!)) return;
    const target = readWord().text;
    if (!onPowerShell && /^<<-?$/.test(sign)) hereDocuments.push({ end: target, mayIndent: sign === "<<-" });
  };

  const skipHereDocuments = () => {
    for (const { end, mayIndent } of hereDocuments) {
      while (at < text.length) {
        const from = at;
        at = behind("\n", at);
        const line = text.slice(from, at).replace(/\r?\n$/, "");
        if ((mayIndent ? line.replace(/^\t+/, "") : line) === end) break;
      }
    }
    hereDocuments = [];
  };

  const readWord = (): Word => {
    const start = at;
    let word = "";
    while (at < text.length && !ends.test(text[at]!)) {
      const char = text[at]!;
      if (char === escape) {
        word += text[at + 1] ?? "";
        at += 2;
      } else if (onPowerShell && /^@["']\r?\n/.test(text.slice(at, at + 4))) {
        at = behind(`\n${text[at + 1]}@`);
      } else if (char === "'") {
        const end = behind("'");
        word += text.slice(at + 1, end - 1);
        at = end;
      } else if (char === '"') {
        at++;
        while (at < text.length && text[at] !== '"') {
          if (text[at] === escape) word += text[++at] ?? "";
          else if (text.startsWith("$(", at)) {
            word += "$()";
            at += 2;
            inside();
            continue;
          } else word += text[at];
          at++;
        }
        at++;
      } else if (!onPowerShell && text.startsWith("$(", at)) {
        word += "$()";
        at += 2;
        inside();
      } else if (!onPowerShell && char === "`") {
        const end = behind("`");
        word += text.slice(at, end);
        at = end;
      } else {
        word += char;
        at++;
      }
    }
    return { text: word, start };
  };

  const add = (all: Word[]) => {
    let first = 0;
    let wrapper: Word | undefined;
    if (onPowerShell && /^\$/.test(all[0]!.text) && /^\+?=$/.test(all[1]?.text ?? "")) first = 2;
    for (; first < all.length; first++) {
      const { text: word } = all[first]!;
      if (isAssignment(word) || (!wrapper && skipped.has(word))) continue;
      if (wrappers.has(nameOf(word))) wrapper ??= all[first]!;
      // Its own options, and how long or how nice.
      else if (!wrapper || !/^-|^\d+(\.\d+)?[smhd]?$/.test(word)) break;
    }
    const own = all.slice(first);
    if (own.length === 0) return;
    const words = own.map((word) => word.text);
    const program = nameOf(words[0]!).toLowerCase();
    const start = (wrapper ?? own[0]!).start;

    if (/^(cd|chdir|pushd|sl|set-location|push-location)$/.test(program)) {
      const to = words.slice(1).find((word) => !/^-|^\/d$/i.test(word));
      // With a variable in it nobody knows where it leads. Most often it is the folder of the repo.
      if (to && !/^~|[$`]/.test(to)) folder = resolve(folder, onThisSystem(to));
      return;
    }
    // Everything behind it has its turn.
    if (program === "kirokiu") return;
    const inner = innerCommand(program, words);
    if (inner) {
      // The line in the quotes stays as it is, and goes through kirokiu as a whole.
      for (const call of callsIn(inner.text, inner.shell, folder)) calls.push({ ...call, at: start });
    } else calls.push({ words, at: start, folder });
  };

  readAll(false);
  return calls;
}

/** What `bash -c "..."` and the like are to run. */
function innerCommand(program: string, words: string[]): { text: string; shell: Shell } | null {
  const behind = (flag: RegExp) => {
    const at = words.findIndex((word, i) => i > 0 && flag.test(word));
    return at < 0 || at + 1 >= words.length ? null : words.slice(at + 1);
  };
  if (/^(ba|z|da|k)?sh$/.test(program)) {
    const script = behind(/^-[a-z]*c$/)?.[0];
    return script === undefined ? null : { text: script, shell: "bash" };
  }
  const line = program === "cmd" ? behind(/^\/{1,2}[ck]$/i) : /^(powershell|pwsh)$/.test(program) ? behind(/^-c(ommand)?$/i) : null;
  return line && { text: line.join(" "), shell: "powershell" };
}

/** Git Bash writes `/c/work` for `C:/work`. */
const onThisSystem = (path: string) =>
  process.platform === "win32" ? path.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : path;

// ---- The rules ----

/**
 * The `kirokiu.json` of each project that an agent in this folder works on: its own, or else those right below, as some
 * start in the folder that holds their repos.
 */
export function projectFiles(folder: string, home = homedir()): string[] {
  const own = findProjectFile(folder);
  if (own) return [own];
  // Everything is somewhere below these two, and on macOS a look into some folders of the user makes the system ask.
  const at = resolve(folder);
  if (at === resolve(home) || at === dirname(at)) return [];
  const below = readdirSync(at, { withFileTypes: true }).filter((each) => each.isDirectory());
  return below.map(({ name }) => join(at, name, "kirokiu.json")).filter((file) => existsSync(file)).sort();
}

/** What an agent that starts in this folder gets to read, or "" if no project there takes part. */
export function rulesFor(folder: string, rules: () => string): string {
  const files = projectFiles(folder);
  if (files.length === 0) return "";
  // Claude Code cuts off what has more than 10,000 characters.
  const named = files.slice(0, 20).map((file) => `- ${file}`);
  if (files.length > named.length) named.push(`- and ${files.length - named.length} more`);
  return `Projects with a kirokiu.json take part in kirokiu, the queue for heavy work on this computer. Here that is so by:
${named.join("\n")}

The rules below count for the work in ${files.length === 1 ? "that project" : "those projects"}, and not in a project without such a file.

${rules()}`;
}

// ---- The answer ----

/** The command as it should be written, or null if it may start as it is. */
export function instead(command: string, shell: Shell, folder: string): { heavy: string; file: string; command: string } | null {
  const lists = new Map<string, { file: string; heavy: Heavy[] } | null>();
  const listFor = (from: string) => {
    if (!lists.has(from)) {
      const file = findProjectFile(from);
      lists.set(from, file ? { file, heavy: parseProject(readFileSync(file, "utf8")).heavy } : null);
    }
    return lists.get(from);
  };
  const stopped = new Map<number, { heavy: Heavy; file: string }>();
  for (const { words, at, folder: from } of callsIn(command, shell, folder)) {
    const list = listFor(from);
    const heavy = list?.heavy.find((each) => isHeavy(each, words));
    if (heavy && !stopped.has(at)) stopped.set(at, { heavy, file: list!.file });
  }
  const [first] = stopped.values();
  if (!first) return null;
  let better = command;
  // From the end, so that the places before stay right.
  for (const [at, { heavy }] of [...stopped].sort(([one], [other]) => other - one)) {
    better = `${better.slice(0, at)}kirokiu run ${runName(heavy)} -- ${better.slice(at)}`;
  }
  return { heavy: first.heavy.written, file: first.file, command: better };
}

/** What Claude Code gets to read, or "" to let the command through. */
export function answerTo(input: string, env: Record<string, string | undefined>): string {
  // It belongs to a run that has its turn, or the computer is there for it alone. As in `kirokiu run`.
  if (env.KIROKIU_RUN || !["", "0", "false"].includes((env.CI ?? "").toLowerCase())) return "";
  const { hook_event_name, tool_name, tool_input, cwd } = JSON.parse(input);
  if (typeof cwd !== "string") return "";
  if (hook_event_name === "SessionStart" || hook_event_name === "SubagentStart") {
    // Setup puts them beside this file.
    const additionalContext = rulesFor(cwd, () => readFileSync(join(import.meta.dir, "kirokiu-rules.md"), "utf8"));
    return additionalContext && JSON.stringify({ hookSpecificOutput: { hookEventName: hook_event_name, additionalContext } });
  }
  const command = tool_input?.command;
  if (typeof command !== "string") return "";
  const better = instead(command, tool_name === "PowerShell" ? "powershell" : "bash", cwd);
  if (!better) return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Nothing was run. ${better.file} lists this as heavy: ${better.heavy}
So it has to ask kirokiu for its turn. Run this instead, in the background:

${better.command}

It may wait long. Don't stop it for that, and don't start it twice. If kirokiu doesn't work, say so and stop: kirokiu doctor tells what is wrong. kirokiu sop prints the rules for heavy work.`,
    },
  });
}

if (import.meta.main) {
  try {
    process.stdout.write(answerTo(readFileSync(0, "utf8"), process.env));
  } catch {
    // Never in the way.
  }
}
