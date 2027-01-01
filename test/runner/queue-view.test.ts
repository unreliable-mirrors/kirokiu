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
};
const runs: RunningView = { ...common, startedAt: now - 6 * minute, expectedEnd: now + 4 * minute, processors: null, memoryGiB: null };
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
const view = (given: Partial<QueueView> = {}): QueueView => ({ now, beginning: false, running: [], waiting: [], ...given });

test("one line for each run: since when, how long still, who asked, and for one that waits its place, reason and start", () => {
  expect(queueInWords(view({ running: [runs], waiting: [waits] }))).toBe(
    `run 41 "test" of a-game runs since 14:14, for 6 min: about 4 min left. Asked by me
run 42 "benchmark" of a-game (--alone) waits at place 1: it wants the computer for itself, and another run goes on. Expected start: about 14:24, in 4 min. In /home/me/a-game
`,
  );
});

test("an empty queue says that it is empty, and a service that has just started says so too", () => {
  expect(queueInWords(view())).toBe("Nothing runs, and nothing waits.\n");
  expect(queueInWords(view({ beginning: true }))).toMatch(/^The service has just started: .*\nNothing runs, and nothing waits\.\n$/);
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
  const json = queueAsJson(view({ running: [runs], waiting: [waits] }));
  expect(shape(json)).toEqual(shape(shown));
  expect(json.waiting[0]!.reasons).toEqual(shown.waiting[0].reasons);
  expect(json.running[0]).toMatchObject({ id: 41, startedAt: runs.startedAt, expectedEnd: runs.expectedEnd, processors: null });
});
