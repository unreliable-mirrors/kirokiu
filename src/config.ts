import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exitCodes, KirokiuError } from "./errors.ts";
import { kirokiuHome } from "./home.ts";

export interface Config {
  /** Where the service listens, on 127.0.0.1. */
  port: number;
  /** Memory that no run is given. */
  memoryToSpareGiB: number;
  /** What a run counts as while its cost isn't known. */
  ordinaryPlace: { processors: number; memoryGiB: number };
  keepLogsDays: number;
  /** Whether to take part in the older queue's lock files too. */
  bridge: boolean;
  /** Whether the computer is kept from going to sleep by itself while something runs. */
  keepAwake: boolean;
}

export const defaultConfig: Config = {
  port: 4664,
  memoryToSpareGiB: 2,
  ordinaryPlace: { processors: 4, memoryGiB: 6 },
  keepLogsDays: 14,
  bridge: false,
  keepAwake: true,
};

interface Rule {
  expected: string;
  ok: (value: unknown) => boolean;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const yesOrNo: Rule = { expected: "true or false", ok: (value) => typeof value === "boolean" };
const moreThanZero: Rule = { expected: "a number above 0", ok: (value) => isNumber(value) && value > 0 };

type Rules<T> = { [K in keyof T]: T[K] extends object ? Rules<T[K]> : Rule };

const rules: Rules<Config> = {
  port: {
    expected: "a whole number from 1 to 65535",
    ok: (value) => Number.isInteger(value) && isNumber(value) && value >= 1 && value <= 65535,
  },
  memoryToSpareGiB: { expected: "a number, 0 or more", ok: (value) => isNumber(value) && value >= 0 },
  ordinaryPlace: { processors: moreThanZero, memoryGiB: moreThanZero },
  keepLogsDays: moreThanZero,
  bridge: yesOrNo,
  keepAwake: yesOrNo,
};

/** The settings in `config.json`, and the defaults for those it leaves out. Every mistake is named at once. */
export function loadConfig(home: string = kirokiuHome()): Config {
  const path = join(home, "config.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(defaultConfig);
    throw new KirokiuError(`Can't read ${path}: ${(error as Error).message}`, exitCodes.config);
  }
  const { config, mistakes } = parseConfig(text);
  if (mistakes.length > 0) {
    throw new KirokiuError([`Mistakes in ${path}:`, ...mistakes].join("\n- "), exitCodes.config);
  }
  return config;
}

export function parseConfig(text: string): { config: Config; mistakes: string[] } {
  const config = structuredClone(defaultConfig);
  const mistakes: string[] = [];
  // Some Windows editors put a byte order mark in front.
  const json = text.replace(/^\uFEFF/, "");

  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch (error) {
    const why = (error as Error).message.replace(/^JSON Parse error: /, "");
    return { config, mistakes: [`it isn't valid JSON${whereItBreaks(json)}: ${why}`] };
  }
  if (!isObject(given)) return { config, mistakes: ['it must be an object, such as { "port": 4664 }'] };

  apply(given, rules as unknown as RuleTree, config as unknown as Record<string, unknown>, "", mistakes);
  return { config, mistakes };
}

interface RuleTree {
  [name: string]: Rule | RuleTree;
}

const isRule = (rule: Rule | RuleTree): rule is Rule => typeof rule.ok === "function";

function apply(
  given: Record<string, unknown>,
  tree: RuleTree,
  target: Record<string, unknown>,
  prefix: string,
  mistakes: string[],
): void {
  for (const [name, value] of Object.entries(given)) {
    const fullName = JSON.stringify(prefix + name);
    const rule = Object.hasOwn(tree, name) ? tree[name] : undefined;
    if (!rule) {
      mistakes.push(`${fullName} is not a setting. There are: ${Object.keys(tree).map((known) => prefix + known).join(", ")}`);
    } else if (isRule(rule)) {
      if (rule.ok(value)) target[name] = value;
      else mistakes.push(`${fullName} must be ${rule.expected}, but is ${JSON.stringify(value)}`);
    } else if (isObject(value)) {
      apply(value, rule, target[name] as Record<string, unknown>, `${prefix}${name}.`, mistakes);
    } else {
      mistakes.push(`${fullName} must be an object with ${Object.keys(rule).join(" and ")}, but is ${JSON.stringify(value)}`);
    }
  }
}

/** The parser doesn't say where it stopped. The mistake is at the last setting up to which the text is still right. */
function whereItBreaks(json: string): string {
  let where = "";
  for (const match of json.matchAll(/"([^"\\\n]*)"\s*:/g)) {
    const before = json.slice(0, match.index).trimEnd().replace(/,$/, "");
    if (!["}", "}}"].some((end) => parses(before + end))) continue;
    where = ` near "${match[1]}" in line ${json.slice(0, match.index).split("\n").length}`;
  }
  return where;
}

function parses(json: string): boolean {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}
