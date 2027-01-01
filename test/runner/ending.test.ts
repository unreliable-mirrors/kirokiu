// Stopping `kirokiu run` in any way ends all that its command started. The command, its child and another one in a
// session of its own ignore every signal that can be ignored.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { lives, startOf } from "../../src/platform/process.ts";
import { kirokiu, until, World } from "../service/world.ts";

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
    const run = world.spawn([...kirokiu, "run", "x", "--", "sh", "-c", "echo $$"], { CI: "1" });
    const id = (await new Response(run.stdout).text()).trim();
    expect(id).toMatch(/^\d+$/);
    const watchdogs = () => Bun.spawnSync(["ps", "-A", "-o", "args="]).stdout.toString().split("\n");
    await until("its end", () => !watchdogs().some((line) => line.includes("read x") && line.trim().endsWith(` ${id}`)), 5_000);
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
