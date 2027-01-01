// The computer stays awake while something runs. Nothing here ever makes it sleep, and every battery is made up.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { whyNotAwake } from "../../src/platform/awake.ts";
import { ofPmset, ofSupplies, ofWindows, type Power } from "../../src/platform/power.ts";
import { Awake } from "../../src/service/awake.ts";
import { powerFile } from "./power-file.ts";
import { canSee, keepsAwake } from "./requests.ts";
import { kirokiu, until, World } from "./world.ts";

const stay = [process.execPath, "-e", "await Bun.sleep(40_000)"];
const isAwake = (pid: number) => until("the request", () => keepsAwake(pid));
/** Sooner than a run or a helper that was forgotten would end by itself. */
const maySleep = (pid: number) => until("the end of the request", async () => !(await keepsAwake(pid)), 10_000);
/** For many looks of the service, which has one every 0.1 s here. */
const staysAsleep = async (pid: number) => {
  for (let i = 0; i < 5; i++) {
    await Bun.sleep(200);
    expect(await keepsAwake(pid)).toBe(false);
  }
};
const isRunning = (world: World, id: number) => until(`run ${id}`, () => world.rows()[id - 1]?.state === "running");

describe.concurrent("the computer", () => {
  test.if(canSee)("stays awake during a run, and no longer", async () => {
    await using world = await World.open({ keepAwake: true });
    const { pid } = await world.readyService();
    expect(await keepsAwake(pid)).toBe(false);
    const run = world.spawn([...kirokiu, "run", "x", "--", process.execPath, "-e", "await Bun.stdin.text()"]);
    await isAwake(pid);
    run.stdin.end();
    expect(await run.exited).toBe(0);
    await maySleep(pid);
  }, 60_000);

  test.if(canSee)("stays awake during a hold, and no longer", async () => {
    await using world = await World.open({ keepAwake: true });
    const { pid } = await world.readyService();
    const hold = world.spawn([...kirokiu, "hold", "x"]);
    await isAwake(pid);
    hold.stdin.end();
    expect(await hold.exited).toBe(0);
    await maySleep(pid);
  }, 60_000);

  test.if(canSee)("may sleep after the runner was killed by force", async () => {
    await using world = await World.open({ keepAwake: true });
    const { pid } = await world.readyService();
    const run = world.spawn([...kirokiu, "run", "x", "--", ...stay]);
    await isAwake(pid);
    process.kill(run.pid, "SIGKILL");
    await maySleep(pid);
    expect(world.rows()).toMatchObject([{ state: "lost" }]);
  }, 60_000);

  test.if(canSee)("may sleep after the service was killed by force", async () => {
    await using world = await World.open({ keepAwake: true });
    const { pid } = await world.readyService();
    world.spawn([...kirokiu, "run", "x", "--", ...stay]);
    await isAwake(pid);
    process.kill(pid, "SIGKILL");
    await maySleep(pid);
  }, 60_000);

  test.if(canSee)("may sleep with a low battery, and stays awake again once it is plugged in", async () => {
    await using world = await World.open({ keepAwake: true });
    const battery = (power: Power) => writeFileSync(powerFile(world.home), JSON.stringify(power));
    battery({ isPluggedIn: false, percent: 20 });
    const { pid } = await world.readyService();
    world.spawn([...kirokiu, "run", "x", "--", ...stay]);
    await isAwake(pid);
    battery({ isPluggedIn: false, percent: 19 });
    await maySleep(pid);
    battery({ isPluggedIn: true, percent: 19 });
    await isAwake(pid);
  }, 60_000);

  test.if(canSee)("may sleep while a run only waits", async () => {
    await using world = await World.open({ keepAwake: true });
    // Somebody else has the only place, so nothing of kirokiu runs.
    const older = world.older(world.bridge(1), "older");
    await older.hears("granted");
    const { pid } = await world.readyService();
    world.spawn([...kirokiu, "run", "x", "--", ...stay]);
    await until("the one that waits", () => world.rows()[0]?.state === "waiting");
    await staysAsleep(pid);
    await older.end();
    await isAwake(pid);
  }, 60_000);

  test.if(canSee)("may sleep during a run with keepAwake off", async () => {
    await using world = await World.open({ keepAwake: false });
    const { pid } = await world.readyService();
    world.spawn([...kirokiu, "run", "x", "--", ...stay]);
    await isRunning(world, 1);
    await staysAsleep(pid);
  }, 60_000);

  test.if(canSee)("lets somebody try whether it works, and nothing stays of that", () => {
    expect(whyNotAwake("kirokiu test: a try")).toBeNull();
  });
});

/** An `Awake` whose system and battery the test decides about. */
function makeAwake() {
  const world = {
    held: 0,
    asked: 0,
    refuses: null as string | null,
    battery: null as Power | null,
    logged: [] as string[],
    lose: (_: string) => {},
    power: async () => world.battery,
    log: (message: string) => void world.logged.push(message),
    stayAwake() {
      world.asked++;
      if (world.refuses) throw new Error(world.refuses);
      world.held++;
      const { promise, resolve } = Promise.withResolvers<string>();
      world.lose = (why) => {
        world.held--;
        resolve(why);
      };
      return { lost: promise, release: () => void world.held-- };
    },
  };
  const awake = new Awake(world);
  const look = async (runs: boolean, times = 1) => {
    for (let i = 0; i < times; i++) await awake.look(runs);
    return world.held;
  };
  return { world, look };
}

test("only one request is made, however long something runs, and another one for the next run", async () => {
  const { world, look } = makeAwake();
  expect(await look(false, 20)).toBe(0);
  expect(await look(true, 100)).toBe(1);
  expect(await look(false)).toBe(0);
  expect(await look(true)).toBe(1);
  expect(world.asked).toBe(2);
});

test("with a low battery it isn't even asked for at the start, and only below 20% without a plug", async () => {
  for (const [isPluggedIn, percent, held] of [[false, 19, 0], [false, 20, 1], [true, 5, 1]] as const) {
    const { world, look } = makeAwake();
    world.battery = { isPluggedIn, percent };
    expect({ isPluggedIn, percent, held: await look(true) }).toEqual({ isPluggedIn, percent, held });
    expect(world.asked).toBe(held);
  }
});

test("a battery that can't be read isn't a low one", async () => {
  const { world, look } = makeAwake();
  world.power = () => Promise.reject(new Error("no answer"));
  expect(await look(true)).toBe(1);
});

test("a system that refuses, at once or later, is named once in the log and asked again after 30 s", async () => {
  const { world, look } = makeAwake();
  world.refuses = "not here";
  expect(await look(true, 46)).toBe(0);
  expect(world.asked).toBe(4);
  expect(world.logged).toEqual(["The computer may go to sleep during a run: not here"]);
  world.refuses = null;
  expect(await look(true, 15)).toBe(1);
  world.lose("it is gone");
  expect(await look(true, 15)).toBe(1);
  expect(world.logged).toHaveLength(2);
});

test.if(process.platform === "linux")("without systemd-inhibit it says why, and nothing fails", async () => {
  const source = (name: string) => JSON.stringify(join(import.meta.dir, "../../src", name));
  // In a process of its own, as Bun looks for programs in the PATH that it was started with.
  const script = `
    const { whyNotAwake } = await import(${source("platform/awake.ts")});
    const { Awake } = await import(${source("service/awake.ts")});
    console.log(whyNotAwake("x"));
    await new Awake({ power: async () => null, log: console.log }).look(true);`;
  const child = Bun.spawn([process.execPath, "-e", script], { env: { PATH: "/nowhere" }, stdout: "pipe" });
  const lines = (await new Response(child.stdout).text()).trim().split("\n");
  expect(await child.exited).toBe(0);
  expect(lines).toEqual([expect.stringContaining("systemd-inhibit"), `The computer may go to sleep during a run: ${lines[0]}`]);
});

describe("the battery", () => {
  test("of Windows", () => {
    const of = (...bytes: number[]) => ofWindows(Uint8Array.from([...bytes, ...Array(9).fill(0)]));
    expect(of(0, 2, 19)).toEqual({ isPluggedIn: false, percent: 19 });
    expect(of(1, 8, 19)).toEqual({ isPluggedIn: true, percent: 19 });
    expect([of(1, 128, 255), of(1, 128, 0), of(255, 255, 255)]).toEqual([null, null, null]);
  });

  test("of macOS", () => {
    const at = (from: string, rest = "") => ofPmset(`Now drawing from '${from}'\n${rest}`);
    const battery = (words: string) => ` -InternalBattery-0 (id=1234567)\t${words} present: true\n`;
    expect(at("Battery Power", battery("19%; discharging; 1:02 remaining"))).toEqual({ isPluggedIn: false, percent: 19 });
    expect(at("AC Power", battery("7%; charging; (no estimate)"))).toEqual({ isPluggedIn: true, percent: 7 });
    expect([at("AC Power"), ofPmset("")]).toEqual([null, null]);
  });

  const folder = mkdtempSync(join(tmpdir(), "kirokiu-power-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const supplies = (all: Record<string, Record<string, string>>) => {
    const root = mkdtempSync(join(folder, "supplies-"));
    for (const [name, files] of Object.entries(all)) {
      mkdirSync(join(root, name));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, name, file), `${text}\n`);
    }
    return ofSupplies(root);
  };
  const low = { type: "Battery", status: "Discharging", capacity: "19" };

  test("of Linux", () => {
    expect(supplies({ BAT0: low, AC: { type: "Mains", online: "0" } })).toEqual({ isPluggedIn: false, percent: 19 });
    expect(supplies({ BAT0: low, AC: { type: "Mains", online: "1" } })).toEqual({ isPluggedIn: true, percent: 19 });
    expect(supplies({ BAT0: { ...low, status: "Charging" } })).toEqual({ isPluggedIn: true, percent: 19 });
    expect([supplies({ AC: { type: "Mains", online: "1" } }), ofSupplies(join(folder, "missing"))]).toEqual([null, null]);
  });

  test("of Linux: the fuller one of two counts, and never that of a mouse", () => {
    expect(supplies({ BAT0: { ...low, capacity: "0" }, BAT1: { ...low, capacity: "80" } })?.percent).toBe(80);
    expect(supplies({ mouse: { ...low, scope: "Device" } })).toBeNull();
  });
});
