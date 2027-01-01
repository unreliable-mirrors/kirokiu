// The bridge with real processes on both sides, where the races are.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isGone } from "../../src/platform/process.ts";
import type { Kind } from "../../src/scheduler/types.ts";
import { brokenRules } from "../simulation/bridge-referee.ts";
import { Random } from "../simulation/random.ts";
import { kirokiu, outcome, until, World, type Runner } from "./world.ts";

const sleeper = [process.execPath, "-e", "await Bun.sleep(60_000)"];
const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "../runner/child.ts"), ...words];

test("a test home can't turn on the bridge to the real older queue", () => {
  expect(World.open({ bridge: true })).rejects.toThrow("world.bridge()");
});

test("an id is gone only once its process has ended", async () => {
  await using world = await World.open();
  const process_ = world.spawn(sleeper);
  expect([isGone(process.pid), isGone(process_.pid)]).toEqual([false, false]);
  process_.kill("SIGKILL");
  await process_.exited;
  expect(isGone(process_.pid)).toBe(true);
});

describe.concurrent("the bridge", () => {
  test("the file has the runner's id, so it outlives a killed service, and the next one knows it again", async () => {
    await using world = await World.open();
    const queue = world.bridge(1);
    const { pid } = await world.readyService();
    const ours = world.runner(["ours"]);
    await ours.hears("granted");
    expect(queue.slots()).toEqual([ours.process.pid]);
    const theirs = world.older(queue, "theirs");
    await theirs.hears("waiting");

    process.kill(pid, "SIGKILL");
    const next = await world.found(pid);
    await until("the beginning to be over", async () => !(await next.status()).beginning);
    expect(queue.slots()).toEqual([ours.process.pid]);
    expect(theirs.heard).toHaveLength(1);
    expect((await next.queue()).older).toMatchObject({ places: 1, holders: [] });

    await ours.end();
    await theirs.hears("granted");
    await until("their place in the queue", async () => (await next.queue()).older!.holders[0]?.label === "theirs");
    await theirs.end();
  }, 60_000);

  test("two that see the same file of a dead process don't both get its place", async () => {
    await using world = await World.open();
    const queue = world.bridge(1);
    const service = await world.readyService();
    for (let round = 0; round < 5; round++) {
      const dead = world.spawn(sleeper);
      queue.write("slot-1", `${dead.pid}\ndead\n`);
      const both = [world.runner(["ours"]), world.older(queue, "theirs")] as const;
      await Promise.all(both.map((runner) => runner.hears("waiting")));
      dead.kill("SIGKILL");
      const isIn = (runner: Runner) => runner.heard.some(({ granted }) => granted);
      const first = await until("one of them", () => both.find(isIn));
      // Long enough for the other one to look many times.
      await Bun.sleep(300);
      expect(both.filter(isIn)).toEqual([first]);
      expect(queue.slots()).toEqual([first.process.pid]);
      await first.end();
      const second = both.find((runner) => runner !== first)!;
      await second.hears("granted");
      await second.end();
    }
    expect((await service.status()).running).toBe(0);
  }, 60_000);

  test("a run inside another one, and one on CI, take no file and wait for none", async () => {
    await using world = await World.open();
    const queue = world.bridge(1);
    await world.readyService();
    const inner = [...kirokiu, "run", "inner", "--", ...child("show")];
    const nested = world.spawn([...kirokiu, "run", "outer", "--", ...inner]);
    nested.stdin.end();
    expect((await outcome(nested)).exitCode).toBe(0);
    expect(world.rows()).toHaveLength(1);
    await until("the place to be free", () => queue.slots()[0] === null);

    const theirs = world.older(queue, "theirs");
    await theirs.hears("granted");
    const onCI = world.spawn([...kirokiu, "run", "x", "--", ...child("show")], { CI: "true" });
    onCI.stdin.end();
    expect((await outcome(onCI)).exitCode).toBe(0);
    expect(queue.slots()).toEqual([theirs.process.pid]);
    expect(existsSync(queue.path("wants-all"))).toBe(false);
  }, 60_000);

  test("50 random runs from both sides at once break no rule, though some are killed, and the service too", async () => {
    const seed = Number(process.env.KIROKIU_TEST_SEED ?? 8);
    try {
      await playReal(seed);
    } catch (error) {
      throw new Error(`KIROKIU_TEST_SEED=${seed}: ${(error as Error).message}`);
    }
  }, 120_000);
});

interface Played {
  name: string;
  kind: Kind;
  pid: number;
  from: number;
  to: number;
  slots: (number | null)[];
}

/**
 * Ours are processes that ask the service. Of the older side each run has a process too, but this one looks for it: two
 * older ones that both see a dead one's file can already get the same place today, and that isn't what is tested.
 */
async function playReal(seed: number): Promise<void> {
  await using world = await World.open();
  const places = 2;
  const queue = world.bridge(places);
  const { pid: firstService } = await world.readyService();
  const played: Played[] = [];

  const play = async (i: number) => {
    // For each run its own, so that it is the same however fast the others are.
    const random = new Random(seed * 1_000 + i);
    const isOurs = random.next() < 0.5;
    const isKilled = random.next() < 0.1;
    const kind = (["ordinary", "ordinary", "ordinary", "long", "alone"] as const)[Math.floor(random.next() * 5)]!;
    const ms = random.between(20, 250);
    const name = `${isOurs ? "our" : "older"} run ${i}, ${kind}`;
    // What is true from the first time to the second: both are taken inside its turn.
    const note = (pid: number, from: number, slots: (number | null)[], to: number) =>
      void played.push({ name, kind, pid, from, to, slots });

    if (isOurs) {
      const runner = world.runner([name, kind]);
      await runner.hears("granted");
      const from = Date.now();
      const slots = queue.slots();
      await Bun.sleep(ms);
      note(runner.process.pid, from, slots, Date.now());
      if (isKilled) runner.process.kill("SIGKILL");
      else await runner.end();
      return;
    }
    const older = world.spawn(sleeper);
    await until(name, async () => queue.look(older.pid, kind, name) || void (await Bun.sleep(10 + Math.random() * 30)), 90_000);
    const from = Date.now();
    const slots = queue.slots();
    await Bun.sleep(ms);
    note(older.pid, from, slots, Date.now());
    if (!isKilled) queue.end(older.pid);
    older.kill("SIGKILL");
    await older.exited;
  };

  // At most 8 processes at a time, as the computer may be busy.
  let next = 1;
  const player = async () => {
    while (next <= 50) await play(next++);
  };
  const all = Promise.all(Array.from({ length: 8 }, player));
  await Promise.race([all, until("the middle", () => next > 25, 90_000)]);
  process.kill((await world.found()).pid, "SIGKILL");
  await all;

  expect(played).toHaveLength(50);
  expect((await world.found()).pid).not.toBe(firstService);
  const broken = played.flatMap((run) => {
    const beside = played.filter(({ from, to }) => from <= run.from && run.from < to);
    const names = beside.map(({ name }) => name).join("; ");
    return [
      ...brokenRules([run], run.slots),
      ...(beside.length > places ? [`${beside.length} ran at once: ${names}`] : []),
      ...(beside.length > 1 && beside.some(({ kind }) => kind === "alone") ? [`not alone: ${names}`] : []),
    ];
  });
  expect(broken).toEqual([]);
}
