import { expect, test } from "bun:test";
import { Flags } from "../../src/service/flags.ts";
import type { RunningView } from "../../src/service/protocol.ts";

const minute = 60_000;

/** Looks every 10 s, as at a run that always measures the same. */
function watch(run: Partial<RunningView>, minutes: number, sizeAt: (now: number) => number = () => 1) {
  let now = 0;
  const flags = new Flags(String, () => sizeAt(now));
  const at = (): RunningView => ({
    id: 1,
    startedAt: 0,
    expected: { processors: 4, memoryGiB: 6, ms: 60 * minute },
    hold: false,
    processors: 0.01,
    memoryGiB: 1,
    peakMemoryGiB: 1,
    measuredAt: now,
    ...run,
  }) as RunningView;
  for (; now <= minutes * minute; now += 10_000) flags.look([at()], now);
  return flags.of(at(), now - 10_000);
}

test("a run without output and processor use is flagged after 10 minutes, and not before", () => {
  expect(watch({}, 9)).toEqual([]);
  expect(watch({}, 10)).toEqual([{ type: "silent", since: 0 }]);
});

test("one that prints, or computes, isn't silent, nor one of which nobody knows what it uses", () => {
  expect(watch({}, 30, (now) => now)).toEqual([]);
  expect(watch({ processors: 0.2 }, 30)).toEqual([]);
  expect(watch({ processors: null }, 30)).toEqual([]);
  expect(watch({ measuredAt: 0 }, 11)).toEqual([]);
});

test("after its last output the time begins anew", () => {
  expect(watch({}, 14, (now) => (now < 5 * minute ? now : 0))).toEqual([]);
  expect(watch({}, 15, (now) => (now < 5 * minute ? now : 0))).toEqual([{ type: "silent", since: 5 * minute }]);
});

test("a hold is flagged as idle, as nobody here knows its output", () => {
  expect(watch({ hold: true }, 10, (now) => now)).toEqual([{ type: "idle", since: 0 }]);
});

test("more than twice the expected time, and more memory than expected, are flagged", () => {
  const busy = { processors: 2, expected: { processors: 4, memoryGiB: 6, ms: 10 * minute } };
  expect(watch({ ...busy, peakMemoryGiB: 6 }, 20)).toEqual([]);
  expect(watch({ ...busy, peakMemoryGiB: 6.5 }, 21)).toEqual([{ type: "late" }, { type: "memory", peakGiB: 6.5, expectedGiB: 6 }]);
});
