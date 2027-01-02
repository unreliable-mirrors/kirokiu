// What `kirokiu queue` prints for a given answer of the service.

import { expect, test } from "bun:test";
import { queueAsJson, queueInWords } from "../../src/queue-view.ts";
import type { QueueView, RunningView, WaitingView } from "../../src/service/protocol.ts";

const minute = 60_000;
const now = new Date(2027, 0, 1, 14, 20).getTime();
const common = {
  id: 41,
  project: "a-game",
  name: "test",
  command: ["bun", "test"],
  folder: "/home/me/a-game",
  branch: "main",
  requester: "me",
  kind: "ordinary" as const,
  askedAt: now - 15 * minute,
  expected: { processors: 4, memoryGiB: 6, ms: 10 * minute },
  hold: false,
  stoppingSince: null,
};
const runs: RunningView = { ...common, startedAt: now - 6 * minute, expectedEnd: now + 4 * minute, processors: null, memoryGiB: null, measuredAt: null,
  countsFor: null, peakMemoryGiB: null };
const waits: WaitingView = {
  ...common,
  id: 42,
  name: "benchmark",
  requester: null,
  kind: "alone",
  place: 1,
  reasons: [{ type: "wants-alone", running: 1 }],
  expectedStart: now + 4 * minute,
};
const view = (given: Partial<QueueView> = {}): QueueView => ({ now, beginning: false, pausedSince: null, running: [], waiting: [], ...given });

test("one line for each run: since when, how long still, who asked, and for one that waits its place, reason and start", () => {
  expect(queueInWords(view({ running: [runs], waiting: [waits] }))).toBe(
    `run 41 "test" of a-game runs since 14:14, for 6 min: about 4 min left. Asked by me, in /home/me/a-game
run 42 "benchmark" of a-game (--alone) waits at place 1: it wants the computer for itself, and another run goes on. Expected start: about 14:24, in 4 min. In /home/me/a-game
`,
  );
});

test("an empty queue says that it is empty, and a service that has just started says so too", () => {
  expect(queueInWords(view())).toBe("Nothing runs, and nothing waits.\n");
  expect(queueInWords(view({ beginning: true }))).toMatch(/^The service has just started: .*\nNothing runs, and nothing waits\.\n$/);
});

test("a pause is the first thing that it says, with since when", () => {
  expect(queueInWords(view({ pausedSince: now - 6 * minute }))).toBe(
    "A person paused the queue at 14:14. What runs goes on, and nothing new starts until a person lets it go on. kirokiu open shows where.\nNothing runs, and nothing waits.\n",
  );
  expect(queueAsJson(view({ pausedSince: now - 0.4 })).pausedSince).toBe(now);
});

test("the processors that are left are never told as enough, or as fewer than none", () => {
  const why = (needs: number, left: number) =>
    queueAsJson(view({ waiting: [{ ...waits, reasons: [{ type: "processors", needs, left }] }] })).waiting[0]!.reasons[0]!.text;
  expect(why(4, 3.97)).toBe("it needs 4 processors, and 3.9 are left");
  expect(why(3.94, 3.91)).toBe("it needs 4 processors, and 3.9 are left");
  expect(why(2, 0)).toBe("it needs 2 processors, and 0 are left");
  expect(why(1.1 * 3, 0.1 * 3)).toBe("it needs 3.3 processors, and 0.3 are left");
});

const older = {
  folder: "/tmp/older",
  places: 2,
  holders: [
    { place: 1, label: "another game's tests", pid: 1234, since: now - 3 * minute + 0.4 },
    { place: null, label: "a\u001b[2J\nb", pid: 1235, since: now - minute },
  ],
  trouble: null,
};

test("one that has a place by the older way is shown, so the queue isn't empty, and its label can't do anything", () => {
  expect(queueInWords(view({ older }))).toBe(
    `another game's tests, at place 1 of the older queue for 3 min
a [2J b, in the older queue, has wanted the computer for itself for 1 min
`,
  );
  expect(queueInWords(view({ older: { ...older, holders: [] } }))).toBe("Nothing runs, and nothing waits.\n");
  expect(queueAsJson(view({ older })).older!.holders).toEqual([
    { place: 1, label: "another game's tests", pid: 1234, since: now - 3 * minute },
    { place: null, label: "a [2J b", pid: 1235, since: now - minute },
  ]);
  expect(queueAsJson(view()).older).toBeNull();
});

test("what is wrong with the older queue's files is said, in words and as JSON", () => {
  const broken = view({ older: { ...older, holders: [], trouble: { why: "no\nrights", goesWithout: false } } });
  const lines = queueInWords(broken, "/elsewhere").trimEnd().split("\n");
  expect(lines).toHaveLength(3);
  expect(lines[1]).toContain("can't be used: no rights. Nothing starts for now.");
  expect(lines[2]).toContain("from here it is in /elsewhere");
  expect(queueAsJson(broken, "/elsewhere").older!.troubles).toEqual(lines.slice(1));
});

test("a run that takes longer than expected says so, and one that comes back after a restart has no place yet", () => {
  const late = { ...runs, startedAt: now - 20 * minute, expectedEnd: now + 5 * minute };
  expect(queueInWords(view({ running: [late] }))).toContain("for 20 min: longer than the 10 min expected, maybe 5 min more.");
  expect(queueInWords(view({ waiting: [{ ...waits, place: null, reasons: [] }] }))).toContain("coming back after a restart");
});

test("a name can't make up another line or reach the terminal, and a long one is cut", () => {
  const text = queueInWords(view({ running: [{ ...runs, name: 'x\nrun 9 "y"\u001b[2J\u2028z', requester: "w".repeat(500) }] }));
  expect(text.trimEnd().split("\n")).toHaveLength(1);
  expect(text).not.toMatch(/[\u001b\u2028]/);
  expect(text.length).toBeLessThan(300);
});

test("--json keeps the shape that the README promises, with just these names", async () => {
  const readme = await Bun.file(new URL("../../README.md", import.meta.url)).text();
  const shown = JSON.parse(readme.match(/```json\n(\{\n  "now"[\s\S]*?)```/)![1]!);
  const shape = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.slice(0, 1).map(shape);
    if (typeof value !== "object" || value === null) return "value";
    return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, name === "command" ? "value" : shape(each)]));
  };
  const json = queueAsJson(view({ running: [runs], waiting: [waits], older }));
  expect(shape(json)).toEqual(shape(shown));
  expect(json.waiting[0]!.reasons).toEqual(shown.waiting[0].reasons);
  expect(json.running[0]).toMatchObject({ id: 41, startedAt: runs.startedAt, expectedEnd: runs.expectedEnd, processors: null });
});
