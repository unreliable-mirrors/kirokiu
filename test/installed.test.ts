import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { version } from "../package.json";
import { lives } from "../src/platform/process.ts";
import { awkwardArguments, checkInstalled } from "./installed.ts";
import type { RunRow } from "../src/service/database.ts";
import { outcome, until, World } from "./service/world.ts";

// Packs this folder and installs it "globally" into a temporary folder, with the shims that Bun makes there.
const folder = mkdtempSync(join(tmpdir(), "kirokiu-install-"));
const env = {
  ...process.env,
  KIROKIU_RUN: undefined,
  CI: undefined,
  BUN_INSTALL: folder,
  BUN_INSTALL_BIN: join(folder, "bin"),
  BUN_INSTALL_GLOBAL_DIR: join(folder, "global"),
  BUN_INSTALL_CACHE_DIR: join(folder, "cache"),
};
const onWindows = process.platform === "win32";
const bin = join(folder, "bin", onWindows ? "kirokiu.exe" : "kirokiu");

beforeAll(() => {
  const packed = join(folder, "packed");
  bun(["pm", "pack", "--quiet", "--destination", packed]);
  const [archive] = readdirSync(packed);
  bun(["install", "--global", join(packed, archive!)]);
}, 30_000);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

function bun(words: string[]): void {
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, ...words], { cwd: join(import.meta.dir, ".."), env });
  if (exitCode !== 0) throw new Error(`bun ${words.join(" ")}: ${stderr}`);
}

test("the installed command works from any folder, whatever Bun finds there, and passes everything on untouched", async () => {
  expect(await checkInstalled(bin, env)).toHaveLength(5);
}, 60_000);

test("the .env of the folder it is called from doesn't reach it", () => {
  const project = join(folder, "project");
  mkdirSync(project);
  writeFileSync(join(project, ".env"), "FROM_THE_PROJECT=yes\n");
  const probe = join(project, "probe.ts");
  writeFileSync(probe, 'console.error("FROM_THE_PROJECT" in process.env ? "leaked" : "clean");\n');
  const { stdout, stderr } = Bun.spawnSync([bin, "--version"], {
    cwd: project,
    env: { ...env, BUN_OPTIONS: "--preload=./probe.ts" },
  });
  expect(stdout.toString()).not.toBe("");
  expect(stderr.toString().trim()).toBe("clean");
});

test.concurrent("ending the installed command by force ends what it runs, also where it is a program that starts Bun", async () => {
  await using world = await World.open();
  const words = ["run", "x", "--", process.execPath, join(import.meta.dir, "runner/child.ts"), "stay", "command"];
  const run = world.spawn([bin, ...words], { ...env, KIROKIU_HOME: world.home, CI: "1" });
  const command = await until("the command", () => world.children().command);
  process.kill(run.pid, "SIGKILL");
  await until("its end", () => !lives(command));
}, 30_000);

test.concurrent("asked to stop, the installed command ends what it runs, with the code of the signal", async () => {
  await using world = await World.open();
  const script = (name: string) => [process.execPath, join(import.meta.dir, "runner", name)];
  const words = [...(onWindows ? [...script("console.ts"), "0"] : []), bin, "run", "x", "--", ...script("child.ts"), "tree"];
  const run = world.spawn(words, { ...env, KIROKIU_HOME: world.home, CI: "1" });
  const all = await until("the tree", () => {
    const { command, child } = world.children();
    return command && child && [command, child];
  });
  if (onWindows) run.stdin.write("now\n");
  else process.kill(run.pid, "SIGTERM");
  void run.stdin.end();
  expect(await run.exited).toBe(onWindows ? 130 : 143);
  expect(all.filter(lives)).toEqual([]);
}, 30_000);

test.if(!onWindows)("a folder that is gone, or that nobody may enter any more, makes no mess", () => {
  const place = join(folder, "place");
  const call = (before: string, ...words: string[]) => {
    const script = `mkdir "$0" && cd "$0" && ${before} "$0" && exec "$@"`;
    const { exitCode, stdout, stderr } = Bun.spawnSync(["sh", "-c", script, place, bin, ...words], { env: { ...env, CI: "1" } });
    if (existsSync(place)) chmodSync(place, 0o700);
    rmSync(place, { recursive: true, force: true });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };
  const run = ["run", "x", "--", "echo", "on"];
  const results = ["rmdir", "chmod 0"].map((before) => [call(before, "--version"), call(before, ...run)]);
  const fine = [{ exitCode: 0, stdout: `${version}\n`, stderr: "" }, { exitCode: 0, stdout: "on\n", stderr: "" }];
  expect(results).toEqual([fine, fine]);
});

describe("the launcher of examples/, as a project calls it", () => {
  const launcher = join(import.meta.dir, "../examples/heavy.ts");
  const project = join(folder, "a project");
  mkdirSync(project);
  const print = join(project, "print.ts");
  writeFileSync(print, "process.stdout.write(JSON.stringify([process.argv.slice(2), await Bun.stdin.text()]));\nprocess.exit(7);\n");
  const empty = join(folder, "empty");
  mkdirSync(empty);
  // Inside a turn, so that nothing waits for a service.
  const ways = {
    "through kirokiu": { PATH: [join(folder, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter), KIROKIU_RUN: "1" },
    "on CI, without kirokiu": { PATH: empty, CI: "true" },
  };
  const launch = (words: string[], more: Record<string, string>) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, launcher, ...words], {
      cwd: project,
      env: { ...env, ...more },
      stdin: Buffer.from("some input"),
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };

  test.each(Object.entries(ways))("%s: arguments, input, output and exit code pass through", (_, way) => {
    const { exitCode, stdout, stderr } = launch(["--long", "a name", "--", process.execPath, print, ...awkwardArguments], way);
    expect({ exitCode, stderr }).toEqual({ exitCode: 7, stderr: "" });
    expect(JSON.parse(stdout)).toEqual([awkwardArguments, "some input"]);
  }, 20_000);

  test("it is kirokiu that runs the command", () => {
    const { exitCode, stderr } = launch(["--fast", "x", "--", "true"], ways["through kirokiu"]);
    expect({ exitCode, stderr }).toEqual({ exitCode: 64, stderr: expect.stringContaining("kirokiu run has no option --fast") });
  }, 20_000);

  test("without kirokiu it runs nothing, fails and says how to install it", () => {
    const { exitCode, stdout, stderr } = launch(["x", "--", process.execPath, print], { PATH: empty });
    expect({ exitCode, stdout }).toEqual({ exitCode: 127, stdout: "" });
    expect(stderr).toContain("bun install -g github:unreliable-mirrors/kirokiu\n");
  });

  test.if(process.platform === "win32")("an exit code of 256 doesn't become 0", () => {
    expect(launch(["x", "--", "cmd.exe", "/c", "exit 256"], { ...ways["on CI, without kirokiu"], PATH: process.env.PATH! }).exitCode).toBe(1);
  });

  test.if(process.platform !== "win32")("on CI a signal ends the command, and the exit code says so", async () => {
    await using world = await World.open();
    const command = ["sh", "-c", 'echo > "$KIROKIU_HOME/started"; exec sleep 30'];
    const run = world.spawn([process.execPath, launcher, "x", "--", ...command], { ...env, CI: "1", KIROKIU_HOME: world.home });
    await until("the command", () => existsSync(join(world.home, "started")));
    process.kill(run.pid, "SIGTERM");
    expect(await run.exited).toBe(143);
  }, 30_000);

  test.concurrent("ending it by force alone ends kirokiu and the command too", async () => {
    await using world = await World.open();
    await world.readyService();
    const command = [process.execPath, join(import.meta.dir, "runner/child.ts"), "tree"];
    const more = { ...env, ...ways["through kirokiu"], KIROKIU_RUN: undefined, KIROKIU_HOME: world.home };
    const run = world.spawn([process.execPath, launcher, "x", "--", ...command], more);
    const all = await until("the tree", () => {
      const { command, child } = world.children();
      return command && child && [command, child];
    });
    process.kill(run.pid, "SIGKILL");
    await until("their end", () => !all.some(lives));
    await until("the free turn", () => world.rows()[0]!.state !== "running");
  }, 30_000);

  // On Windows a console sends Ctrl+C to everybody in it, and on the others only the launcher gets the signal here.
  const signals = process.platform === "win32" ? [["Ctrl+C", 130]] as const : [["SIGINT", 130], ["SIGTERM", 143]] as const;
  for (const [signal, exitCode] of signals) {
    test.concurrent(`through kirokiu: ${signal} ends the command, and the exit code says so`, async () => {
      await using world = await World.open();
      const press = process.platform === "win32" ? [process.execPath, join(import.meta.dir, "runner/console.ts"), "0"] : [];
      const command = [process.execPath, join(import.meta.dir, "runner/child.ts"), "stay", "command"];
      const run = world.spawn([...press, process.execPath, launcher, "x", "--", ...command], { ...env, ...ways["through kirokiu"], KIROKIU_HOME: world.home });
      const child = await until("the command", () => world.children().command);
      if (press.length > 0) run.stdin.write("now\n");
      else process.kill(run.pid, signal as NodeJS.Signals);
      void run.stdin.end();
      expect(await run.exited).toBe(exitCode);
      await until("its end", () => !lives(child));
    }, 30_000);
  }
});

/** Whether all that has its outputs is gone soon: they close only then. */
const isGone = (child: ReturnType<World["spawn"]>) =>
  Promise.race([outcome(child).then(() => true), Bun.sleep(10_000).then(() => false)]);

test.concurrent("ending the installed tail or wait by force leaves nothing behind that goes on looking", async () => {
  await using world = await World.open();
  await world.readyService();
  const own = { ...env, KIROKIU_HOME: world.home };
  world.spawn([bin, "run", "x", "--", process.execPath, join(import.meta.dir, "runner/child.ts"), "lines", "1"], own);
  await until("the run", () => world.children().lines);
  const looks = ["tail", "wait"].map((command) => world.spawn([bin, command, "1"], own));
  await Bun.sleep(1_000);
  for (const look of looks) {
    expect(look.exitCode).toBeNull();
    look.kill("SIGKILL");
  }
  expect(await Promise.all(looks.map(isGone))).toEqual([true, true]);
}, 40_000);

test.concurrent.if(process.platform === "win32")("ending kirokiu.exe while Bun is still starting ends it too, and nothing is run", async () => {
  await using world = await World.open();
  await world.readyService();
  // Before the first line of kirokiu.
  writeFileSync(join(world.home, "early.ts"), `process.kill(process.ppid, "SIGKILL");\nawait Bun.sleep(300);\nawait Bun.write("killed", "");\n`);
  const own = { ...env, KIROKIU_HOME: world.home, BUN_OPTIONS: "--preload=./early.ts" };
  world.spawn([bin, "hold", "first"], { ...env, KIROKIU_HOME: world.home });
  await until("the first", () => world.rows()[0]?.state === "running");
  for (const words of [["run", "x", "--", "cmd", "/d", "/c", "mkdir started"], ["wait", "1"]]) {
    // Through a cmd that ends with it, so that Windows forgets kirokiu.exe altogether.
    expect(await isGone(world.spawn(["cmd", "/d", "/c", bin, ...words], own, world.home))).toBe(true);
    expect(existsSync(join(world.home, "killed"))).toBe(true);
    rmSync(join(world.home, "killed"));
  }
  expect(existsSync(join(world.home, "started"))).toBe(false);
  expect(world.rows()).toHaveLength(1);
}, 40_000);

describe.concurrent("the installed hold", () => {
  const caller = (world: World) => {
    const words = [process.execPath, join(import.meta.dir, "runner/child.ts"), "caller", "pipe", bin, "hold", "x"];
    return world.spawn(words, { ...env, KIROKIU_HOME: world.home });
  };
  const processOf = ({ pid, processStarted: started }: RunRow) => ({ pid, started });

  test("ends with a caller that is killed by force once it has the turn, and the turn is free", async () => {
    await using world = await World.open();
    await world.readyService();
    const script = caller(world);
    const [run] = await until("the turn", () => world.rows()[0]?.state === "running" && world.rows());
    await until("the work", () => world.children().work);
    script.kill("SIGKILL");
    await until("its end", () => !lives(processOf(run!)));
    await until("the free turn", () => world.rows()[0]!.state !== "running");
    expect(lives(world.children().work!)).toBe(true);
  }, 30_000);

  test("ends with a caller that is killed by force while it waits, and never gets a turn", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([bin, "hold", "first", "--alone"], { ...env, KIROKIU_HOME: world.home });
    await until("the first", () => world.rows()[0]?.state === "running");
    const script = caller(world);
    const run = await until("the second", () => world.rows()[1]);
    script.kill("SIGKILL");
    await until("its end", () => !lives(processOf(run)));
    await until("the free place", () => world.rows()[1]!.state !== "waiting");
    first.stdin.end();
    expect(await first.exited).toBe(0);
    expect(world.rows()[1]!.startedAt).toBeNull();
  }, 30_000);

  test("ends when it is ended by force itself, also where it is a program that starts Bun", async () => {
    await using world = await World.open();
    await world.readyService();
    // Its input stays open: this test has the other end.
    const words = [process.execPath, join(import.meta.dir, "runner/child.ts"), "outer", bin, "hold", "x"];
    world.spawn(words, { ...env, KIROKIU_HOME: world.home });
    const [run] = await until("the turn", () => world.rows()[0]?.state === "running" && world.rows());
    process.kill((await until("its id", () => world.children().inner)).pid, "SIGKILL");
    await until("its end", () => !lives(processOf(run!)));
    await until("the free turn", () => world.rows()[0]!.state !== "running");
  }, 30_000);

  // Each with its own queue: after one round it may know that these are small, and then several lead at once.
  test.each([
    ["passes", [0, 0, 0]],
    ["fails", [1, 1, 4]],
  ])("lets several scripts wait and one lead, as the README shows, and what it tests %s", async (result, exitCodes) => {
    await using world = await World.open();
    await world.readyService();
    const readme = await Bun.file(join(import.meta.dir, "../README.md")).text();
    const [, example] = readme.match(/```ts\n(\/\/ bun gather\.ts <branch>\n[\s\S]*?)```/)!;
    const project = join(world.home, "project");
    mkdirSync(project);
    writeFileSync(join(project, "gather.ts"), example!);
    writeFileSync(join(project, "package.json"), JSON.stringify({ scripts: { "test:together": "bun together.ts" } }));
    // Fails if it is told to, and a run of kirokiu inside doesn't wait.
    writeFileSync(
      join(project, "together.ts"),
      `import { appendFileSync, existsSync } from "node:fs";
const inner = Bun.spawnSync(["kirokiu", "run", "inner", "--alone", "--", "bun", "--version"]).exitCode;
appendFileSync("tested", JSON.stringify({ id: process.env.KIROKIU_RUN, inner, branches: process.argv.slice(2).sort() }) + "\\n");
process.exit(existsSync("broken") ? 4 : 0);\n`,
    );
    const path = [join(folder, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter);
    const branches = ["one", "topic/two", "three"];

    const hold = async (name: string) => {
      const before = world.rows().length;
      const hold = world.spawn([bin, "hold", name], { ...env, KIROKIU_HOME: world.home });
      await until(name, () => world.rows()[before]?.state === "running");
      return hold;
    };
    // There is room for two, and this leaves it for one.
    await hold("beside");

    /** Lets all of them wait behind somebody else, and returns how they end. */
    const gather = async () => {
      const first = await hold("first");
      const before = world.rows().length;
      const scripts = branches.map((branch) =>
        outcome(world.spawn([process.execPath, "gather.ts", branch], { ...env, KIROKIU_HOME: world.home, PATH: path }, project)),
      );
      await until("all to wait", () => world.rows().length === before + branches.length);
      first.stdin.end();
      return (await Promise.all(scripts)).map(({ exitCode }) => exitCode).sort();
    };
    const tested = () => readFileSync(join(project, "tested"), "utf8").trim().split("\n").map((line) => JSON.parse(line));

    if (result === "fails") writeFileSync(join(project, "broken"), "");
    expect(await gather()).toEqual(exitCodes);
    expect(tested()).toEqual([{ id: expect.any(String), inner: 0, branches: [...branches].sort() }]);
    expect(world.rows()[Number(tested()[0].id) - 1]).toMatchObject({ name: "gathered tests", state: "passed" });
  }, 60_000);
});
