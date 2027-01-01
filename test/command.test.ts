import { describe, expect, test } from "bun:test";
import { type Command, help, parseInput, wantsHelp } from "../src/command.ts";
import { commands } from "../src/commands/index.ts";
import { awkwardArguments } from "./installed.ts";

const named = (name: string): Command => commands.find((command) => command.name === name)!;
const parse = (name: string, ...words: string[]) => parseInput(named(name), words);

test("everything after the first -- is the command, untouched", () => {
  expect(parse("run", "test", "--", ...awkwardArguments).command).toEqual(awkwardArguments);
  expect(parse("run", "test", "--", "--", "x").command).toEqual(["--", "x"]);
});

test("--help after -- belongs to the command", () => {
  expect(wantsHelp(["test", "--", "bun", "--help"])).toBe(false);
  expect(wantsHelp(["test", "--help", "--", "bun"])).toBe(true);
});

test("options go before or after the name, with a space or with =", () => {
  const expected = { long: true, alone: false, work: 12, by: "me" };
  expect(parse("run", "--long", "--work", "12", "--by=me", "test", "--", "x").options).toEqual(expected);
  expect(parse("run", "test", "--by", "me", "--work=12", "--long", "--", "x").options).toEqual(expected);
});

test("options that aren't given are false or undefined", () => {
  expect(parse("run", "test", "--", "x").options).toEqual({ long: false, alone: false, work: undefined, by: undefined });
});

describe("the options that the architecture names are in the help", () => {
  const options: [string, string[]][] = [
    ["run", ["--long", "--alone", "--work N", "--by WHO"]],
    ["hold", ["--long", "--alone", "--pid PID"]],
    ["queue", ["--json"]],
  ];
  test.each(options)("%s", (name, expected) => {
    for (const option of expected) expect(help(named(name))).toContain(`\n  ${option} `);
  });
});

describe("bad usage is explained", () => {
  const mistakes: [string, string][] = [
    ["run", "kirokiu run needs a name"],
    ["run -- x", "kirokiu run needs a name"],
    ["run test", "The command to run is missing. It goes after --"],
    ["run test --", "The command to run is missing. It goes after --"],
    ["run test bun test", "Too much for kirokiu run: bun test. The command to run goes after --"],
    ["run --long --alone test -- x", "Use only one of --long and --alone"],
    ["run --long=yes test -- x", "--long takes no value"],
    ["run -l test -- x", "kirokiu run has no option -l"],
    ["run --work many test -- x", '--work must be a number above 0, but is "many"'],
    ["run --work 0 test -- x", '--work must be a number above 0, but is "0"'],
    ["run test --by -- x", "--by needs a value: --by WHO"],
    ["run --by --long test -- x", "--by needs a value: --by WHO"],
    ["hold test -- x", "kirokiu hold takes no command after --"],
    ["hold --pid 1.5 test", '--pid must be a whole number above 0, but is "1.5"'],
    ["tail", "kirokiu tail needs an id"],
    ["wait last", 'id must be a whole number above 0, but is "last"'],
    ["service", "kirokiu service needs one of: status, stop"],
    ["service start", "kirokiu service needs one of: status, stop"],
    ["queue now", "Too much for kirokiu queue: now"],
  ];
  test.each(mistakes)("kirokiu %s", (line, message) => {
    const [name, ...words] = line.split(" ");
    expect(() => parse(name!, ...words)).toThrow(new Error(message));
  });
});
