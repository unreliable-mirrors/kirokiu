import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { totalmem, tmpdir } from "node:os";
import { join } from "node:path";
import { commandLine } from "../src/platform/detached.ts";
import { splitLine, wordsOf } from "../src/platform/end-process.ts";
import { endLeftovers } from "../src/platform/leftovers.ts";
import { makeTree } from "../src/platform/make-tree.ts";
import { freeMemoryGiB } from "../src/platform/memory.ts";
import { closeOnWindows } from "../src/platform/private-folder.ts";
import { priorityOf } from "../src/platform/priority.ts";
import { findProgram } from "../src/platform/program.ts";
import { lives, startOf, thisProcess, type ProcessId } from "../src/platform/process.ts";
import { until, World } from "./service/world.ts";

const onWindows = process.platform === "win32";
const folder = mkdtempSync(join(tmpdir(), "kirokiu-platform-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const sleeper = (env: Record<string, string | undefined> = {}) =>
  Bun.spawn([process.execPath, "-e", "await Bun.sleep(40_000)"], {
    env: { ...process.env, KIROKIU_RUN: undefined, KIROKIU_HOME: undefined, ...env },
    stdio: ["ignore", "ignore", "ignore"],
  });

test("a process lives by its id and its start, and not once it has ended", async () => {
  const child = sleeper();
  const started = startOf(child.pid)!;
  expect(started).toBeString();
  expect(startOf(child.pid)).toBe(started);
  expect(lives({ pid: child.pid, started })).toBe(true);
  expect(lives({ pid: child.pid, started: thisProcess().started })).toBe(false);
  child.kill("SIGKILL");
  await child.exited;
  expect(startOf(child.pid)).toBeNull();
  for (const pid of [0, -1, 1.5, 2 ** 31 - 2]) expect(startOf(pid)).toBeNull();
});

test("two programs read the same start for the same process", () => {
  const script = `import { startOf } from ${JSON.stringify(join(import.meta.dir, "../src/platform/process.ts"))}; console.log(startOf(${process.pid}));`;
  const { stdout } = Bun.spawnSync([process.execPath, "-e", script]);
  expect(stdout.toString().trim()).toBe(thisProcess().started);
});

test("free memory is more than nothing and less than all", () => {
  const free = freeMemoryGiB();
  expect(free).toBeGreaterThan(0.05);
  expect(free).toBeLessThan(totalmem() / 2 ** 30);
});

test.if(onWindows)("a command line gives a program the same words again", () => {
  const words = ["two words", "", 'say "hi"', "ends with \\", "\\\\server\\share\\", 'a\\"b', "ñ 日本"];
  const line = commandLine([process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", ...words]);
  const { stdout } = Bun.spawnSync(["cmd", "/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true });
  expect(JSON.parse(stdout.toString())).toEqual(words);
});

test("the words that a process was started with are read as they were given", async () => {
  const words = ["two words", 'say "hi"', "ends with \\", "\\\\server\\share\\", 'a\\"b', "ñ 日本", ""];
  expect(splitLine(commandLine(words))).toEqual(words);
  expect(splitLine('"all" but "one"')).toEqual([]);
  const command = [process.execPath, "-e", "await Bun.sleep(40_000)", ...words];
  const child = onWindows
    ? Bun.spawn([command[0]!, commandLine(command.slice(1))], { stdio: ["ignore", "ignore", "ignore"], windowsVerbatimArguments: true, argv0: `"${command[0]}"` })
    : Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] });
  try {
    await until("its words", () => Bun.deepEquals(wordsOf(child.pid), command), 5_000);
  } finally {
    child.kill("SIGKILL");
  }
});

test.if(onWindows)("a home outside the user's folder is closed to everybody else", () => {
  const closed = join(folder, "closed");
  mkdirSync(closed);
  closeOnWindows(closed);
  const { stdout } = Bun.spawnSync(["icacls", closed]);
  expect(stdout.toString().match(/:\([^\r\n]*/g)).toEqual([":(OI)(CI)(F)"]);
});

test.if(!onWindows)("what a lost run left is found by its mark: run 1 isn't run 12, nor run 1 of another home", async () => {
  const home = join(folder, "home");
  const mark = { KIROKIU_RUN: "1", KIROKIU_HOME: home };
  // The second one is an orphan in a session of its own, which only the mark leads to.
  const ours = [sleeper(mark), sleeper({ ...mark, KIROKIU_HOME: `${home}/` })];
  const others = [
    sleeper({ ...mark, KIROKIU_RUN: "12" }),
    sleeper({ ...mark, KIROKIU_HOME: join(folder, "another") }),
    sleeper({ KIROKIU_RUN: "1" }),
    sleeper({ KIROKIU_HOME: home, NOTE: "KIROKIU_RUN=1" }),
    Bun.spawn([process.execPath, "-e", "await Bun.sleep(40_000)", "KIROKIU_RUN=1", `KIROKIU_HOME=${home}`], {
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "ignore", "ignore"],
    }),
  ];
  try {
    // Their environment can be read once they have become the program that they run.
    await Bun.sleep(300);
    expect(endLeftovers(1, home)).toBe(true);
    expect(await Promise.all(ours.map(({ exited }) => exited))).toEqual([137, 137]);
    expect(others.map(({ pid }) => startOf(pid) !== null)).toEqual(others.map(() => true));
  } finally {
    for (const child of [...ours, ...others]) child.kill("SIGKILL");
  }
});

test.if(!onWindows)("the pipe of a command is closed once it was read, and also if nobody wants the rest", async () => {
  const nextFile = () => {
    const file = openSync(folder, "r");
    closeSync(file);
    return file;
  };
  const words = ["sh", "-c", "echo one; echo two; sleep 0.1; echo three; exit 7"];
  const before = nextFile();
  for (let i = 0; i < 10; i++) {
    const tree = makeTree(null);
    const { output, error, exitCode } = tree.start({ program: findProgram(words), env: process.env, output: "read" });
    let text = "";
    // It would throw if Bun had closed it before us.
    for await (const chunk of output!) {
      text += Buffer.from(chunk).toString();
      if (i % 2) break;
    }
    if (error) for await (const _ of error);
    if (i % 2 === 0) expect({ text, exitCode: await exitCode }).toEqual({ text: "one\ntwo\nthree\n", exitCode: 7 });
    await exitCode;
    await tree.end(false);
  }
  await until("all files to be closed", () => nextFile() <= before, 5_000);
}, 20_000);

describe.concurrent("a detached program", () => {
  interface Shown extends ProcessId {
    env: Record<string, string>;
    folder: string;
  }

  /** Starts one from a caller that has a mark and a secret, and then ends the caller and all that hangs from it. */
  async function outlives(job: string, end: (caller: number) => void): Promise<Shown> {
    await using world = await World.open();
    const caller = world.spawn([process.execPath, join(import.meta.dir, "service/caller.ts"), world.home, job], {
      KIROKIU_RUN: "1",
      SOME_SECRET: "in the caller's environment",
      BUN_OPTIONS: "--smol",
    });
    const path = join(world.home, "shown.json");
    await until("the program", () => existsSync(path));
    const shown = (await Bun.file(path).json()) as Shown;
    try {
      // The step has ended too, or it would end with the caller as well.
      await until("the caller", async () => (await caller.stdout.getReader().read()).done === false);
      end(caller.pid);
      await caller.exited;
      await Bun.sleep(300);
      expect(lives(shown)).toBe(true);
      // Whoever may go back to the ordinary priority does.
      expect(priorityOf(shown.pid)).toBe(onWindows || process.getuid!() === 0 ? 0 : 10);
    } finally {
      if (lives(shown)) process.kill(shown.pid, "SIGKILL");
      await until("its end", () => !lives(shown));
    }
    expect(shown.folder).toBe(world.home);
    for (const name of ["KIROKIU_RUN", "SOME_SECRET", "BUN_OPTIONS"]) expect(shown.env).not.toHaveProperty(name);
    return shown;
  }

  /** As the tools of agents do it: whatever can be found from the caller by parent id. */
  function endTree(pid: number): void {
    if (onWindows) {
      Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(pid)]);
      return;
    }
    const table = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]).stdout.toString().trim().split("\n");
    const pairs = table.map((line) => line.trim().split(/\s+/).map(Number) as [number, number]);
    const tree = [pid];
    for (const parent of tree) tree.push(...pairs.filter(([, of]) => of === parent).map(([child]) => child));
    for (const each of tree) {
      try {
        process.kill(each, "SIGKILL");
      } catch {}
    }
  }

  const kill = (pid: number) => process.kill(pid, "SIGKILL");

  test("outlives its caller's whole tree, and gets nothing of its environment, nor of its priority where the system allows that", async () => {
    await outlives("none", endTree);
  }, 40_000);

  test.if(onWindows)("outlives a job that ends with its caller, if the job lets it out", async () => {
    await outlives("open", kill);
  }, 40_000);

  test.if(onWindows)("outlives a job that lets nobody out, through WMI", async () => {
    await outlives("closed", kill);
  }, 60_000);

  test.if(onWindows)("outlives a runner that opens its own job for the start", async () => {
    await outlives("runner", kill);
  }, 40_000);
});
