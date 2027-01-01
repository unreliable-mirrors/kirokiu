// The history for the dashboard: what the heavy work costs, where time is lost, and how good the expectations were.
//
// The service is one process, and while it counts nobody gets a turn. So the past is read in small pieces, and after a
// few milliseconds everything else goes on before the next one. Nothing that is counted is kept.

import { lastRuns, median, msOf } from "./costs.ts";
import { tells, type EndedSort, type PastFilter, type PastRun, type RunRow, type Store, type Telling } from "./database.ts";
import type { AllHistory, Expectation, HistoryAnswer, HistoryQuestion, PastOne, Period, SortHistory, Step, Totals } from "./page-protocol.ts";
import { isWhole, measures, statisticsOf, waitedOf, type Told } from "./statistics.ts";

/** How many numbers of runs are looked at in one piece. */
export const pieceRuns = 500;
/** How long it may go on before others get their turn. One more piece may still come on top. */
const workMs = 4;
/** More than anybody reads. Those that took the most time in all are there. */
const mostSorts = 500;
const mostNames = 500;
const mostLastRuns = 50;
const mostText = 300;
/** So many periods still have room beside each other. */
const mostPeriods = 92;
/** With fewer, one column would be as broad as the page. */
const fewestDays = 7;

export interface HistoryWorld {
  store: Pick<Store, "lastId" | "past" | "namesOf" | "get">;
  now(): number;
  hasLog(run: RunRow): boolean;
  /** Lets everything else go on for a moment. */
  rest?(): Promise<void>;
}

/** Ends the work for somebody who doesn't want it any more. */
class NotWanted extends Error {}

type Started = PastRun & { startedAt: number };
/** How long it took, as far as anybody knows: while the computer slept nothing went on. */
const ranFor = (run: Started): number => (run.slept ? 0 : msOf(run));
const hasStarted = (run: PastRun): run is Started => run.startedAt !== null;

export class History {
  readonly #world: HistoryWorld;
  /** Runs are never deleted, so of these only the new ones have to be read. */
  readonly #names = { projects: new Set<string>(), requesters: new Set<string>(), upTo: 0 };
  #last: Promise<unknown> = Promise.resolve();
  #workedSince = 0;

  constructor(world: HistoryWorld) {
    this.#world = world;
  }

  /** One question after the other, whoever asks. Null if nobody wants the answer any more. */
  async look(question: HistoryQuestion, isWanted: () => boolean): Promise<HistoryAnswer | null> {
    const answer = this.#last.then(async () => {
      try {
        this.#workedSince = performance.now();
        return await this.#answer(question, isWanted);
      } catch (error) {
        if (error instanceof NotWanted) return null;
        throw error;
      }
    });
    this.#last = answer.catch(() => {});
    return answer;
  }

  async #answer(question: HistoryQuestion, isWanted: () => boolean): Promise<HistoryAnswer> {
    const breathe = async () => {
      if (performance.now() - this.#workedSince >= workMs) {
        await (this.#world.rest?.() ?? new Promise<void>((resolve) => setImmediate(resolve)));
        this.#workedSince = performance.now();
      }
      if (!isWanted()) throw new NotWanted();
    };
    const { days, project, requester, sort } = question;
    const now = this.#world.now();
    const since = days === null ? null : dayBefore(now, days - 1);
    const filter: PastFilter = { since, project: sort?.project ?? project, name: sort?.name ?? null, requester };
    const lastId = this.#world.store.lastId();
    await this.#learnNames(lastId, breathe);

    const count = sort ? new OneSort(sort) : new AllSorts();
    for (let to = lastId; to > 0; to -= pieceRuns) {
      await breathe();
      for (const run of this.#world.store.past(Math.max(1, to - pieceRuns + 1), to, filter)) count.add(run);
    }
    await breathe();
    const names = {
      projects: [...this.#names.projects].sort((a, b) => a.localeCompare(b)).slice(0, mostNames),
      requesters: [...this.#names.requesters].sort((a, b) => a.localeCompare(b)).slice(0, mostNames),
    };
    return { now, since, ...names, ...(await count.result(now, breathe, (id) => this.#one(id))) };
  }

  async #learnNames(lastId: number, breathe: () => Promise<void>): Promise<void> {
    while (this.#names.upTo < lastId) {
      await breathe();
      const to = Math.min(lastId, this.#names.upTo + pieceRuns);
      for (const { project, requester } of this.#world.store.namesOf(this.#names.upTo + 1, to)) {
        this.#names.projects.add(project);
        if (requester) this.#names.requesters.add(requester);
      }
      this.#names.upTo = to;
    }
  }

  #one(id: number): PastOne {
    const row = this.#world.store.get(id)!;
    const { state, requester, branch, commitHash, askedAt, startedAt, endedAt, exitCode, processorSeconds, peakMemoryGiB, hold, work } = row;
    const slept = row.slept === 1;
    const ms = startedAt === null ? null : msOf({ startedAt, endedAt: endedAt! });
    return {
      id,
      state: state as PastOne["state"],
      name: clip(row.name),
      hold: hold === 1,
      work,
      requester: requester && clip(requester),
      branch: branch && clip(branch),
      commit: commitHash && clip(commitHash),
      endedAt: endedAt!,
      waitedMs: Math.max(0, (startedAt ?? endedAt!) - askedAt),
      ms,
      exitCode,
      slept,
      processors: ms === null || processorSeconds === null || slept ? null : processorSeconds / (ms / 1000),
      // 0 is one that was over before the first look.
      memoryGiB: peakMemoryGiB || null,
      hasLog: this.#world.hasLog(row),
    };
  }
}

const clip = (text: string) => (text.length > mostText ? `${text.slice(0, mostText)}…` : text);

type Breathe = () => Promise<void>;

/** What is the same for all sorts together and for one. */
class Counted {
  readonly totals: Totals = { runs: 0, failed: 0, cutShort: 0, ranMs: 0, waitedMs: 0, slept: 0, gaveUp: 0, gaveUpMs: 0 };

  count(run: PastRun): run is Started {
    const { totals } = this;
    if (!hasStarted(run)) {
      totals.gaveUp++;
      totals.gaveUpMs += Math.max(0, run.endedAt - run.askedAt);
      return false;
    }
    totals.runs++;
    if (run.state === "failed") totals.failed++;
    else if (run.state !== "passed") totals.cutShort++;
    totals.slept += run.slept;
    totals.ranMs += ranFor(run);
    totals.waitedMs += waitedOf(run);
    return true;
  }
}

/** Gathers what `statisticsOf` needs while the runs come, the last one first. */
class SortCount {
  readonly sort: EndedSort;
  ranMs = 0;
  waitedMs = 0;
  readonly #last = new Map<Telling, Started[]>();

  constructor({ project, name }: Pick<PastRun, "project" | "name">) {
    this.sort = { project, name, runs: 0, failed: 0, letGo: 0, lastAt: 0 };
  }

  add(run: Started): void {
    const { sort } = this;
    sort.runs++;
    if (run.state === "failed") sort.failed++;
    sort.letGo += run.letGo;
    sort.lastAt = Math.max(sort.lastAt, run.endedAt);
    this.ranMs += ranFor(run);
    this.waitedMs += waitedOf(run);
    for (const which of toldFrom) {
      if (!tells(run, which)) continue;
      const last = this.#last.get(which);
      if (!last) this.#last.set(which, [run]);
      else if (last.length < lastRuns) last.push(run);
    }
  }

  get statistics() {
    return statisticsOf(this.sort, (which) => this.#last.get(which) ?? []);
  }
}

const toldFrom = [...new Set<Telling>([...Object.values(measures).flatMap(({ which }) => [...which]), "waiting"])];

interface Day {
  passed: number;
  failed: number;
  cutShort: number;
  ranMs: number;
  waitedMs: number;
}

class AllSorts extends Counted {
  readonly #sorts = new Map<string, SortCount>();
  readonly #days = new Days<Day>(() => ({ passed: 0, failed: 0, cutShort: 0, ranMs: 0, waitedMs: 0 }));
  readonly #expectations = { ms: newExpectation(), processors: newExpectation(), memoryGiB: newExpectation() };

  add(run: PastRun): void {
    if (!this.count(run)) return;
    const key = JSON.stringify([run.project, run.name]);
    let sort = this.#sorts.get(key);
    if (!sort) this.#sorts.set(key, (sort = new SortCount(run)));
    sort.add(run);
    const day = this.#days.of(run.endedAt);
    day[run.state === "passed" || run.state === "failed" ? run.state : "cutShort"]++;
    day.ranMs += ranFor(run);
    day.waitedMs += waitedOf(run);
    for (const what of ["ms", "processors", "memoryGiB"] as const) {
      const { which, expected, real } = measures[what];
      if (isWhole(run) && which.some((each) => tells(run, each))) this.#expectations[what][howFarOff(expected(run), real(run))]++;
    }
  }

  async result(now: number, breathe: Breathe): Promise<Omit<AllHistory, "now" | "since" | "projects" | "requesters">> {
    const { step, periods } = this.#days.periods(now);
    const sorts = [...this.#sorts.values()].sort((a, b) => b.ranMs - a.ranMs);
    const rows = [];
    for (const sort of sorts.slice(0, mostSorts)) {
      rows.push({ ...sort.statistics, ranMs: sort.ranMs, waitedInAllMs: sort.waitedMs });
      await breathe();
    }
    const sum = (days: Day[], what: keyof Day) => days.reduce((all, day) => all + day[what], 0);
    return {
      type: "all",
      totals: this.totals,
      step,
      periods: periods.map(({ at, days }): Period => {
        const of = (what: keyof Day) => sum(days, what);
        return { at, passed: of("passed"), failed: of("failed"), cutShort: of("cutShort"), ranMs: of("ranMs"), waitedMs: of("waitedMs") };
      }),
      sorts: rows,
      moreSorts: Math.max(0, sorts.length - mostSorts),
      expectations: this.#expectations,
    };
  }
}

class OneSort extends Counted {
  readonly #sort: SortCount;
  readonly #days = new Days<Started[]>(() => []);
  readonly #lastIds: number[] = [];
  #ended = 0;

  constructor(private readonly of: { project: string; name: string }) {
    super();
    this.#sort = new SortCount(of);
  }

  add(run: PastRun): void {
    this.#ended++;
    if (this.#lastIds.length < mostLastRuns) this.#lastIds.push(run.id);
    if (!this.count(run)) return;
    this.#sort.add(run);
    this.#days.of(run.endedAt).push(run);
  }

  async result(now: number, breathe: Breathe, one: (id: number) => PastOne): Promise<Omit<SortHistory, "now" | "since" | "projects" | "requesters">> {
    const { step, periods } = this.#days.periods(now);
    const runs: PastOne[] = [];
    for (const id of this.#lastIds) {
      runs.push(one(id));
      await breathe();
    }
    const shown = [];
    for (const { at, days } of periods) {
      const all = days.flat();
      const telling = (which: readonly Telling[]) => all.filter((run) => isWhole(run) && which.some((each) => tells(run, each)));
      const middle = (given: readonly Told[], valueOf: (run: Told) => number) => median(given.map(valueOf));
      const [timed, worked, sized] = [telling(measures.ms.which), telling(["timeOfWork"]), all.filter((run) => tells(run, "memory"))];
      const wholeSized = sized.filter(isWhole);
      shown.push({
        at,
        runs: all.length,
        failed: all.filter(({ state }) => state === "failed").length,
        ms: middle(timed, msOf),
        expectedMs: middle(timed, measures.ms.expected),
        msOfWork: middle(worked, (run) => msOf(run) / run.work!),
        memoryGiB: highest(sized.map(measures.memoryGiB.real)),
        expectedMemoryGiB: middle(wholeSized, measures.memoryGiB.expected),
      });
      await breathe();
    }
    return {
      type: "sort",
      ...this.of,
      totals: this.totals,
      statistics: this.#sort.sort.runs > 0 ? this.#sort.statistics : null,
      step,
      periods: shown,
      runs,
      moreRuns: this.#ended - runs.length,
    };
  }
}

/** Without giving all of them to one function, which has a limit. */
const highest = (values: readonly number[]): number | null => values.reduce<number | null>((most, value) => Math.max(most ?? 0, value), null);

const newExpectation = (): Expectation => ({ farLess: 0, less: 0, right: 0, more: 0, farMore: 0 });

/** What came, against what was expected. */
export function howFarOff(expected: number, real: number): keyof Expectation {
  const share = real / Math.max(expected, 1e-9);
  if (share < 0.5) return "farLess";
  if (share < 0.8) return "less";
  if (share <= 1.25) return "right";
  return share <= 2 ? "more" : "farMore";
}

/** Midnight of the day that is so many days before `time`, by the clock of this computer. A day may have 23 or 25 hours. */
export function dayBefore(time: number, days: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days).getTime();
}

const startOf = (time: number, step: Step): number => {
  const date = new Date(time);
  if (step === "month") return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  // Weeks begin on Monday.
  return dayBefore(time, step === "week" ? (date.getDay() + 6) % 7 : 0);
};

const next = (start: number, step: Step): number => {
  const date = new Date(start);
  const [months, days] = step === "month" ? [1, 0] : [0, step === "week" ? 7 : 1];
  return new Date(date.getFullYear(), date.getMonth() + months, date.getDate() + days).getTime();
};

/** Something for each day on which a run ended, and then for each day, week or month up to now. */
export class Days<Content> {
  readonly #days = new Map<number, Content>();
  /** Most runs ended on the same day as the one before. */
  #current: { from: number; until: number; content: Content } | null = null;

  constructor(private readonly make: () => Content) {}

  of(time: number): Content {
    if (this.#current && time >= this.#current.from && time < this.#current.until) return this.#current.content;
    const from = startOf(time, "day");
    let content = this.#days.get(from);
    if (!content) this.#days.set(from, (content = this.make()));
    this.#current = { from, until: next(from, "day"), content };
    return content;
  }

  /** From the first day with a run on, and none is left out. */
  periods(now: number): { step: Step; periods: { at: number; days: Content[] }[] } {
    const first = [...this.#days.keys()].reduce((least, day) => Math.min(least, day), dayBefore(now, fewestDays - 1));
    const last = [...this.#days.keys()].reduce((most, day) => Math.max(most, day), startOf(now, "day"));
    const days = Math.round((last - first) / (24 * 60 * 60 * 1000)) + 1;
    const step = days <= mostPeriods ? "day" : days <= 7 * mostPeriods ? "week" : "month";
    const periods = new Map<number, { at: number; days: Content[] }>();
    for (let at = startOf(first, step); at <= last; at = next(at, step)) periods.set(at, { at, days: [] });
    for (const [day, content] of this.#days) periods.get(startOf(day, step))!.days.push(content);
    return { step, periods: [...periods.values()] };
  }
}
