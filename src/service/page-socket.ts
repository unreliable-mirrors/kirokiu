// The connection of one open page. It hears what goes on, follows the output of one run, and gives a person's orders.
//
// Nothing here may hold up the turns of others. So a page that doesn't take what it gets is sent nothing more, output
// is read in small pieces, and what comes faster than that is left out.

import { lives } from "../platform/process.ts";
import { LogReader } from "../runner/log-reader.ts";
import type { RunId } from "../scheduler/types.ts";
import {
  pageCloseCodes,
  type FromPage,
  type HistoryAnswer,
  type HistoryQuestion,
  type Moment,
  type Order,
  type ThisComputer,
  type ToPage,
} from "./page-protocol.ts";
import { parseObject, type OneRun } from "./protocol.ts";

/** Of a WebSocket, what this needs. */
export interface Wire {
  send(text: string): unknown;
  getBufferedAmount(): number;
  close(code: number, reason: string): void;
}

/** What pages show, and what they can do. */
export interface Live {
  now(): number;
  computer: ThisComputer;
  version: string;
  past(): Moment[];
  moment(): Moment | null;
  /** The queue as JSON, the same text for as long as nothing in it changes. */
  queue(): { now: number; text: string };
  one(id: RunId): OneRun | null;
  isCurrent(id: RunId): boolean;
  logOf(id: RunId): string;
  /** Returns what is wrong, for the person. */
  obey(order: Order): string | null;
  /** What was. It comes later, as it takes long. Null if it failed, or if it isn't wanted any more. */
  history(question: HistoryQuestion, isWanted: () => boolean): Promise<HistoryAnswer | null>;
  /** One page that fails must not end the service. */
  guard(act: () => void): boolean;
}

const keyMs = 5_000;
/** With more than this on its way, a page gets nothing new. */
const mostOnTheWay = 1024 * 1024;
const tooSlowMs = 60_000;

const lastLines = 1_000;
/** At the beginning, and after something was left out. */
const jumpBytes = 128 * 1024;
/** Four times a second. */
const pieceBytes = 64 * 1024;
const mostBehind = 1024 * 1024;
/** As in `tail`: how long the log of a run that is over may be silent while its runner is still there. */
const silenceMs = 2_000;

interface Watched {
  id: RunId;
  log: LogReader;
  isBegun: boolean;
  decoder: TextDecoder;
  changedAt: number;
}

export class PageSocket {
  /** It has shown its key. Before that it hears nothing. */
  isIn = false;
  #wire: Wire | null = null;
  #keyTimer: ReturnType<typeof setTimeout> | undefined;
  #toldQueue = "";
  #watched: Watched | null = null;
  #slowSince: number | null = null;
  #question: number | null = null;

  constructor(
    private readonly live: Live,
    private readonly isKey: (key: string) => boolean,
  ) {}

  opened(wire: Wire): void {
    this.#wire = wire;
    this.#keyTimer = setTimeout(() => this.#wrongKey(), keyMs);
  }

  closed(): void {
    clearTimeout(this.#keyTimer);
    this.#wire = null;
    this.#leave();
  }

  #wrongKey(): void {
    this.#wire?.close(pageCloseCodes.wrongKey, "No key");
  }

  /** False if it makes no sense. */
  hear(text: string): boolean {
    const message = readFromPage(text);
    if (!this.isIn) {
      if (message?.type !== "key" || !this.isKey(message.key)) this.#wrongKey();
      else this.#letIn();
      return true;
    }
    if (!message) return false;
    if (message.type === "watch") this.#watch(message.run);
    if (message.type === "look") void this.#look(message.question, message.at);
    if (message.type === "order") {
      let trouble: string | null = "It failed. There is more in service.log.";
      this.live.guard(() => (trouble = this.live.obey(message.what)));
      this.#send({ type: "done", order: message.order, trouble });
    }
    return true;
  }

  #letIn(): void {
    clearTimeout(this.#keyTimer);
    this.isIn = true;
    const { computer, version } = this.live;
    this.#send({ type: "welcome", computer, past: this.live.past(), version });
    const { now, text } = this.live.queue();
    this.tellQueue(now, text);
  }

  #send(message: ToPage): void {
    this.#wire?.send(JSON.stringify(message));
  }

  /** Whether it has taken most of what it was sent. One that takes nothing for long is closed: it connects again. */
  #keepsUp(): boolean {
    if (!this.#wire) return false;
    if (this.#wire.getBufferedAmount() < mostOnTheWay) {
      this.#slowSince = null;
      return true;
    }
    this.#slowSince ??= this.live.now();
    if (this.live.now() - this.#slowSince > tooSlowMs) this.#wire.close(pageCloseCodes.tooSlow, "Too slow");
    return false;
  }

  tellQueue(now: number, queue: string): void {
    if (!this.#keepsUp()) return;
    if (queue !== this.#toldQueue) this.#wire!.send(`{"type":"queue","now":${now},"queue":${queue}}`);
    this.#toldQueue = queue;
    this.#send({ type: "now", now, moment: this.live.moment() });
  }

  tellPast(moment: Moment): void {
    if (this.#keepsUp()) this.#send({ type: "past", moment });
  }

  async #look(question: number, at: HistoryQuestion): Promise<void> {
    this.#question = question;
    const isWanted = () => this.#wire !== null && this.#question === question;
    const answer = await this.live.history(at, isWanted);
    if (isWanted()) this.#send({ type: "history", question, answer });
  }

  #watch(id: RunId | null): void {
    this.#leave();
    if (id === null) return;
    const run = this.live.one(id);
    const hasOutput = run !== null && !run.hold;
    this.#send({ type: "run", run, hasOutput });
    if (!run) return;
    const log = new LogReader(this.live.logOf(id));
    this.#watched = { id, log, isBegun: false, decoder: new TextDecoder(), changedAt: this.live.now() };
    this.tellOutput();
  }

  #leave(): void {
    this.#watched?.log.close();
    this.#watched = null;
  }

  /** The next piece of the output. */
  tellOutput(): void {
    const watched = this.#watched;
    if (!watched || !this.#keepsUp()) return;
    const { id, log } = watched;
    const now = this.live.now();
    // Looked at before the log is read: what is there then is all.
    const run = this.live.isCurrent(id) ? null : this.live.one(id);
    const isOver = run !== null && (!lives(run.runner) || now - watched.changedAt > silenceMs);
    const hasLog = log.open();
    const piece = hasLog ? this.#nextPiece(watched) : null;
    if (piece) {
      watched.changedAt = now;
      this.#send({ type: "output", run: id, ...piece });
    } else if (isOver) {
      this.#leave();
      this.#send({ type: "over", run, hasOutput: hasLog });
    }
  }

  #nextPiece(watched: Watched): { text: string; isCut: boolean } | null {
    const { log } = watched;
    let isCut = false;
    if (!watched.isBegun || log.behind > mostBehind) {
      const before = log.behind;
      log.skipToLast(lastLines, jumpBytes);
      isCut = log.behind < before;
      watched.isBegun = true;
      watched.decoder = new TextDecoder();
    }
    const bytes = log.read(pieceBytes);
    return bytes && { text: watched.decoder.decode(bytes, { stream: true }), isCut };
  }
}

const isRun = (value: unknown): value is RunId => Number.isSafeInteger(value) && (value as number) > 0;

const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
/** A hundred years. Dates end somewhere. */
const mostDays = 36_500;

function readQuestion(value: unknown): HistoryQuestion | null {
  if (typeof value !== "object" || value === null) return null;
  const { days, project, requester, sort } = value as Record<string, unknown>;
  if (days !== null && !(Number.isSafeInteger(days) && (days as number) > 0 && (days as number) <= mostDays)) return null;
  if (!isTextOrNull(project) || !isTextOrNull(requester)) return null;
  const rest = { days: days as number | null, project, requester };
  if (sort === null) return { ...rest, sort };
  const of = sort as Record<string, unknown> | undefined;
  return isText(of?.project) && isText(of.name) ? { ...rest, sort: { project: of.project, name: of.name } } : null;
}

/** Null if it makes no sense. */
export function readFromPage(text: string): FromPage | null {
  const message = parseObject(text);
  if (message?.type === "key" && typeof message.key === "string") return { type: "key", key: message.key };
  if (message?.type === "watch" && (message.run === null || isRun(message.run))) return { type: "watch", run: message.run };
  if (message?.type === "look" && typeof message.question === "number") {
    const at = readQuestion(message.at);
    return at && { type: "look", question: message.question, at };
  }
  if (message?.type !== "order" || typeof message.order !== "number") return null;
  const what = message.what as Record<string, unknown> | null;
  const order = { type: "order", order: message.order } as const;
  if (what?.do === "pause" || what?.do === "go-on") return { ...order, what: { do: what.do } };
  if ((what?.do === "stop" || what?.do === "front") && isRun(what.run)) return { ...order, what: { do: what.do, run: what.run } };
  return null;
}
