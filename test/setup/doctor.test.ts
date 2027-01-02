import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { bridgeOf, examine, type Finding } from "../../src/setup/doctor.ts";
import { writePause } from "../../src/service/files.ts";
import type { OlderQueue } from "../../src/service/protocol.ts";
import { freePort, World } from "../service/world.ts";
import { Computer } from "./computer.ts";

const onWindows = process.platform === "win32";

/** A computer on which all is well, with a `kirokiu` in PATH that nobody calls. */
async function healthy() {
  const computer = new Computer();
  computer.write(computer.config, JSON.stringify({ port: await freePort() }));
  if (!onWindows) chmodSync(computer.places.home, 0o700);
  computer.setup();
  const tools = join(computer.root, "tools");
  const name = onWindows ? "kirokiu.exe" : "kirokiu";
  computer.write(join(tools, name), "");
  chmodSync(join(tools, name), 0o755);
  const repo = join(computer.root, "repo");
  computer.write(join(repo, "kirokiu.json"), '{ "heavy": ["bun run test:slow"] }');
  const path = [tools, dirname(process.execPath)].join(delimiter);
  const look = (env: Record<string, string> = {}) => examine(computer.places, repo, { ...process.env, PATH: path, CI: "", ...env });
  return { computer, tools, repo, path, look };
}

const wrongIn = (findings: Finding[]) => findings.filter(({ state }) => state === "wrong");

/** The only thing that is wrong, which has to say how to repair it. */
function only(findings: Finding[]): string {
  const wrong = wrongIn(findings);
  expect(wrong).toHaveLength(1);
  expect(wrong[0]!.repair).toBeTruthy();
  return `${wrong[0]!.what} -> ${wrong[0]!.repair}`;
}

test("where all is well it finds nothing wrong, changes nothing and ends with 0", async () => {
  const { computer, path, look } = await healthy();
  using _ = computer;
  const all = computer.all();
  expect(wrongIn(await look())).toEqual([]);
  const { exitCode, stdout } = computer.kirokiu(["doctor"], { PATH: path });
  expect(stdout).toEndWith("\nAll is well.\n");
  expect(stdout).toContain("The hook works, and answered in ");
  expect(exitCode).toBe(0);
  expect(computer.all()).toEqual(all);
}, 30_000);

test("it says which projects kirokiu is for, and whether this one takes part", async () => {
  const { computer, repo } = await healthy();
  using _ = computer;
  const other = join(computer.root, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  const said = async (folder: string) => (await examine(computer.places, folder, { ...process.env, CI: "true" })).map(({ what }) => what).join("\n");
  const [here, there, above] = await Promise.all([said(repo), said(other), said(computer.root)]);
  expect(here).toContain("Agents get the rules only in projects with a kirokiu.json.");
  expect(here).toContain("An agent that starts here gets the rules from the hook");
  expect(here).toContain(`This project takes part, by ${join(repo, "kirokiu.json")}: 1 heavy command`);
  expect(there).toContain("This project doesn't take part, as it has no kirokiu.json. Agents don't get the rules here");
  expect(there).not.toContain("starts here");
  expect(above).toContain(`projects in it take part: ${repo}`);

  computer.setupForAll();
  const [hereToo, thereToo] = await Promise.all([said(repo), said(other)]);
  expect(hereToo).toContain("Agents get the rules in every project");
  expect(hereToo).toContain("This project takes part");
  expect(thereToo).toContain("but agents get the rules, as in every project");
}, 30_000);

test("on a computer without setup it names the rules and the hook, makes nothing and ends with 1", () => {
  using computer = new Computer();
  const { exitCode, stdout } = computer.kirokiu(["doctor"]);
  expect(exitCode).toBe(1);
  expect(stdout).toContain("WRONG  ");
  expect(stdout).toContain("for SessionStart and SubagentStart, so agents don't get the rules");
  expect(stdout).toContain("for PreToolUse, so nothing stops a heavy command");
  expect(stdout).toContain("What to do: Ask the user to call kirokiu setup in a terminal");
  expect(computer.all()).toEqual({});
}, 30_000);

test("a Bun that is too old, or none, and a kirokiu that isn't in PATH", async () => {
  const { computer, tools, look } = await healthy();
  using _ = computer;
  const wrong = wrongIn(await look({ PATH: join(computer.root, "empty") })).map(({ what }) => what);
  expect(wrong).toEqual(["Bun isn't in PATH", expect.stringContaining("kirokiu isn't in PATH here")]);
  // There is no small program for Windows at hand that says so.
  if (onWindows) return;
  computer.write(join(tools, "bun"), "#!/bin/sh\necho 1.4.9\n");
  chmodSync(join(tools, "bun"), 0o755);
  expect(only(await look())).toContain("Bun 1.4.9 in ");
}, 30_000);

test("another program on the port", async () => {
  const { computer, look } = await healthy();
  using _ = computer;
  const { port } = JSON.parse(readFileSync(computer.config, "utf8"));
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
  expect(only(await look())).toMatch(new RegExp(`^Port ${port} can't be used .*"port": ${port + 1}`));
  await new Promise((resolve) => other.close(resolve));
  expect(wrongIn(await look())).toEqual([]);
}, 30_000);

test("the service: one that runs, and why the last one couldn't start", async () => {
  await using world = await World.open();
  using computer = new Computer();
  const places = { ...computer.places, home: world.home };
  await world.service();
  const findings = await examine(places, computer.root);
  expect(findings.map(({ what }) => what)).toContainEqual(expect.stringMatching(/^The service runs: version /));

  const { computer: other, look } = await healthy();
  using _ = other;
  other.write(join(other.places.home, "service-error.json"), '{ "at": 1, "message": "The disk is full" }');
  expect(only(await look())).toContain("The service couldn't start the last time: The disk is full");
}, 60_000);

test("a queue that a person has paused is worth knowing, and nothing is wrong with it", async () => {
  const { computer, look } = await healthy();
  using _ = computer;
  writePause(computer.places.home, Date.now());
  const findings = await look();
  expect(wrongIn(findings)).toEqual([]);
  expect(findings).toContainEqual({ state: "note", what: expect.stringMatching(/^A person has paused the queue, at \d.*: nothing new starts$/), repair: expect.stringContaining("kirokiu open") });
}, 30_000);

test("a folder that others can read", async () => {
  const { computer, look } = await healthy();
  using _ = computer;
  const { home } = computer.places;
  if (onWindows) Bun.spawnSync(["icacls", home, "/grant", "*S-1-1-0:(OI)(CI)R"]);
  else chmodSync(home, 0o755);
  expect(only(await look())).toContain("Others on this computer can read");
}, 30_000);

test("config.json and kirokiu.json with mistakes, and a list with a script that asks for its turn by itself", async () => {
  const { computer, repo, look } = await healthy();
  using _ = computer;
  computer.write(join(repo, "kirokiu.json"), '{ "heavy": ["bun run test:slow", "a && b"] }');
  expect(only(await look())).toContain('"a && b" in "heavy" must be one command');
  computer.write(join(repo, "kirokiu.json"), '{ "heavy": ["bun run test:slow"] }');
  computer.write(join(repo, "package.json"), '{ "scripts": { "test:slow": "kirokiu run test:slow -- bun test slow" } }');
  expect(only(await look())).toContain("asks for its turn by itself (see package.json)");
  rmSync(join(repo, "package.json"));
  computer.write(computer.config, '{ "prot": 1 }');
  expect(wrongIn(await look()).map(({ what }) => what).join()).toContain('"prot" is not a setting');
}, 30_000);

test("what is wrong with the rules and the hook", async () => {
  const { computer, look } = await healthy();
  using _ = computer;
  const { home } = computer.places;
  const settings = readFileSync(computer.settings, "utf8");
  const after = async (change: () => void) => {
    change();
    const said = only(await look());
    computer.write(computer.settings, settings);
    computer.setup();
    return said;
  };
  const rewrite = (change: (settings: any) => void) => () => {
    const all = JSON.parse(settings);
    change(all);
    computer.write(computer.settings, JSON.stringify(all));
  };
  const hookIn = (all: any) => all.hooks.PreToolUse[0];

  expect(await after(() => rmSync(join(home, "kirokiu-rules.md")))).toContain("kirokiu-rules.md is missing, or not of this version");
  expect(await after(() => computer.write(join(home, "kirokiu-hook.ts"), "older"))).toContain("kirokiu-hook.ts is missing");
  expect(await after(rewrite((all) => (hookIn(all).matcher = "Bash")))).toContain("leaves out Bash or PowerShell");
  expect(await after(rewrite((all) => (hookIn(all).hooks[0].command = "/old/bun")))).toContain("isn't the one of this kirokiu");
  expect(await after(rewrite((all) => (all.disableAllHooks = true)))).toContain('"disableAllHooks"');
  expect(await after(() => computer.write(computer.settings, "{"))).toContain("isn't valid JSON");
  expect(await after(rewrite((all) => delete all.hooks.SubagentStart))).toContain("for SubagentStart, so agents don't get the rules");
  expect(await after(rewrite((all) => (all.hooks.SessionStart[0].hooks[0].command = "/old/bun")))).toContain("isn't the one of this kirokiu");
  expect(wrongIn(await look())).toEqual([]);
  // Who chose all projects is told how to keep that.
  computer.setupForAll();
  rmSync(join(home, "kirokiu-rules.md"));
  expect(only(await look())).toContain("call kirokiu setup --all-projects in a terminal");
  computer.setupForAll();
  computer.write(computer.settings, settings);
  expect(only(await look())).toContain("Agents get the rules twice");
  computer.setup();
  expect(wrongIn(await look())).toEqual([]);
  for (const matcher of ["^(Bash|PowerShell)$", "*", ".*", "PowerShell, Bash"]) {
    rewrite((all) => (hookIn(all).matcher = matcher))();
    expect({ matcher, wrong: wrongIn(await look()) }).toEqual({ matcher, wrong: [] });
  }
}, 60_000);

test("the bridge: off beside an older queue, files that can't be used, another temporary folder, and a service from before", async () => {
  const { computer, look } = await healthy();
  using _ = computer;
  mkdirSync(computer.places.older, { recursive: true });
  const findings = await look();
  expect(wrongIn(findings)).toEqual([]);
  expect(findings).toContainEqual({ state: "note", what: expect.stringContaining("The bridge is off, but"), repair: expect.stringContaining("kirokiu setup") });
  computer.setup();
  expect((await look()).map(({ what }) => what)).toContain("The bridge is on");

  const older: OlderQueue = { folder: computer.places.older, places: 2, holders: [], trouble: null };
  expect(bridgeOf({ older }, null)).toEqual([{ state: "right", what: `The bridge is on: 2 places in ${older.folder}` }]);
  expect(only(bridgeOf({ older: { ...older, trouble: { why: "EACCES", goesWithout: true } } }, null))).toContain("can't be used: EACCES");
  expect(only(bridgeOf({ older }, "elsewhere"))).toContain("They don't know of each other");
  expect(only(bridgeOf({}))).toContain("the service started before that");
}, 30_000);
