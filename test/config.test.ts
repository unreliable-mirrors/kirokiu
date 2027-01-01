import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, loadConfig, parseConfig } from "../src/config.ts";
import { KirokiuError } from "../src/errors.ts";
import { kirokiuHome } from "../src/home.ts";

const home = mkdtempSync(join(tmpdir(), "kirokiu-config-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

test("KIROKIU_HOME replaces ~/.kirokiu", () => {
  expect(kirokiuHome({})).toBe(join(homedir(), ".kirokiu"));
  expect(kirokiuHome({ KIROKIU_HOME: "" })).toBe(join(homedir(), ".kirokiu"));
  expect(kirokiuHome({ KIROKIU_HOME: home })).toBe(home);
});

test("a KIROKIU_HOME that isn't a full path is refused", () => {
  expect(() => kirokiuHome({ KIROKIU_HOME: "here" })).toThrow("KIROKIU_HOME must be a full path");
});

test("without config.json the defaults count", () => {
  const expected = {
    port: 4664,
    memoryToSpareGiB: 2,
    ordinaryPlace: { processors: 4, memoryGiB: 6 },
    keepLogsDays: 14,
    bridge: false,
    keepAwake: true,
  };
  expect(loadConfig(join(home, "missing"))).toEqual(expected);
});

test("config.json changes only what it names", () => {
  const { config, mistakes } = parseConfig('\uFEFF{ "port": 5000, "ordinaryPlace": { "memoryGiB": 3.5 }, "bridge": true }');
  expect(mistakes).toEqual([]);
  expect(config).toEqual({
    ...defaultConfig,
    port: 5000,
    ordinaryPlace: { processors: 4, memoryGiB: 3.5 },
    bridge: true,
  });
  expect(defaultConfig.port).toBe(4664);
  expect(defaultConfig.ordinaryPlace.memoryGiB).toBe(6);
});

test("the error names the file and every mistake, and has its own exit code", () => {
  const broken = join(home, "broken");
  mkdirSync(broken);
  writeFileSync(join(broken, "config.json"), '{ "port": "4664", "brigde": true }');
  try {
    loadConfig(broken);
    throw new Error("it was accepted");
  } catch (error) {
    expect(error).toBeInstanceOf(KirokiuError);
    const { message, exitCode } = error as KirokiuError;
    expect(exitCode).toBe(78);
    expect(message).toContain(join(broken, "config.json"));
    expect(message).toContain('"port"');
    expect(message).toContain('"brigde"');
  }
});

describe("a mistake is explained with the name of the setting", () => {
  const mistakes: [string, string][] = [
    ['{ "port": "4664" }', '"port" must be a whole number from 1 to 65535, but is "4664"'],
    ['{ "port": 70000 }', '"port" must be a whole number from 1 to 65535, but is 70000'],
    ['{ "memoryToSpareGiB": -1 }', '"memoryToSpareGiB" must be a number, 0 or more, but is -1'],
    ['{ "keepLogsDays": null }', '"keepLogsDays" must be a number above 0, but is null'],
    ['{ "bridge": "yes" }', '"bridge" must be true or false, but is "yes"'],
    ['{ "keepAwake": 0 }', '"keepAwake" must be true or false, but is 0'],
    ['{ "ordinaryPlace": { "processors": 0 } }', '"ordinaryPlace.processors" must be a number above 0, but is 0'],
    ['{ "ordinaryPlace": 4 }', '"ordinaryPlace" must be an object with processors and memoryGiB, but is 4'],
    [
      '{ "ordinaryPlace": { "memory": 6 } }',
      '"ordinaryPlace.memory" is not a setting. There are: ordinaryPlace.processors, ordinaryPlace.memoryGiB',
    ],
    [
      '{ "toString": 1 }',
      '"toString" is not a setting. There are: port, memoryToSpareGiB, ordinaryPlace, keepLogsDays, bridge, keepAwake',
    ],
    ["[]", 'it must be an object, such as { "port": 4664 }'],
  ];
  test.each(mistakes)("%s", (text, message) => {
    expect(parseConfig(text).mistakes).toEqual([message]);
  });
});

describe("broken JSON is explained with the setting where it breaks", () => {
  const mistakes: [string, string][] = [
    ['{\n  "port": 4664,\n  "bridge": yes\n}', 'near "bridge" in line 3'],
    ['{\n  "port": 46x64,\n  "bridge": true\n}', 'near "port" in line 2'],
    ['{\n  "port": 4664\n  "bridge": true\n}', 'near "bridge" in line 3'],
    ['{\n  "ordinaryPlace": {\n    "processors": 4,\n    "memoryGiB": \n  }\n}', 'near "memoryGiB" in line 4'],
    ["", "it isn't valid JSON: "],
  ];
  test.each(mistakes)("%j", (text, where) => {
    const [mistake, ...more] = parseConfig(text).mistakes;
    expect(more).toEqual([]);
    expect(mistake).toContain(where);
  });
});
