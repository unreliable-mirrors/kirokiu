// A runner's side of a turn: asks for it, waits, reports, and ends. It lives through restarts of the service by
// connecting again, and saying each time what it has. See `turns.ts` for the other side.

import { KirokiuError } from "../errors.ts";
import { thisProcess } from "../platform/process.ts";
import type { RunId } from "../scheduler/types.ts";
import { findOrStartService, NoService, type ClientOptions, type Service } from "./client.ts";
import { closeCodes, type Ending, type RunnerMessage, type ServiceMessage, type TurnRequest, type Use } from "./protocol.ts";

export type Place = Omit<Extract<ServiceMessage, { type: "waiting" }>, "type">;

export interface TurnOptions extends ClientOptions {
  /** Called when something about its place changes, which may be only the expected start. */
  onWaiting?: (place: Place) => void;
  /** Called when the service is gone, and when another one has answered. */
  onConnection?: (connected: boolean) => void;
  /** Called when a person wants its end, maybe more than once. Nothing else happens by itself. */
  onStop?: () => void;
}

/** How long one that waits goes on without an answer, before the first one and after it. */
const firstPatienceMs = 10_000;
const patienceMs = 60_000;
/** How long the end may take to be written down. */
const endingMs = 10_000;

/**
 * Asks for a turn as soon as it is made.
 *
 *     const turn = new Turn(request, { onWaiting: show });
 *     const id = await turn.granted;       // throws NoService: then nothing may run
 *     ...                                  // turn.report(use) every 2 s
 *     await turn.end({ result: "passed", exitCode: 0 });
 */
export class Turn {
  /** The number of the run, once it has its turn. Only if this is fulfilled may the command start. */
  readonly granted: Promise<RunId>;

  readonly #ask: Extract<RunnerMessage, { type: "ask" }>;
  readonly #options: TurnOptions;
  readonly #grant = Promise.withResolvers<RunId>();
  readonly #ended = Promise.withResolvers<boolean>();
  #socket: WebSocket | null = null;
  #ending: Ending | null = null;
  /** The last report. */
  #use: Use | null = null;
  #isOver = false;
  #wake = () => {};
  #giveUpAt = Date.now() + firstPatienceMs;
  /** Since the connection was opened, and ever. */
  #isHeard = false;
  #wasHeard = false;

  constructor(request: TurnRequest, options: TurnOptions = {}) {
    this.#options = options;
    this.#ask = {
      type: "ask",
      key: crypto.randomUUID(),
      request: clip(request),
      process: thisProcess(),
      askedAt: Date.now(),
      id: null,
      grantedAt: null,
    };
    this.granted = this.#grant.promise;
    // Who gives up waiting may not look at it any more.
    this.granted.catch(() => {});
    void this.#stayConnected();
  }

  /** What the run uses now. If the service is away, the next one gets the last report. */
  report(use: Use): void {
    if (this.#ask.grantedAt === null || this.#ending) return;
    this.#use = use;
    this.#send({ type: "use", ...use });
  }

  /**
   * Gives the turn back, or the place if it still waits. Returns whether the service has written it down. If not, the
   * service sees by itself that this process is gone, and frees the turn then.
   */
  async end(ending: Ending): Promise<boolean> {
    if (!this.#ending && !this.#isOver) {
      this.#ending = ending;
      this.#grant.reject(new KirokiuError("It gave up waiting for its turn"));
      const isConnected = this.#send({ type: "end", ...ending });
      // For one that only waited it isn't worth starting a service.
      if (!isConnected && this.#ask.grantedAt === null) this.#finish(false);
      else setTimeout(() => this.#finish(false), endingMs).unref();
      this.#wake();
    }
    return this.#ended.promise;
  }

  #finish(isWritten: boolean): void {
    this.#isOver = true;
    this.#ended.resolve(isWritten);
    this.#socket?.close();
    this.#wake();
  }

  async #stayConnected(): Promise<void> {
    let startAfterMs = 0;
    while (!this.#isOver) {
      try {
        const service = await findOrStartService(this.#options, startAfterMs);
        if (this.#isOver) return;
        const { code, wasHeard } = await this.#talk(service);
        if (this.#isOver) return;
        if (!wasHeard) {
          // It may just have been ending. But one that fails each time must not be asked for ever.
          if (this.#ask.grantedAt === null && Date.now() >= this.#giveUpAt) {
            return this.#fail(new NoService("The kirokiu service fails each time it is asked for a turn. See service.log"));
          }
          await this.#sleep(400);
        }
        // Not all at once. And after an orderly end somebody else has a reason to start the next one: a newer version,
        // which an older one must not get ahead of, or a person who stopped it.
        startAfterMs = (code === closeCodes.ending ? 2_000 : 0) + Math.random() * 300;
        await this.#sleep(100);
      } catch (error) {
        if (error instanceof NoService && error.isFinal) return this.#fail(error);
        // The command of one that has its turn goes on, and the service counts it even so, by its process.
        const isLate = Date.now() >= this.#giveUpAt;
        if (this.#ask.grantedAt === null && (isLate || !this.#wasHeard)) return this.#fail(error as Error);
        await this.#sleep(1_000);
      }
    }
  }

  #fail(error: Error): void {
    this.#grant.reject(error);
    this.#finish(false);
  }

  /** Until the connection closes. Returns why it did, and whether the service said anything before. */
  #talk(service: Service): Promise<{ code: number; wasHeard: boolean }> {
    const closed = Promise.withResolvers<{ code: number; wasHeard: boolean }>();
    const socket = service.connect();
    socket.onopen = () => {
      this.#socket = socket;
      this.#send(this.#ask);
      if (this.#use) this.#send({ type: "use", ...this.#use });
      if (this.#ending) this.#send({ type: "end", ...this.#ending });
    };
    socket.onmessage = ({ data }) => this.#hear(JSON.parse(String(data)) as ServiceMessage);
    socket.onclose = ({ code }) => {
      this.#socket = null;
      const wasHeard = this.#isHeard;
      this.#isHeard = false;
      if (wasHeard && !this.#isOver) {
        this.#giveUpAt = Date.now() + patienceMs;
        this.#options.onConnection?.(false);
      }
      closed.resolve({ code, wasHeard });
    };
    return closed.promise;
  }

  #hear(message: ServiceMessage): void {
    if (!this.#isHeard) this.#options.onConnection?.(true);
    this.#isHeard = this.#wasHeard = true;
    if (message.type === "waiting") {
      this.#ask.id = message.id;
      const { type: _, ...place } = message;
      if (!this.#ending) this.#options.onWaiting?.(place);
    } else if (message.type === "granted") {
      this.#ask.id = message.id;
      // It comes again with each new connection, and means the same turn. One that gave up has sent its end already.
      this.#ask.grantedAt ??= message.grantedAt;
      this.#grant.resolve(message.id);
    } else if (message.type === "stop") {
      if (!this.#ending) this.#options.onStop?.();
    } else if (message.type === "ended") {
      // Without having said so itself, somebody else ended it: then it has no turn.
      this.#grant.reject(new KirokiuError("The run was ended before it got its turn"));
      this.#finish(true);
    }
  }

  #send(message: RunnerMessage): boolean {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false;
    this.#socket.send(JSON.stringify(message));
    return true;
  }

  /** Until the time is over, or the run ends. */
  #sleep(ms: number): Promise<void> {
    if (this.#isOver || this.#ending) ms = Math.min(ms, 50);
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

/** So that no message is ever too long for the service, whatever somebody gives as a name or a command. */
function clip(request: TurnRequest): TurnRequest {
  const most = 4_000;
  const text = (value: string) => (value.length > most ? `${value.slice(0, most)}…` : value);
  const orNull = (value: string | null) => (value === null ? null : text(value));
  let left = 2 * most;
  const command: string[] = [];
  for (const word of request.command) {
    if (left <= 0) {
      command.push("…");
      break;
    }
    const part = text(word).slice(0, left);
    left -= part.length + 1;
    command.push(part);
  }
  return {
    ...request,
    project: text(request.project),
    name: text(request.name),
    folder: text(request.folder),
    branch: orNull(request.branch),
    commit: orNull(request.commit),
    requester: orNull(request.requester),
    command,
  };
}
