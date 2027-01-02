// What a run uses, from real processes to the database. The right answer is what the system says to those processes
// about themselves, and never the clock, so a slow computer changes nothing.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pauseAfter, watch } from "../../src/runner/watch.ts";
import type { Use } from "../../src/service/protocol.ts";
import { ProcessorMeter } from "../../src/platform/processors.ts";
import { Turn } from "../../src/service/turn.ts";
import { request } from "../service/request.ts";
import { outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const script = (name: string, ...words: (string | number)[]) => [process.execPath, join(import.meta.dir, name), ...words.map(String)];
const MiB = 1 / 1024;
/** What stays as it is for so long is seen by a look. They are 2 s apart, and may come late. */
const lookedAt = 2_600;

const within15Percent = (value: number, right: number) => {
  expect(value).toBeGreaterThan(0.85 * right);
  expect(value).toBeLessThan(1.15 * right);
};

/** Runs `use.ts` and returns what is in the database, and the time that its processes say they had. */
async function measured(world: World, name: string, ...words: number[]) {
  const { exitCode, stdout, stderr } = await world.kirokiu("run", name, "--", ...script("use.ts", ...words));
  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  const row = world.rows().find((each) => each.name === name)!;
  const seconds = stdout.trim().split(/\s+/).reduce((sum, line) => sum + Number(line), 0);
  return { seconds: row.processorSeconds!, peakGiB: row.peakMemoryGiB!, rightSeconds: seconds };
}

describe.concurrent("measuring a run", () => {
  for (const [who, levels] of [["the command", 0], ["its grandchild", 2]] as const) {
    test(`a known amount of memory and processor is measured within 15% when ${who} uses it`, async () => {
      await using world = await World.open();
      await world.readyService();
      // What Bun itself takes is measured in the same way, and taken off.
      const [full, empty] = await Promise.all([
        measured(world, "full", 250, 1.5, lookedAt, levels),
        measured(world, "empty", 0, 0, lookedAt, levels),
      ]);
      within15Percent(full.peakGiB - empty.peakGiB, 250 * MiB);
      within15Percent(full.seconds, full.rightSeconds);
    }, 60_000);
  }

  test("a run that is shorter than 2 s has numbers too", async () => {
    await using world = await World.open();
    await world.readyService();
    const { seconds, rightSeconds, peakGiB } = await measured(world, "short", 0, 1.2, 0);
    within15Percent(seconds, rightSeconds);
    // On Linux Bun has only some 2 MiB for itself.
    expect(peakGiB).toBeGreaterThan(MiB);
  }, 60_000);

  test.if(onWindows)("the peak is exact on Windows, however short it was", async () => {
    await using world = await World.open();
    await world.readyService();
    // Between the looks after 0.7 and 1.5 s.
    const [full, empty] = await Promise.all([measured(world, "full", 250, 0, 0, 0, 750), measured(world, "empty", 0, 0, 0, 0, 750)]);
    within15Percent(full.peakGiB - empty.peakGiB, 250 * MiB);
  }, 60_000);

  test.if(process.platform === "darwin")("on macOS the peak of one process is exact for as long as it lives", async () => {
    await using world = await World.open();
    await world.readyService();
    const give = "let memory = Buffer.alloc(250 * 2 ** 20, 7); memory = null; Bun.gc(true);";
    const words = [process.execPath, "-e", `await Bun.sleep(750); ${give} await Bun.sleep(3_000)`];
    expect((await world.kirokiu("run", "x", "--", ...words)).exitCode).toBe(0);
    expect(world.rows()[0]!.peakMemoryGiB!).toBeGreaterThan(245 * MiB);
  }, 60_000);

  test.if(!onWindows)("one that has lost its parent counts too, and on Linux also if it has a session of its own", async () => {
    await using world = await World.open();
    await world.readyService();
    const words = script("use.ts", 100, 0.6, lookedAt).map((word) => `"${word}"`).join(" ");
    const ways = process.platform === "linux" ? ["", "setsid"] : [""];
    for (const way of ways) {
      const pid = '"$KIROKIU_HOME/pid"';
      const line = `(${way} ${words} & echo $! > ${pid}); while kill -0 $(cat ${pid}) 2>/dev/null; do sleep 0.1; done`;
      expect((await world.kirokiu("run", "x", "--", "sh", "-c", line)).exitCode).toBe(0);
    }
    for (const { peakMemoryGiB, processorSeconds } of world.rows()) {
      expect(peakMemoryGiB).toBeGreaterThan(95 * MiB);
      expect(processorSeconds).toBeGreaterThan(0.5);
    }
  }, 60_000);

  test("for a hold, its caller is measured from then on with what it starts, without the hold, and goes on after", async () => {
    await using world = await World.open();
    const held = async (mebibytes: number) => {
      const { exitCode, stdout, stderr } = await outcome(world.spawn(script("held.ts", mebibytes)));
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      return JSON.parse(stdout) as { last: Use; seconds: number; childLives: boolean };
    };
    const [full, empty] = await Promise.all([held(200), held(0)]);
    within15Percent(full.last.processorSeconds, full.seconds);
    within15Percent(full.last.peakMemoryGiB! - empty.last.peakMemoryGiB!, 200 * MiB);
    // The caller, its two children, and not the 200 MiB of the one that measures.
    expect(empty.last.peakMemoryGiB!).toBeLessThan(195 * MiB);
    expect([full.childLives, empty.childLives]).toEqual([true, true]);
  }, 60_000);

  test("what was measured while no service was there reaches the next one with the end", async () => {
    await using world = await World.open();
    const service = await world.readyService();
    const away = Promise.withResolvers<void>();
    const turn = new Turn(request(), {
      home: world.home,
      script: join(import.meta.dir, "../service/fast.ts"),
      onConnection: (isConnected) => isConnected || away.resolve(),
    });
    await turn.granted;
    process.kill(service.pid, "SIGKILL");
    await away.promise;
    turn.report({ processors: 1, memoryGiB: 1, peakMemoryGiB: 2, processorSeconds: 3 });
    expect(await turn.end({ result: "passed", exitCode: 0 })).toBe(true);
    expect(world.rows()).toMatchObject([{ state: "passed", peakMemoryGiB: 2, processorSeconds: 3 }]);
  }, 60_000);

  test("a caller that isn't there is not measured, and nothing fails", async () => {
    await using world = await World.open();
    const holder = world.spawn(script("holder.ts", 2 ** 31 - 2));
    holder.stdin.end();
    const { exitCode, stdout } = await outcome(holder);
    const last = JSON.parse(stdout.split("\n")[1]!).last as Use | null;
    expect({ exitCode, seconds: last?.processorSeconds ?? 0 }).toEqual({ exitCode: 0, seconds: 0 });
  }, 60_000);

  test("looking takes less than 1% of one processor", async () => {
    await using world = await World.open();
    const { stdout } = await outcome(world.spawn(script("cost.ts", 100)));
    const { ms, memoryGiB } = JSON.parse(stdout.trim().split("\n")[0]!) as { ms: number; memoryGiB: number };
    expect(memoryGiB).toBeGreaterThanOrEqual(100 * MiB);
    expect(ms / 2_000).toBeLessThan(0.01);
  }, 60_000);
});

test("after a look that took long the next one comes later, so that looking stays under 1%", () => {
  let pause = 100;
  const pauses = Array.from({ length: 7 }, () => (pause = pauseAfter(pause, 0.5)));
  expect(pauses).toEqual([200, 400, 800, 1600, 2000, 2000, 2000]);
  expect(pauseAfter(100, 30)).toBe(200);
  // As with about 20 GB in use on Linux.
  const slow = pauseAfter(2_000, 70);
  expect(70 / slow).toBeLessThan(0.01);
  expect(pauseAfter(slow, 0.5)).toBe(2_000);
});

test("a run of 0.3 s is looked at before it is over", async () => {
  let looks = 0;
  const stop = watch(() => ({ processorSeconds: 0, memoryGiB: 1, peakMemoryGiB: ++looks }), () => {});
  // A timer too, so the order is the same however late they come.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(looks).toBeGreaterThan(0);
  stop();
});

test("a look that fails is left out, and the next one counts", async () => {
  const reports: Use[] = [];
  let looks = 0;
  const look = () => {
    if (++looks === 1) throw new Error("The system doesn't say");
    return { processorSeconds: looks, memoryGiB: 1, peakMemoryGiB: 2 };
  };
  const stop = watch(look, (use) => reports.push(use));
  await until("a report", () => reports[0]);
  expect(reports[0]).toMatchObject({ processorSeconds: 2, memoryGiB: 1, peakMemoryGiB: 2 });
  stop();
  expect(looks).toBe(reports.length + 1);
  const before = looks;
  await Bun.sleep(600);
  expect(looks).toBe(before);
});

test("the processors in use by the whole computer are at least those that one program uses", async () => {
  const meter = new ProcessorMeter();
  const beganAt = performance.now();
  const program = Bun.spawn(script("use.ts", 0, 0.3, 0), { stdout: "pipe" });
  const seconds = Number(await new Response(program.stdout).text());
  const inUse = meter.read();
  expect(inUse).toBeGreaterThan((0.85 * seconds) / ((performance.now() - beganAt) / 1000));
  expect(inUse).toBeLessThanOrEqual(navigator.hardwareConcurrency + 0.01);
}, 20_000);
