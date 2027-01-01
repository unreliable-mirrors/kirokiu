// What the history says without a page: its address, its numbers and its scales.

import { expect, test } from "bun:test";
import { inAll, percent, scaleFor } from "../../src/page/figures.ts";
import { addressOf, readPlace, usualPlace } from "../../src/page/place.ts";

const hour = 60 * 60 * 1000;

test("what is shown is in the address and comes back from it, whatever the names hold, and the usual isn't said", () => {
  expect(addressOf(usualPlace)).toBe("/history");
  const places = [
    usualPlace,
    { ...usualPlace, days: null, project: "a game", order: "waited" as const },
    { ...usualPlace, days: 12, requester: "sam & co", sort: { project: "//elsewhere.example/?a=b#c", name: "<b>1 + 1 = 2%</b>" }, isUp: true },
  ];
  for (const place of places) {
    const address = new URL(addressOf(place), "http://here");
    expect([address.origin, address.pathname]).toEqual(["http://here", "/history"]);
    expect(readPlace(address.search)).toEqual(place);
  }
});

test("what makes no sense in an address counts as not said", () => {
  for (const search of ["?days=x", "?days=-1", "?days=1.5", "?days=99999999", "?order=toString", "?sort=test", "?of=a+game", "?project="]) {
    expect({ search, place: readPlace(search) }).toEqual({ search, place: usualPlace });
  }
});

test("a scale ends at a round number above the most, in the unit that fits, and there is no half of a run", () => {
  const ticks = (kind: Parameters<typeof scaleFor>[0], most: number) => {
    const { top, write } = scaleFor(kind, most);
    return [top, top / 2, 0].map(write);
  };
  expect(ticks("time", 25 * hour)).toEqual(["30 h", "15 h", "0"]);
  expect(ticks("time", hour)).toEqual(["60 min", "30 min", "0"]);
  expect(ticks("time", 45_000)).toEqual(["50 s", "25 s", "0"]);
  expect(ticks("count", 0)).toEqual(["2", "1", "0"]);
  expect(ticks("count", 3)).toEqual(["4", "2", "0"]);
  expect(ticks("count", 1_001)).toEqual(["2,000", "1,000", "0"]);
  expect(ticks("memory", 6.6)).toEqual(["8", "4", "0"]);
  expect(ticks("memory", 0)).toEqual(["1", "0.5", "0"]);
});

test("a small share isn't called none, and a long time is told in hours", () => {
  expect([percent(1, 1_000), percent(0, 10), percent(1, 3), percent(0, 0)]).toEqual(["under 1%", "0%", "33%", "–"]);
  expect([inAll(90 * 60_000), inAll(1_234.4 * hour)]).toEqual(["1 h 30 min", "1,234 h"]);
});
