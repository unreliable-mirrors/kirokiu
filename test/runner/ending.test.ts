// Stopping `kirokiu run` in any way ends all that its command started. The command, its child and another one in a
// session of its own ignore every signal that can be ignored.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { exitCodes } from "../../src/errors.ts";
import { lives, startOf } from "../../src/platform/process.ts";
import { kirokiu, outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "child.ts"), ...words];
const pressing = (event: "0" | "1") => [process.execPath, join(import.meta.dir, "console.ts"), event];

type Spawned = ReturnType<World["spawn"]>;
const signal = (name: NodeJS.Signals) => (run: Spawned) => {
  process.kill(run.pid, name);
};
const press = (run: Spawned) => {
  run.stdin.write("now\n");
  void run.stdin.end();
};

interface Way {
  name: string;
  how: (run: Spawned) => void;
  exitCode: number;
  before?: string[];
}

const byForce: Way = { name: "a forced kill", how: signal("SIGKILL"), exitCode: 137 };
const asked: Way[] = onWindows
  ? [
      { name: "Ctrl+C", how: press, exitCode: 130, before: pressing("0") },
      { name: "Ctrl+Break", how: press, exitCode: 149, before: pressing("1") },
    ]
  : [
      { name: "Ctrl+C", how: signal("SIGINT"), exitCode: 130 },
      { name: "SIGTERM", how: signal("SIGTERM"), exitCode: 143 },
      { name: "SIGHUP", how: signal("SIGHUP"), exitCode: 129 },
    ];

async function startTree(world: World, { before = [], env = {} }: { before?: string[]; env?: Record<string, string> } = {}) {
  const run = world.spawn([...before, ...kirokiu, "run", "x", "--", ...child("tree")], env);
  const all = await until("the tree", () => {
    const { command, child, apart } = world.children();
    return command && child && apart && [command, child, apart];
  });
  return { run, all };
}

const allGone = (all: Parameters<typeof lives>[0][]) => until("the end of the tree", () => !all.some(lives), 15_000);

describe.concurrent("nothing is left of a run", () => {
  for (const { name, how, exitCode, before } of asked) {
    test(`after ${name}, and it is stopped`, async () => {
      await using world = await World.open();
      await world.readyService();
      const { run, all } = await startTree(world, { before });
      how(run);
      expect(await run.exited).toBe(exitCode);
      // By the time it ends, and not a moment later.
      expect(all.filter(lives)).toEqual([]);
      expect(world.rows()).toMatchObject([{ state: "stopped", exitCode }]);
    }, 60_000);

    test(`after ${name} while it waits: its place is free, and the command never starts`, async () => {
      await using world = await World.open();
      await world.readyService();
      const first = world.spawn([...kirokiu, "run", "first", "--alone", "--", ...child("stay", "first")]);
      await until("the first", () => world.children().first);
      const run = world.spawn([...(before ?? []), ...kirokiu, "run", "x", "--", ...child("stay", "never")]);
      await until("the second", () => world.rows().length === 2);
      // Its handlers are there before it asks.
      how(run);
      expect(await run.exited).toBe(exitCode);
      expect(world.rows().map(({ state }) => state)).toEqual(["running", "stopped"]);
      first.kill("SIGKILL");
      expect(Object.keys(world.children())).toEqual(["first"]);
    }, 60_000);
  }

  test("after a forced kill, and its turn is free", async () => {
    await using world = await World.open();
    await world.readyService();
    const { run, all } = await startTree(world);
    byForce.how(run);
    await allGone(all);
    await until("the lost run", () => world.rows()[0]!.state === "lost");
  }, 60_000);

  test("after a forced kill without a service, as on CI: all but what left the group on purpose", async () => {
    await using world = await World.open();
    const { run, all } = await startTree(world, { env: { CI: "1" } });
    byForce.how(run);
    await allGone(onWindows ? all : all.slice(0, 2));
  }, 60_000);

  test.if(!onWindows)("after a forced kill, if the command has got rid of its environment", async () => {
    await using world = await World.open();
    const command = ["env", "-i", ...child("stay", "command", world.home)];
    const run = world.spawn([...kirokiu, "run", "x", "--", ...command], { CI: "1" });
    const one = await until("the command", () => world.children().command);
    byForce.how(run);
    await allGone([one]);
  }, 60_000);

  test("a runner that is killed while it waits frees its place", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([...kirokiu, "run", "first", "--alone", "--", ...child("stay", "first")]);
    await until("the first", () => world.children().first);
    const waiting = world.spawn([...kirokiu, "run", "waiting", "--alone", "--", ...child("stay", "never")]);
    await until("the second", () => world.rows().length === 2);
    byForce.how(waiting);
    await until("the lost place", () => world.rows()[1]!.state === "lost");
    first.kill("SIGKILL");
    const { exitCode } = await world.kirokiu("run", "next", "--", ...(onWindows ? ["cmd", "/c", "exit 4"] : ["sh", "-c", "exit 4"]));
    expect(exitCode).toBe(4);
    expect(Object.keys(world.children())).toEqual(["first"]);
  }, 60_000);

  test("after the command ended by itself and left some behind: they are gone before the run is over", async () => {
    await using world = await World.open();
    await world.readyService();
    const { exitCode } = await world.kirokiu("run", "x", "--", ...child("tree", "end"));
    expect(exitCode).toBe(5);
    const { child: one, apart } = world.children();
    expect([one, apart].map((each) => lives(each!))).toEqual([false, false]);
    expect(world.rows()).toMatchObject([{ state: "failed", exitCode: 5 }]);
  }, 60_000);

  test("before the next one gets its turn: the memory has to be free by then", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([...kirokiu, "run", "first", "--alone", "--", ...child("tree", "end")]);
    await until("the first", () => world.children().child);
    const { stdout } = await world.kirokiu("run", "next", "--", ...child("look"));
    expect(JSON.parse(stdout)).toEqual({ child: false, apart: false });
    expect(await first.exited).toBe(5);
  }, 60_000);

  test("after the outer one of two is stopped", async () => {
    await using world = await World.open();
    await world.readyService();
    const { how, exitCode, before } = asked[0]!;
    const { run, all } = await startTree(world, { before: [...(before ?? []), ...kirokiu, "run", "outer", "--"] });
    how(run);
    expect(await run.exited).toBe(exitCode);
    await allGone(all);
  }, 60_000);

  test("a run inside another one ends its own group, and not what the outer one has beside it", async () => {
    await using world = await World.open();
    const beside = world.spawn(child("stay", "beside"), { KIROKIU_RUN: "1" });
    await until("the one beside", () => world.children().beside);
    const inner = world.spawn([...kirokiu, "run", "x", "--", ...child("tree", "end")], { KIROKIU_RUN: "1" });
    // What left the group still has the output open, so it isn't over yet.
    expect(await inner.exited).toBe(5);
    expect(lives(world.children().child!)).toBe(false);
    expect(startOf(beside.pid)).not.toBeNull();
  }, 60_000);

  test.if(!onWindows)("after the runner's whole group is killed, with the watchdog's family in it", async () => {
    await using world = await World.open();
    // Without a service, so only the watchdog can do it.
    const script = `const { pid } = Bun.spawn(${JSON.stringify([...kirokiu, "run", "x", "--", ...child("tree")])}, { detached: true, stdio: ["ignore", "ignore", "ignore"] }); console.log(pid); await Bun.sleep(40_000);`;
    const caller = world.spawn([process.execPath, "-e", script], { CI: "1" });
    const reader = caller.stdout.getReader();
    const group = Number(new TextDecoder().decode((await reader.read()).value));
    const all = await until("the tree", () => {
      const { command, child } = world.children();
      return command && child && [command, child];
    });
    process.kill(-group, "SIGKILL");
    await allGone(all);
  }, 60_000);

  test.if(!onWindows)("after the command ended by itself, and the watchdog is gone too", async () => {
    await using world = await World.open();
    const run = world.spawn([...kirokiu, "run", "x", "--", "sh", "-c", "echo on; read x"], { CI: "1" });
    await run.stdout.getReader().read();
    const watchdog = () => {
      const processes = Bun.spawnSync(["ps", "-A", "-o", "ppid=,pgid=,args="]).stdout.toString().split("\n");
      const line = processes.find((line) => line.includes("read group") && line.includes(` ${run.pid} `));
      return line?.trim().split(/\s+/).slice(0, 2).map(Number);
    };
    // Neither who ends all that hangs from the runner nor who ends its group gets it.
    const [parent, group] = watchdog()!;
    const [ours] = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(run.pid)]).stdout.toString().trim().split(/\s+/).map(Number);
    expect(parent).not.toBe(run.pid);
    expect(group).not.toBe(ours);
    run.stdin.write("now\n");
    void run.stdin.end();
    expect(await run.exited).toBe(0);
    await until("its end", () => !watchdog(), 5_000);
  }, 60_000);

  test.if(!onWindows)("with SIGHUP switched off, as nohup does, it outlives a terminal that closes", async () => {
    await using world = await World.open();
    await world.readyService();
    const line = [...kirokiu, "run", "x", "--", "sh", "-c", "echo on; sleep 1; exit 6"];
    const run = world.spawn(["sh", "-c", 'trap "" HUP; exec "$@"', "sh", ...line]);
    await run.stdout.getReader().read();
    process.kill(run.pid, "SIGHUP");
    expect(await run.exited).toBe(6);
  }, 60_000);
});

// Something happens in the moment between the start of the command and telling the watchdog: see `untimely.ts`.
describe.concurrent.if(!onWindows)("a runner that is killed while it starts its command", () => {
  const untimely = (what: string) => ({ UNTIMELY: what, BUN_OPTIONS: `--preload=${join(import.meta.dir, "untimely.ts")}` });
  const named = (world: World, ...names: string[]) => {
    const children = world.children();
    return names.map((name) => children[name]!);
  };

  test("leaves nothing of it, also without a service, and if a shell has become the command", async () => {
    await using world = await World.open();
    // Without PWD every sh adds something to the environment.
    const command = ["sh", "-c", 'exec "$@"', "sh", ...child("tree"), "command"];
    const run = world.spawn([...kirokiu, "run", "x", "--", ...command], { ...untimely("killed command child"), CI: "1", PWD: undefined });
    expect(await run.exited).toBe(137);
    await allGone(named(world, "command", "child"));
  }, 60_000);

  test("leaves it to the service, if there is no watchdog either", async () => {
    await using world = await World.open();
    await world.readyService();
    const words = [...kirokiu, "run", "x", "--", ...child("tree"), "command"];
    const run = world.spawn(words, untimely("alone killed command child apart"));
    expect(await run.exited).toBe(137);
    await allGone(named(world, "command", "child", "apart"));
    await until("the lost run", () => world.rows()[0]!.state === "lost");
  }, 60_000);

  test("ends nobody else: not the command of another runner, nor something without a parent that isn't its own", async () => {
    await using world = await World.open();
    const env = { ...untimely("killed command beside orphan"), CI: "1" };
    const orphan = (name: string) =>
      `Bun.spawn(${JSON.stringify(child("stay", name))}, { detached: true, stdio: ["ignore", "ignore", "ignore"] }).unref();`;
    await world.spawn([process.execPath, "-e", orphan("earlier")], env).exited;
    await until("the earlier one", () => world.children().earlier);
    const run = world.spawn([...kirokiu, "run", "x", "--", ...child("stay", "command")], env);
    await until("the command", () => world.children().command);
    world.spawn([...kirokiu, "run", "beside", "--", ...child("stay", "beside")], env);
    world.spawn([process.execPath, "-e", orphan("orphan")], { ...env, NOTE: "somebody else's" });
    expect(await run.exited).toBe(137);
    await allGone(named(world, "command"));
    await Bun.sleep(300);
    expect(named(world, "beside", "orphan", "earlier").map(lives)).toEqual([true, true, true]);
  }, 60_000);

  test.each(["refused", "failed"])("never starts it if the start of the watchdog %s", async (what) => {
    await using world = await World.open();
    const run = world.spawn([...kirokiu, "run", "x", "--", "sh", "-c", "echo on"], { ...untimely(what), CI: "1" });
    const { exitCode, stdout, stderr } = await outcome(run);
    expect({ exitCode, stdout }).toEqual({ exitCode: exitCodes.system, stdout: "" });
    expect(stderr).toContain("No watchdog could be started");
    expect(existsSync(join(world.home, "started"))).toBe(false);
  }, 60_000);
});
