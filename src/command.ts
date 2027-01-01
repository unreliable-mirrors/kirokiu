// What a command is, and how its arguments are read and its help is written.

import { UsageError } from "./errors.ts";

interface Flag {
  type: "flag";
  help: string;
}

interface Valued {
  /** `number` is any above 0, `id` is a whole one above 0. */
  type: "text" | "number" | "id";
  /** What the help calls the value, such as `N`. */
  value: string;
  help: string;
}

export type Options = Record<string, Flag | Valued>;

type ValueOf<Type> = Type extends "flag" ? boolean : Type extends "text" ? string | undefined : number | undefined;

export interface Input<O extends Options = Options> {
  /** As many as `args` of the command allows. */
  args: string[];
  options: { [K in keyof O]: ValueOf<O[K]["type"]> };
  /** Everything after `--`, untouched. Only for a command with `takesCommand`. */
  command: string[];
}

interface Arg {
  name: string;
  optional?: boolean;
  /** `id` is the number of a run. A list is the words that are allowed. */
  type?: "text" | "id" | readonly string[];
}

export interface Command<O extends Options = Options> {
  name: string;
  /** One line for the list of commands. */
  summary: string;
  /** More, for the command's own help. */
  details?: string;
  args?: readonly Arg[];
  options?: O;
  /** Options that can't be given together. */
  onlyOneOf?: readonly (keyof O & string)[];
  /** Whether a command follows after `--`. */
  takesCommand?: boolean;
  /** Returns the exit code. */
  run(input: Input<O>): number | Promise<number>;
}

/** Keeps the types of the options for `run`, and forgets them for the list of commands. */
export function defineCommand<const O extends Options = {}>(command: Command<O>): Command {
  return command as unknown as Command;
}

export function wantsHelp(words: readonly string[]): boolean {
  return splitAtDashes(words).own.some((word) => word === "--help" || word === "-h");
}

/** The first `--` ends kirokiu's own words. What follows is never looked at. */
function splitAtDashes(words: readonly string[]): { own: string[]; command: string[] | undefined } {
  const at = words.indexOf("--");
  return at < 0 ? { own: [...words], command: undefined } : { own: words.slice(0, at), command: words.slice(at + 1) };
}

export function parseInput(spec: Command, words: readonly string[]): Input {
  const { own, command } = splitAtDashes(words);
  const known = spec.options ?? {};
  const args: string[] = [];
  const options: Record<string, string | number | boolean | undefined> = {};
  for (const [name, option] of Object.entries(known)) options[name] = option.type === "flag" ? false : undefined;

  for (let i = 0; i < own.length; i++) {
    const word = own[i]!;
    if (!word.startsWith("-") || word === "-") {
      args.push(word);
      continue;
    }
    const equals = word.indexOf("=");
    const written = equals < 0 ? word : word.slice(0, equals);
    const name = written.startsWith("--") ? written.slice(2) : "";
    const option = Object.hasOwn(known, name) ? known[name] : undefined;
    if (!option) throw new UsageError(`kirokiu ${spec.name} has no option ${written}`);
    if (option.type === "flag") {
      if (equals >= 0) throw new UsageError(`${written} takes no value`);
      options[name] = true;
      continue;
    }
    let value: string | undefined;
    if (equals >= 0) value = word.slice(equals + 1);
    else if (own[i + 1] !== undefined && !own[i + 1]!.startsWith("-")) value = own[++i];
    if (!value) throw new UsageError(`${written} needs a value: ${written} ${option.value}`);
    options[name] = option.type === "text" ? value : toNumber(value, option.type, written);
  }

  const both = (spec.onlyOneOf ?? []).filter((name) => options[name]);
  if (both.length > 1) throw new UsageError(`Use only one of ${both.map((name) => `--${name}`).join(" and ")}`);

  checkArgs(spec, args);
  if (spec.takesCommand) {
    if (!command?.[0]) throw new UsageError("The command to run is missing. It goes after --");
  } else if (command) {
    throw new UsageError(`kirokiu ${spec.name} takes no command after --`);
  }
  return { args, options, command: command ?? [] };
}

function checkArgs(spec: Command, args: string[]): void {
  const expected = spec.args ?? [];
  const extra = args.slice(expected.length);
  if (extra.length > 0) {
    const hint = spec.takesCommand ? ". The command to run goes after --" : "";
    throw new UsageError(`Too much for kirokiu ${spec.name}: ${extra.join(" ")}${hint}`);
  }
  for (const [i, arg] of expected.entries()) {
    const given = args[i];
    if (given === undefined && arg.optional) continue;
    if (Array.isArray(arg.type)) {
      if (!given || !arg.type.includes(given)) {
        throw new UsageError(`kirokiu ${spec.name} needs one of: ${arg.type.join(", ")}`);
      }
    } else if (!given?.trim()) {
      throw new UsageError(`kirokiu ${spec.name} needs ${arg.type === "id" ? "an" : "a"} ${arg.name}`);
    } else if (arg.type === "id") {
      toNumber(given, "id", arg.name);
    }
  }
}

function toNumber(text: string, type: "number" | "id", what: string): number {
  const number = Number(text);
  const right = type === "id" ? /^\d+$/.test(text) && Number.isSafeInteger(number) : /^\d+(\.\d+)?$/.test(text);
  if (!right || number <= 0 || !Number.isFinite(number)) {
    throw new UsageError(`${what} must be a ${type === "id" ? "whole " : ""}number above 0, but is ${JSON.stringify(text)}`);
  }
  return number;
}

export function usage(spec: Command): string {
  const options = Object.entries(spec.options ?? {});
  const together = spec.onlyOneOf ?? [];
  const parts = ["kirokiu", spec.name];
  if (together.length > 0) parts.push(`[${together.map((name) => `--${name}`).join(" | ")}]`);
  for (const [name, option] of options) {
    if (!together.includes(name)) parts.push(`[${optionLabel(name, option)}]`);
  }
  for (const arg of spec.args ?? []) {
    if (Array.isArray(arg.type)) parts.push(arg.type.join(" | "));
    else parts.push(arg.optional ? `[${arg.name}]` : `<${arg.name}>`);
  }
  if (spec.takesCommand) parts.push("-- <command...>");
  return parts.join(" ");
}

export function help(spec: Command): string {
  const options = Object.entries(spec.options ?? {}).map(([name, option]): [string, string] => [
    optionLabel(name, option),
    option.help,
  ]);
  const sections = [`Usage: ${usage(spec)}`, spec.summary + (spec.details ? `\n\n${spec.details}` : "")];
  if (options.length > 0) sections.push(`Options:\n${table(options)}`);
  return `${sections.join("\n\n")}\n`;
}

const optionLabel = (name: string, option: Flag | Valued) =>
  option.type === "flag" ? `--${name}` : `--${name} ${option.value}`;

export function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}
