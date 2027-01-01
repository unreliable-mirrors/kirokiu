// Numbers and dates of the history in words, and round numbers for a scale. Nothing here needs a page.

import type { Step } from "../service/page-protocol.ts";
import { amount, exactTime } from "../words.ts";

const [second, minute, hour] = [1_000, 60_000, 3_600_000];

export const count = (value: number): string => value.toLocaleString("en");

/** The time of many runs together: above 10 hours nobody needs the minutes. */
export const inAll = (ms: number): string => (ms < 10 * hour ? exactTime(ms) : `${count(Math.round(ms / hour))} h`);

export const gib = (value: number): string => `${amount(value)} GiB`;

/** `many("run", 1)` is `1 run`. */
export const many = (what: string, value: number): string => `${count(value)} ${what}${value === 1 ? "" : "s"}`;

/** Null if there is nothing to take a part of. */
export function percent(part: number, all: number): string {
  if (all === 0) return "–";
  const share = (100 * part) / all;
  return part > 0 && share < 1 ? "under 1%" : `${Math.round(share)}%`;
}

/** How far off an expectation was. */
export const off = (value: number): string => (value > 9.99 ? "over 999%" : `${Math.round(100 * value)}%`);

export type Kind = "time" | "count" | "memory";

export interface Scale {
  top: number;
  write(value: number): string;
}

/** Ends at a round number whose half is round too. */
export function scaleFor(kind: Kind, most: number): Scale {
  if (kind === "count") return { top: roundUp(most, true), write: count };
  if (kind === "memory") return { top: roundUp(most), write: count };
  const [unit, name] = most >= 2 * hour ? [hour, "h"] : most >= 2 * minute ? [minute, "min"] : [second, "s"];
  return { top: roundUp(most / unit) * unit, write: (ms) => (ms === 0 ? "0" : `${count(Number((ms / unit).toPrecision(6)))} ${name}`) };
}

/** There is no half of a run. */
function roundUp(value: number, isWhole = false): number {
  const wanted = Math.max(value, isWhole ? 2 : 0) || 1;
  const size = 10 ** Math.floor(Math.log10(wanted));
  const steps = isWhole && size === 1 ? [2, 4, 6, 8, 10] : [1, 2, 3, 4, 5, 6, 8, 10];
  const step = steps.find((each) => each * size >= wanted * (1 - 1e-9))!;
  return Number((step * size).toPrecision(6));
}

const write = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString("en-GB", options);

/** A day, a week or a month, whose first moment is `at`. */
export function periodInWords(at: number, step: Step): string {
  if (step === "day") return write(at, { weekday: "short", day: "numeric", month: "short" });
  if (step === "week") return `Week of ${write(at, { day: "numeric", month: "short", year: "numeric" })}`;
  return write(at, { month: "long", year: "numeric" });
}

/** Below a chart, where there is little room. */
export const shortPeriod = (at: number, step: Step): string =>
  write(at, step === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", ...(step === "week" ? { year: "2-digit" } : {}) });

export const current: Record<Step, string> = { day: "today", week: "this week", month: "this month" };

export const moment = (at: number): string => write(at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
