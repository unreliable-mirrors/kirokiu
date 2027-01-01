import { expect, test } from "bun:test";
import { compare } from "./simulation/compare.ts";

test("Simulated days wait less in all than by the older rule of fixed places", () => {
  const days = Array.from({ length: 10 }, (_, i) => compare(i + 1, 5));
  for (const { seed, plans, ours, older } of days) {
    expect([seed, ours.runs.length, older.runs.length]).toEqual([seed, plans.length, plans.length]);
  }
  const waited = (of: "ours" | "older") => days.reduce((sum, day) => sum + day[of].waitedMs, 0);
  expect(waited("ours")).toBeLessThan(waited("older"));
  // Not because of one good day, though some days are worse: bun test/simulation/compare.ts shows each.
  const better = days.filter(({ ours, older }) => ours.waitedMs < older.waitedMs);
  expect(better.length).toBeGreaterThan(days.length / 2);
  // Only calculates, but for seconds when the computer is busy.
}, 30_000);
