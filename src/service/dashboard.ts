// What the service tells its pages and does for them: it joins `turns.ts` with `pages.ts`.

import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { readMemory } from "../platform/memory.ts";
import { ProcessorMeter } from "../platform/processors.ts";
import type { ComputerUse, Store } from "./database.ts";
import { Flags, useOf } from "./flags.ts";
import { History } from "./history.ts";
import { explain, type Log } from "./log.ts";
import { readPageFiles } from "./page-files.ts";
import type { Moment, Order, PageQueue } from "./page-protocol.ts";
import { Pages } from "./pages.ts";
import type { QueueView, RunningView, WaitingView } from "./protocol.ts";
import { guard } from "./server.ts";
import type { Turns } from "./turns.ts";

const chartMs = 30 * 60 * 1000;
/** More than anybody reads, and a page has to stay quick. */
const mostWaiting = 200;
const mostText = 300;

export interface DashboardWorld {
  port: number;
  token: string;
  config: Config;
  store: Store;
  turns: Turns;
  logs: string;
  version: string;
  now(): number;
  log: Log;
}

export class Dashboard {
  readonly pages: Pages;
  readonly #world: DashboardWorld;
  readonly #flags: Flags;
  readonly #processors = new ProcessorMeter();
  readonly #past: Moment[];
  #moment: Moment | null = null;

  constructor(world: DashboardWorld) {
    this.#world = world;
    const { turns, config } = world;
    const logOf = (id: number) => join(world.logs, `${id}.log`);
    this.#flags = new Flags(logOf);
    const history = new History({ store: world.store, now: world.now, hasLog: ({ id }) => existsSync(logOf(id)) });
    this.#past = world.store.computer(world.now() - chartMs).map(({ at, processors, memoryGiB, freeMemoryGiB }) => {
      return { at, processors, memoryGiB, freeMemoryGiB, kept: null };
    });
    // Without its files there is no dashboard, and everything else goes on.
    let pageFiles: ReturnType<typeof readPageFiles> = new Map();
    guard(world.log, () => (pageFiles = readPageFiles()));
    this.pages = new Pages({
      port: world.port,
      token: world.token,
      version: world.version,
      now: world.now,
      files: pageFiles,
      computer: { processors: availableParallelism(), memoryGiB: readMemory().totalGiB, spareGiB: config.memoryToSpareGiB },
      past: () => this.#past,
      moment: () => this.#moment,
      queue: () => this.#queue(),
      one: (id) => turns.one(id),
      isCurrent: (id) => turns.has(id),
      logOf,
      obey: (order) => this.#obey(order),
      history: (question, isWanted) =>
        history.look(question, isWanted).catch((error) => {
          world.log(`The history failed: ${explain(error)}`);
          return null;
        }),
      guard: (act) => guard(world.log, act),
    });
  }

  /** Every few seconds, also if no page is open. `written` is what the recorder has just written down. */
  tick(written: ComputerUse | null): void {
    const now = this.#world.now();
    const { running } = this.#world.turns.view();
    this.#flags.look(running, now);
    const { inUseGiB, freeGiB } = readMemory();
    const kept = keptFor(running, now);
    this.#moment = { at: now, processors: this.#processors.read(), memoryGiB: inUseGiB, freeMemoryGiB: freeGiB, kept };
    if (!written) return;
    const { processors, memoryGiB, freeMemoryGiB } = written;
    const moment = { at: now, processors, memoryGiB, freeMemoryGiB, kept };
    this.#past.push(moment);
    while (this.#past[0]!.at < now - chartMs) this.#past.shift();
    this.pages.tellPast(moment);
  }

  #queue(): { now: number; text: string } {
    const view = this.#world.turns.view();
    return { now: view.now, text: JSON.stringify(pageQueue(view, this.#flags)) };
  }

  #obey(order: Order): string | null {
    const { turns } = this.#world;
    let trouble: string | null = null;
    if (order.do === "stop") {
      if (!turns.askToStop(order.run)) trouble = `Run ${order.run} is over already.`;
    } else if (order.do === "front") {
      if (!turns.moveToFront(order.run)) trouble = `Run ${order.run} doesn't wait any more.`;
    } else {
      turns.pause(order.do === "pause");
    }
    // Everybody sees it at once.
    this.pages.tellAll();
    return trouble;
  }
}

/** What the running ones may still take of what they were granted. */
export function keptFor(running: readonly RunningView[], now: number) {
  const kept = { processors: 0, memoryGiB: 0 };
  for (const run of running) {
    const use = useOf(run, now);
    kept.processors += Math.max(0, run.expected.processors - (use?.processors ?? 0));
    kept.memoryGiB += Math.max(0, run.expected.memoryGiB - (use?.memoryGiB ?? 0));
  }
  return kept;
}

const clip = (text: string) => (text.length > mostText ? `${text.slice(0, mostText)}…` : text);

/** A page gets the whole command only of the run that it looks into. */
function clipped<Run extends RunningView | WaitingView>({ command, branch: _, ...run }: Run) {
  return {
    ...run,
    name: clip(run.name),
    project: clip(run.project),
    folder: clip(run.folder),
    requester: run.requester === null ? null : clip(run.requester),
    command: clip(command.slice(0, 50).join(" ")),
  };
}

export function pageQueue(view: QueueView, flags: Flags): PageQueue {
  // To the second: what moves by less isn't news.
  const second = (at: number) => Math.round(at / 1000) * 1000;
  return {
    beginning: view.beginning,
    pausedSince: view.pausedSince,
    running: view.running.map((run) => ({
      ...clipped(run),
      expectedEnd: second(run.expectedEnd),
      ...(useOf(run, view.now) ?? { processors: null, memoryGiB: null }),
      flags: flags.of(run, view.now),
    })),
    waiting: view.waiting.slice(0, mostWaiting).map((run) => ({
      ...clipped(run),
      expectedStart: run.expectedStart === null ? null : second(run.expectedStart),
    })),
    more: Math.max(0, view.waiting.length - mostWaiting),
    older: view.older ?? null,
  };
}
