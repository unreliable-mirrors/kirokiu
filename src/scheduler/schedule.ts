import { defaultConfig } from "../config.ts";
import { Room, type Settings } from "./room.ts";
import type { Decision, Question, Reason, Reservation, RunId, RunningRun, Start, WaitingRun } from "./types.ts";

/** With less than this really free, nothing new starts. */
const lowMemoryGiB = 1;

/** What a late run is expected to need still, as a share of the time it took so far. */
const lateShare = 0.25;

/**
 * A run counts for what it uses only above this share of what was expected, as many use a little more than that, and
 * if that counted, four of 4 processors would no longer fit on 16.
 */
const overShare = 1.5;
/** Then it counts so until it is below this share. Otherwise a use near the line would move the reservation all the time. */
const notOverShare = 1.25;

/** How long somebody in the older queue is expected to be alone, once it can. */
const claimMs = 10 * 60 * 1000;

/** How many of a long queue are looked at for each start that is foretold. It only makes `expectedStart` rougher. */
const foretellDepth = 100;

/** Who starts now, and why the others wait. It looks at nothing but what it is given. */
export function schedule(question: Question, settings: Settings = defaultConfig): Decision {
  const { now, computer, running, waiting, hold } = question;
  const queue = inOrder(waiting, now);

  let closed: Reason | undefined;
  if (hold) closed = { type: hold };
  else if (computer.freeMemoryGiB < lowMemoryGiB) closed = { type: "low-memory", freeGiB: computer.freeMemoryGiB };
  if (closed) {
    const reasons = [closed];
    return {
      start: [],
      reservation: null,
      waiting: queue.map((run, i) => ({ run: run.id, place: i + 1, reasons, expectedStart: null })),
    };
  }

  const places = question.places ?? null;
  const room = new Room(computer, settings, places);
  for (const run of running) {
    room.add(
      {
        id: run.id,
        kind: run.kind,
        // One that uses less than expected gives nothing away, as it may need it again.
        processors: Math.max(run.expected.processors, run.processors ?? 0),
        memoryGiB: Math.max(run.expected.memoryGiB, run.memoryGiB),
        endsAt: expectedEnd(run, now),
        passedAt: run.passed ? run.startedAt : null,
        place: run.place ?? null,
      },
      run.memoryGiB,
    );
  }
  if (places?.othersWantAll) {
    const endsAt = (room.occupants.at(-1)?.endsAt ?? now) + claimMs;
    room.add({ id: -places.count - 1, kind: "ordinary", processors: 0, memoryGiB: 0, endsAt, passedAt: null, isClaim: true });
  }

  const { start, reserve, left } = pick(room, queue, now);
  const reservation = reserve?.() ?? null;
  const reasons = left.map((run): Reason[] => {
    const lacks = room.lacks(run.kind, run.expected, run === left[0] ? undefined : left[0]);
    if (lacks.length > 0 || !reservation) return lacks;
    return [{ type: "reserved", run: reservation.run, start: reservation.start }];
  });
  const starts = foretell(room, left, now);
  return {
    start,
    reservation,
    waiting: left.map((run, i) => ({
      run: run.id,
      place: i + 1,
      reasons: reasons[i]!,
      expectedStart: starts.get(run.id)!,
    })),
  };
}

/**
 * The `processors` of a running run: all that it uses, if that is far more than expected, and else 0. `inUse` is without
 * short peaks, and `before` is what this said the last time.
 */
export function overuse(expected: number, inUse: number, before: number): number {
  return inUse > expected * (before > 0 ? notOverShare : overShare) ? inUse : 0;
}

/**
 * A late one is expected to need more. If it were expected to end at any moment, nobody could pass the one that waits
 * for it, and a run of 2 hours that was taken for one of 10 minutes would stop the whole queue.
 */
export function expectedEnd(run: Pick<RunningRun, "startedAt" | "expected">, now: number): number {
  const end = run.startedAt + run.expected.ms;
  return end >= now ? end : now + (now - run.startedAt) * lateShare;
}

function inOrder(waiting: readonly WaitingRun[], now: number): WaitingRun[] {
  const sortOf = (run: WaitingRun) => {
    if (run.movedToFrontAt != null) return 0;
    if (run.kind === "alone") return 1;
    return run.reservedAt != null ? 2 : 3;
  };
  const urgencyOf = (run: WaitingRun) => 1 + Math.max(0, now - run.askedAt) / Math.max(1, run.expected.ms);
  return waiting
    .map((run) => ({ run, sort: sortOf(run), urgency: urgencyOf(run) }))
    .sort((a, b) => {
      if (a.sort !== b.sort) return a.sort - b.sort;
      let order = 0;
      if (a.sort === 0) order = b.run.movedToFrontAt! - a.run.movedToFrontAt!;
      if (a.sort === 2) order = a.run.reservedAt! - b.run.reservedAt!;
      if (a.sort === 3) order = b.urgency - a.urgency;
      return order || a.run.askedAt - b.run.askedAt || a.run.id - b.run.id;
    })
    .map(({ run }) => run);
}

interface Picked {
  start: Start[];
  /** Works out the reservation of the first that is left, if there is one. */
  reserve: (() => Reservation) | undefined;
  left: WaitingRun[];
}

/** Gives the room to those that may start now. The first that can't gets the reservation. */
function pick(room: Room, queue: readonly WaitingRun[], now: number): Picked {
  const start: Start[] = [];
  const left: WaitingRun[] = [];
  let reservation: Reservation | undefined;
  // Only when it is needed, as it takes the most time. Nobody has passed yet when it is needed first.
  const reserve = () => (reservation ??= reserveFor(left[0]!, room, now));
  for (const run of queue) {
    const endsAt = now + Math.max(1, run.expected.ms);
    const passes = left.length > 0;
    const behindAlone = left[0]?.kind === "alone";
    if (!room.fits(run.kind, run.expected, behindAlone) || (passes && endsAt > reserve().start)) {
      left.push(run);
      continue;
    }
    const { processors, memoryGiB } = run.expected;
    const place = room.placeFor(run.kind, behindAlone);
    room.add({ id: run.id, kind: run.kind, processors, memoryGiB, endsAt, passedAt: passes ? now : null, place });
    start.push({ run: run.id, passed: passes, ...(place ? { place } : {}) });
  }
  return { start, reserve: left.length > 0 ? reserve : undefined, left };
}

/** When the run could start if nobody had passed it. */
function reserveFor(run: WaitingRun, room: Room, now: number): Reservation {
  const since = run.reservedAt ?? now;
  const before = room.without(({ passedAt }) => run.reservedAt != null && passedAt !== null && passedAt >= since);
  const reservation: Reservation = { run: run.id, since, start: now, waitsFor: [] };
  while (!before.fits(run.kind, run.expected)) {
    const ended = before.removeFirst();
    reservation.start = ended.endsAt;
    reservation.waitsFor.push(ended.id);
  }
  return reservation;
}

/** Plays on with the same rules as if everything went as expected, and tells when each one starts. */
function foretell(room: Room, queue: readonly WaitingRun[], now: number): Map<RunId, number> {
  const starts = new Map<RunId, number>();
  let near: WaitingRun[] = [];
  let next = 0;
  let time = now;
  while (near.length > 0 || next < queue.length) {
    while (near.length < foretellDepth && next < queue.length) near.push(queue[next++]!);
    // Somebody always runs here, as the first one would have started in an empty room.
    time = Math.max(time, room.removeFirst().endsAt);
    while (room.occupants[0] && room.occupants[0].endsAt <= time) room.removeFirst();
    const { start, left } = pick(room, near, time);
    for (const { run } of start) starts.set(run, time);
    near = left;
  }
  return starts;
}
