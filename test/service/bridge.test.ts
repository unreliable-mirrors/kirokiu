// The bridge to the older queue, with a clock and processes that the test moves. `bridge-real.test.ts` has the races.

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteOnly, olderFolder, otherOlderFolder, placesFor, usualBridge } from "../../src/service/bridge.ts";
import { olderInWords, olderTroubles, reasonInWords } from "../../src/words.ts";
import { brokenRules, mayStart } from "../simulation/bridge-referee.ts";
import { Random } from "../simulation/random.ts";
import { BridgeDesk, type Run } from "./bridge-desk.ts";

const states = (...runs: Run[]) => runs.map(({ state }) => state);

test("the bridge is off by default, and on it has the older queue's folder and places", () => {
  expect(usualBridge({ bridge: false })).toBeNull();
  const on = usualBridge({ bridge: true })!;
  expect(on.folder).toBe(join(tmpdir(), "heavy-test-slots"));
  expect(on.places).toBeGreaterThan(0);
});

test.each([[8, 15.7, 2], [8, 64, 2], [64, 17.9, 2], [7, 64, 1], [2, 4, 1], [16, 24, 4]])(
  "%d processors and %d GiB are %d places",
  (processors, memoryGiB, places) => expect(placesFor(processors, memoryGiB)).toBe(places),
);

test("without the bridge no file is read or made, and the queue doesn't speak of it", () => {
  using desk = new BridgeDesk(1, false);
  rmSync(desk.folder, { recursive: true });
  expect(states(desk.ours("a"), desk.ours("b"))).toEqual(["running", "running"]);
  expect(existsSync(desk.folder)).toBe(false);
  expect(desk.turns.view().older).toBeUndefined();
});

test("never more run at once than there are places, whoever they are, and one that waits says so", () => {
  using desk = new BridgeDesk(2);
  const [a, b, c] = [desk.ours("a"), desk.theirs("b"), desk.ours("c")];
  const d = desk.theirs("d");
  expect(states(a, b, c, d)).toEqual(["running", "running", "waiting", "waiting"]);
  expect(desk.why(c)).toEqual(["places"]);
  b.end();
  desk.tick();
  expect(states(c, d)).toEqual(["running", "waiting"]);
  a.end();
  c.end();
  desk.looks(d);
  expect(states(d)).toEqual(["running"]);
});

test("a file has the runner's process id and a label, and is gone when the run has ended", () => {
  using desk = new BridgeDesk(2);
  const a = desk.ours("a");
  expect(desk.older.read("slot-2")!.text).toBe(`${a.pid}\nkirokiu run 1: a, a game\n`);
  a.end();
  expect(desk.files()).toEqual([null, null, null]);
});

test("the queue shows who has a place by the older way, by its label, and not our own", () => {
  using desk = new BridgeDesk(3);
  desk.ours("a");
  const b = desk.theirs("slow tests");
  desk.theirs("speed", "alone");
  desk.tick();
  const { older, now } = desk.turns.view();
  expect(older).toMatchObject({ folder: desk.folder, places: 3, trouble: null });
  expect(older!.holders.map(({ place, label, pid }) => [place, label, pid])).toEqual([
    [1, "slow tests", b.pid],
    [null, "speed", b.pid + 1],
  ]);
  expect(olderInWords(older!.holders[0]!, now)).toBe("slow tests, at place 1 of the older queue for less than a minute");
});

test("those of the older queue count as ordinary ones, and their memory isn't counted twice", () => {
  using desk = new BridgeDesk(2);
  desk.theirs("b");
  // 2 GiB are spared, and 5 are left.
  desk.freeMemoryGiB = 7;
  desk.cost = { processors: 1, memoryGiB: 5, ms: 60_000 };
  expect(desk.ours("a").state).toBe("running");
});

test("a file left by a dead process is freed, and its place is taken a moment later", () => {
  using desk = new BridgeDesk(1);
  const dead = desk.theirs("dead");
  desk.kill(dead);
  const a = desk.ours("a");
  // Another one that saw the dead file may be about to delete it. So nothing of ours is there yet.
  expect([a.state, ...desk.files()]).toEqual(["waiting", null, null]);
  desk.pass(500);
  expect(desk.runs.at(-1)!.state).toBe("waiting");
  desk.pass();
  expect([a.state, ...desk.files()]).toEqual(["running", null, "a"]);
});

test("the file of a living process is never deleted, however old it is", () => {
  using desk = new BridgeDesk(1);
  const b = desk.theirs("b");
  desk.write("slot-1", `${b.pid}\nb\n`, 24 * 60 * 60 * 1000);
  const a = desk.ours("a");
  desk.pass();
  expect([a.state, ...desk.files()]).toEqual(["waiting", null, "b"]);
});

test("a process id counts also if more stands behind it on its line, as some older scripts write it", () => {
  using desk = new BridgeDesk(1);
  desk.write("slot-1", "77 some tests\n", 60_000);
  const run = desk.ours("a");
  desk.pass(20_000);
  expect(desk.older.read("slot-1")?.text).toBe("77 some tests\n");
  expect(run.state).toBe("waiting");
  expect(desk.turns.view().older!.holders).toMatchObject([{ pid: 77, label: "some tests" }]);
});

test("a file that somebody replaced just before it is deleted stays as it is", () => {
  using desk = new BridgeDesk(1);
  const path = join(desk.folder, "slot-1.lock");
  desk.write("slot-1", "4242\nfaster\n");
  const { mtimeMs } = statSync(path);
  expect(deleteOnly(path, "4141\ndead\n")).toBe(false);
  expect([readFileSync(path, "utf8"), statSync(path).mtimeMs]).toEqual(["4242\nfaster\n", mtimeMs]);
  expect(deleteOnly(path, "4242\nfaster\n")).toBe(true);
  expect(deleteOnly(path, "4242\nfaster\n")).toBe(true);
  expect(readdirSync(desk.folder)).toEqual([]);
});

test("a file without a process id counts as taken for 10 s after its last change, and then as free", () => {
  using desk = new BridgeDesk(1);
  desk.write("slot-1", "");
  const a = desk.ours("a");
  desk.pass(9_000);
  expect([a.state, existsSync(desk.older.path("slot-1"))]).toEqual(["waiting", true]);
  desk.pass(1_500);
  desk.pass();
  expect(a.state).toBe("running");
});

test("--alone here waits for both sides, lets no new one in, and is really alone", () => {
  using desk = new BridgeDesk(2);
  const [b, c] = [desk.theirs("b"), desk.ours("c")];
  const a = desk.ours("a", "alone");
  expect([a.state, ...desk.files()]).toEqual(["waiting", "a", "b", "c"]);
  expect(desk.why(a)).toEqual(["wants-alone"]);
  const [d, e] = [desk.theirs("d"), desk.ours("e")];
  b.end();
  desk.pass();
  // It keeps the first place, and waits for the second.
  expect([...desk.files(), ...states(a, d, e)]).toEqual(["a", "a", "c", "waiting", "waiting", "waiting"]);
  c.end();
  expect([...desk.files(), ...states(a, d, e)]).toEqual([null, "a", "a", "running", "waiting", "waiting"]);
  desk.pass();
  expect(states(a, d, e)).toEqual(["running", "waiting", "waiting"]);
  a.end();
  desk.pass();
  expect(states(d, e).filter((state) => state === "running").length).toBeGreaterThan(0);
});

test("--alone in the older queue is really alone, and none of ours gets before it", () => {
  using desk = new BridgeDesk(2);
  const a = desk.ours("a");
  const b = desk.theirs("b", "alone");
  const c = desk.ours("c");
  expect([c.state, ...desk.why(c)]).toEqual(["waiting", "older-wants-alone"]);
  a.end();
  desk.pass();
  expect(states(b, c)).toEqual(["running", "waiting"]);
  desk.pass();
  expect(desk.why(c)).toEqual(["places"]);
  b.end();
  desk.pass();
  expect(c.state).toBe("running");
});

test("two --alone, one on each side, run one after the other", () => {
  for (const isOursFirst of [true, false]) {
    using desk = new BridgeDesk(2);
    const busy = desk.ours("busy");
    const ask = [() => desk.ours("a", "alone"), () => desk.theirs("b", "alone")];
    const [first, second] = (isOursFirst ? ask : ask.reverse()).map((ask) => ask()) as [Run, Run];
    busy.end();
    desk.pass();
    expect(states(first, second)).toEqual(["running", "waiting"]);
    first.end();
    desk.pass();
    desk.pass();
    expect(second.state).toBe("running");
  }
});

test("two --alone of ours run one after the other, and the second has wants-all.lock at once", () => {
  using desk = new BridgeDesk(2);
  const [a, b] = [desk.ours("a", "alone"), desk.ours("b", "alone")];
  expect([...states(a, b), ...desk.files()]).toEqual(["running", "waiting", "b", "a", "a"]);
  a.end();
  expect([b.state, ...desk.files()]).toEqual(["running", null, "b", "b"]);
});

test("one that gives up, or is killed, while it gathers the places leaves nothing behind", () => {
  for (const how of ["end", "kill"] as const) {
    using desk = new BridgeDesk(2);
    const [b, c] = [desk.theirs("b"), desk.ours("c")];
    const a = desk.ours("a", "alone");
    b.end();
    desk.pass();
    expect(desk.files()).toEqual(["a", "a", "c"]);
    if (how === "end") a.end();
    else desk.kill(a);
    desk.tick();
    expect(desk.files()).toEqual([null, null, "c"]);
    desk.pass();
    expect(desk.theirs("d").state).toBe("running");
    c.end();
  }
});

test("a new service goes on where the last one was: those that run keep their files, and --alone goes on gathering", () => {
  using desk = new BridgeDesk(2);
  const [b, c] = [desk.theirs("b"), desk.ours("c")];
  const a = desk.ours("a", "alone");
  b.end();
  desk.pass();
  desk.restart();
  expect([...states(a, c), ...desk.files()]).toEqual(["waiting", "running", "a", "a", "c"]);
  c.end();
  expect([a.state, ...desk.files()]).toEqual(["running", null, "a", "a"]);
});

test("files of runs that ended while no service was there go away", () => {
  using desk = new BridgeDesk(2);
  const a = desk.ours("a");
  desk.turns.stop();
  desk.kill(a);
  expect(desk.files()).toEqual([null, null, "a"]);
  desk.restart();
  expect(desk.files()).toEqual([null, null, null]);
});

test("a file with the id of a runner that is gone, which another program has by now, isn't ours to delete", () => {
  using desk = new BridgeDesk(1);
  const b = desk.theirs("b");
  const a = desk.ours("a");
  desk.reuse(a);
  b.end();
  desk.write("slot-1", `${a.pid}\nanother program\n`);
  // Before the service has seen that the runner is gone.
  desk.turns.schedule();
  expect(desk.older.slots()).toEqual([a.pid]);
  expect(desk.turns.view().older!.holders).toMatchObject([{ place: 1, label: "another program" }]);
});

test("a running one without a file doesn't take the first place while somebody in the older queue wants all", () => {
  using desk = new BridgeDesk(2, false);
  const a = desk.ours("a", "long");
  const alone = desk.theirs("alone", "alone");
  desk.older.end(alone.pid);
  desk.write("wants-all", `${alone.pid}\nalone\n`);
  desk.restart(true);
  expect([a.state, ...desk.files()]).toEqual(["running", "alone", null, null]);
});

test("behind a long run a waiting wants-all.lock leaves the second place usable, on both sides", () => {
  for (const isOursLong of [true, false]) {
    using desk = new BridgeDesk(2);
    const long = isOursLong ? desk.ours("long", "long") : desk.theirs("long", "long");
    const alone = desk.theirs("alone", "alone");
    expect(states(long, alone)).toEqual(["running", "waiting"]);
    const a = desk.ours("a");
    expect([a.state, ...desk.files()]).toEqual(["running", "alone", "long", "a"]);
    a.end();
    expect(desk.theirs("b").state).toBe("running");
  }
});

test("behind a long run our own --alone lets those pass that end before it", () => {
  using desk = new BridgeDesk(2);
  desk.cost = { ...desk.cost, ms: 60 * 60_000 };
  const long = desk.ours("long", "long");
  const alone = desk.ours("alone", "alone");
  desk.cost = { ...desk.cost, ms: 60_000 };
  const a = desk.ours("a");
  expect([a.state, ...desk.files()]).toEqual(["running", "alone", "long", "a"]);
  long.end();
  desk.pass();
  const b = desk.ours("b");
  expect([...states(alone, b), ...desk.why(b)]).toEqual(["waiting", "waiting", "alone-gathers"]);
});

test("once the first place is free, or belongs to the one that wants all, nobody else takes any", () => {
  using desk = new BridgeDesk(3);
  const [b, c] = [desk.theirs("b"), desk.ours("c")];
  const alone = desk.theirs("alone", "alone");
  b.end();
  desk.tick();
  const a = desk.ours("a");
  expect([a.state, ...desk.files()]).toEqual(["waiting", "alone", null, null, "c"]);
  desk.pass();
  expect([a.state, ...desk.files()]).toEqual(["waiting", "alone", "alone", "alone", "c"]);
  c.end();
  desk.pass();
  expect(states(alone, a)).toEqual(["running", "waiting"]);
});

test("--long takes only the first place, and ordinary ones leave it free as long as they can", () => {
  using desk = new BridgeDesk(3);
  const [a, long, other] = [desk.ours("a"), desk.ours("long", "long"), desk.ours("other", "long")];
  expect([...states(a, long, other), ...desk.files()]).toEqual(["running", "running", "waiting", null, "long", null, "a"]);
  expect(desk.why(other)).toContain("first-place");
  long.end();
  expect(other.state).toBe("running");
});

test("a long one that waits for the first place isn't passed without limit, and doesn't hold up those that end before", () => {
  using desk = new BridgeDesk(2);
  desk.cost = { ...desk.cost, ms: 60_000 };
  // Of the older queue nobody knows how long it takes: it counts as 10 minutes.
  const first = desk.theirs("first");
  const long = desk.ours("long", "long");
  const quick = desk.ours("quick");
  expect(states(long, quick)).toEqual(["waiting", "running"]);
  quick.end();
  desk.cost = { ...desk.cost, ms: 30 * 60_000 };
  const slow = desk.ours("slow");
  expect([slow.state, ...desk.why(slow)]).toEqual(["waiting", "reserved"]);
  first.end();
  desk.pass();
  expect(long.state).toBe("running");
});

test("one that another was faster than waits on, with a reason, and isn't told that it had a turn", () => {
  using desk = new BridgeDesk(1);
  // Just between the look at the files and the start, which asks for the free memory.
  let isTaken = false;
  Object.defineProperty(desk, "freeMemoryGiB", {
    get() {
      if (!isTaken) desk.write("slot-1", "4242\nfaster\n");
      isTaken = true;
      return 64;
    },
  });
  const a = desk.ours("a");
  expect([a.state, ...desk.why(a)]).toEqual(["waiting", "places"]);
  expect(desk.older.read("slot-1")!.label).toBe("faster");
  expect(desk.store.find("a")).toMatchObject({ state: "waiting", startedAt: null });
});

test("a turn that can't be written down keeps no file", () => {
  using desk = new BridgeDesk(2);
  const { together } = desk.store;
  desk.store.together = () => {
    throw new Error("disk full");
  };
  expect(() => desk.ours("a")).toThrow("disk full");
  desk.store.together = together;
  desk.tick();
  expect([desk.runs[0]!.state, ...desk.files()]).toEqual(["running", null, null, "a"]);
});

test("one that was moved to the front gets before --alone, which gives its places back", () => {
  using desk = new BridgeDesk(2);
  const [b, c] = [desk.theirs("b"), desk.ours("c")];
  const alone = desk.ours("alone", "alone");
  b.end();
  desk.pass();
  const a = desk.ours("a");
  expect([a.state, ...desk.files()]).toEqual(["waiting", "alone", "alone", "c"]);
  desk.store.update(desk.store.find("a")!.id, { movedToFrontAt: desk.time });
  desk.restart();
  expect(states(a, alone, c)).toEqual(["running", "waiting", "running"]);
});

test("with too little memory --alone keeps its places while others run, and else holds nobody up", () => {
  using desk = new BridgeDesk(2);
  const b = desk.ours("b");
  const alone = desk.ours("alone", "alone");
  desk.freeMemoryGiB = 0.5;
  desk.tick();
  expect(desk.files()).toEqual(["alone", "alone", "b"]);
  b.end();
  expect([alone.state, ...desk.files()]).toEqual(["waiting", null, null, null]);
  expect(desk.theirs("c").state).toBe("running");
});

test("turned on while runs go on, they get files, and nothing starts until fewer run than there are places", () => {
  using desk = new BridgeDesk(2, false);
  const runs = ["a", "b", "c"].map((name) => desk.ours(name));
  expect(states(...runs)).toEqual(["running", "running", "running"]);
  desk.restart(true);
  expect(desk.files()).toEqual([null, "b", "a"]);
  const d = desk.ours("d");
  expect(desk.theirs("e").state).toBe("waiting");
  runs[0]!.end();
  // The third of them has the place now.
  expect([d.state, ...desk.files()]).toEqual(["waiting", null, "b", "c"]);
  runs[1]!.end();
  expect([d.state, ...desk.files()]).toEqual(["running", null, "d", "c"]);
});

test("turned off while runs go on, their files stay until their runners end, and then count as free", () => {
  using desk = new BridgeDesk(1);
  const a = desk.ours("a");
  desk.restart(false);
  const b = desk.theirs("b");
  expect([b.state, ...desk.files()]).toEqual(["waiting", null, "a"]);
  a.end();
  desk.pass();
  expect(b.state).toBe("running");
});

test("a file that somebody deleted is made again", () => {
  using desk = new BridgeDesk(2);
  desk.ours("a");
  rmSync(desk.folder, { recursive: true });
  desk.tick();
  expect(desk.files()).toEqual([null, null, "a"]);
});

test("files that can't be used stop the queue for 30 s with a reason, and then it goes on without them and says so", () => {
  using desk = new BridgeDesk(2);
  rmSync(desk.folder, { recursive: true });
  // No folder can be made there, and nothing read or written in it.
  writeFileSync(desk.folder, "");
  const a = desk.ours("a");
  expect([a.state, ...desk.why(a)]).toEqual(["waiting", "older-files"]);
  for (let i = 0; i < 14; i++) desk.pass();
  expect(a.state).toBe("waiting");
  expect(desk.turns.view().older!.trouble!.goesWithout).toBe(false);
  for (let i = 0; i < 3; i++) desk.pass();
  const [b, c] = [desk.ours("b"), desk.ours("c")];
  // Still never more than there are places.
  expect(states(a, b, c)).toEqual(["running", "running", "waiting"]);
  const { older } = desk.turns.view();
  expect(older!.trouble!.goesWithout).toBe(true);
  expect(olderTroubles(older!, null)[0]).toContain("Runs go on without them");
  expect(desk.logged.filter((line) => line.includes("older queue"))).toHaveLength(2);

  rmSync(desk.folder);
  desk.tick();
  expect(desk.files()).toEqual([null, "b", "a"]);
  expect(desk.turns.view().older!.trouble).toBeNull();
});

test("one file that can't be read takes one place, for 30 s", () => {
  using desk = new BridgeDesk(1);
  mkdirSync(desk.older.path("slot-1"));
  const a = desk.ours("a");
  for (let i = 0; i < 14; i++) desk.pass();
  expect([a.state, ...desk.why(a)]).toEqual(["waiting", "older-files"]);
  for (let i = 0; i < 3; i++) desk.pass();
  expect(a.state).toBe("running");
});

test("each reason has its words, and a queue in another folder is named", () => {
  const reasons = [
    { type: "places", count: 1 },
    { type: "places", count: 2 },
    { type: "first-place" },
    { type: "older-wants-alone" },
    { type: "alone-gathers", run: 7 },
    { type: "older-files", why: "no rights" },
  ] as const;
  expect(reasons.map(reasonInWords)).toEqual([
    "the only place that the older queue allows on this computer is taken",
    "all 2 places that the older queue allows on this computer are taken",
    "long runs may only take the first place of the older queue, and it is taken",
    "somebody in the older queue wants the computer for itself",
    "run 7 is to have the computer for itself next",
    "the lock files of the older queue can't be used (no rights)",
  ]);
  expect(otherOlderFolder(olderFolder())).toBeNull();
  expect(otherOlderFolder(join(import.meta.dir, "heavy-test-slots"))).toBe(olderFolder());
  const older = { folder: "/a", places: 2, holders: [], trouble: null };
  expect(olderTroubles(older, null)).toEqual([]);
  expect(olderTroubles(older, "/b")[0]).toContain("in /a, but from here it is in /b");
});

test("50 random runs from both sides break no rule, with kills and restarts, and all get their turn", () => {
  // The files take time on a busy computer, so most of them are for CI.
  for (let seed = 1; seed <= (process.env.CI ? 10 : 3); seed++) {
    try {
      playRandom(seed);
    } catch (error) {
      throw new Error(`Seed ${seed}: ${(error as Error).message}`);
    }
  }
}, 60_000);

function playRandom(seed: number): void {
  const numbers = new Random(seed);
  const random = () => numbers.next();
  using desk = new BridgeDesk(1 + Math.floor(random() * 4));
  const { older, runs } = desk;
  const endsAt = new Map<Run, number>();
  const living = (pid: number | null | undefined) => (pid && runs.some((run) => run.pid === pid && run.state !== "over") ? pid : null);

  /** One thing happens, and the referee looks at who has started by it. */
  const happens = (what: string, act: () => void) => {
    const before = new Set(runs.filter(({ state }) => state === "running"));
    const wantsAll = living(older.read("wants-all")?.pid);
    const first = living(older.slots()[0]);
    act();
    const running = runs.filter(({ state }) => state === "running");
    const broken = brokenRules(running, older.slots());
    for (const run of running) {
      if (before.has(run)) continue;
      endsAt.set(run, desk.time + 1_000 + random() * 20_000);
      const place = run.kind === "alone" ? 2 : older.slots().indexOf(run.pid) + 1;
      const other = wantsAll === run.pid || living(older.read("wants-all")?.pid) !== wantsAll ? null : wantsAll;
      if (!mayStart(other, first, place)) broken.push(`${run.name} took place ${place} before one that wants all`);
    }
    if (broken.length > 0) throw new Error(`after ${what}: ${broken.join("; ")}`);
  };

  const giveUpAt = desk.time + 60 * 60_000;
  while (runs.length < 50 || runs.some(({ state }) => state !== "over")) {
    if (desk.time > giveUpAt) throw new Error(`${runs.filter(({ state }) => state !== "over").map(({ name }) => name)} never end`);
    desk.time += random() * 1_500;
    if (runs.length < 50 && random() < 0.4) {
      const name = `run ${runs.length + 1}`;
      const kind = (["ordinary", "ordinary", "ordinary", "long", "alone"] as const)[Math.floor(random() * 5)]!;
      desk.cost = { processors: 1 + random() * 40, memoryGiB: 1 + random() * 30, ms: 1_000 + random() * 20_000 };
      happens(`${name} came`, () => void (random() < 0.5 ? desk.ours(name, kind) : desk.theirs(name, kind)));
    }
    for (const run of runs) {
      if (run.state === "running" && desk.time > endsAt.get(run)!) {
        happens(`the end of ${run.name}`, () => (random() < 0.15 ? desk.kill(run) : run.end()));
      } else if (run.state === "waiting" && random() < 0.005) {
        happens(`${run.name} gave up`, () => (random() < 0.5 ? desk.kill(run) : run.end()));
      } else if (run.side === "older" && random() < 0.4) {
        happens(`a look of ${run.name}`, () => desk.looks(run));
      }
    }
    if (random() < 0.5) happens("a tick", () => desk.tick());
    if (random() < 0.02) happens("a restart", () => desk.restart());
  }
  expect(desk.files()).toEqual(older.names.map(() => null));
}
