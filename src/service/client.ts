// How commands reach the service. They find it or start it here, and ask it over HTTP. A runner gets its turn
// through `turn.ts`, which is built on this.

import { realpathSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { exitCodes, KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { startDetached } from "../platform/detached.ts";
import { endIfRight } from "../platform/end-process.ts";
import { lives } from "../platform/process.ts";
import type { RunId } from "../scheduler/types.ts";
import * as files from "./files.ts";
import type { ServiceInfo } from "./files.ts";
import {
  paths,
  type OneRun,
  type QueueView,
  type RunAnswer,
  type ServiceStatus,
  type TicketAnswer,
  type TicketUse,
  type Welcome,
} from "./protocol.ts";
import { ownHello } from "./version.ts";

export interface ClientOptions {
  /** By default the one of this user, or `KIROKIU_HOME`. */
  home?: string;
  /** How long to look for a service, and to wait for one that starts. */
  waitMs?: number;
  /**
   * Goes around the start of a service. On Windows a runner that is in a job of its own, which ends everything in
   * it, has to allow breakaway before `start` and forbid it again after. See ADR 0006.
   */
  aroundStart?: (start: () => Promise<void>) => Promise<void>;
  /** The script of the service. Only tests give another. */
  script?: string;
}

const usualWaitMs = 10_000;
/** How long one question waits for its answer. */
export const usualPatienceMs = 3_000;

/** The service said nothing in time. It may be busy, or hang. */
export class NoAnswer extends Error {}

/** No service can be reached or started. A run must not go on without it. */
export class NoService extends KirokiuError {
  constructor(
    message: string,
    /** Trying again won't help. */
    readonly isFinal = false,
  ) {
    super(message, exitCodes.noService);
  }
}

/** The service that runs now, or null. It never starts one. */
export function findService(home = kirokiuHome()): Service | null {
  const info = files.readLiveService(home);
  return info && new Service(info);
}

/**
 * The service, started if there is none, and restarted if it is older than this command. Throws `NoService` with the
 * reason if that doesn't work in time.
 */
export async function findOrStartService(options: ClientOptions = {}, startAfterMs = 0): Promise<Service> {
  const home = options.home ?? kirokiuHome();
  const beganAt = Date.now();
  let giveUpAt = beganAt + (options.waitMs ?? usualWaitMs);
  let mayStartAt = beganAt + startAfterMs;
  let startedAt: number | null = null;
  let trouble = "It was started, but doesn't answer";

  for (;;) {
    const service = findService(home);
    if (service) {
      const answer = await service.hello().catch((error: Error) => void (trouble = `It doesn't answer: ${error.message}`));
      if (answer === "welcome") return service;
      if (answer === "too-old") {
        throw new NoService("This kirokiu is older than the service that runs on this computer. Update it", true);
      }
      // It ends now, and it was this command that wanted a newer one.
      if (answer === "restarting") mayStartAt = 0;
    } else if (Date.now() >= mayStartAt) {
      const isFirst = startedAt === null;
      startedAt ??= Date.now();
      try {
        await start(home, options);
      } catch (error) {
        throw noService(home, (error as Error).message);
      }
      // If it gets lost on its way, another one is tried. Should both get there, one of them ends by itself.
      mayStartAt = Date.now() + 5_000;
      // Through WMI the start alone can take many seconds on a busy computer.
      if (isFirst) giveUpAt = Math.max(giveUpAt, mayStartAt);
    }
    const error = startedAt === null ? null : files.readStartError(home);
    if (error && error.at >= startedAt! && !findService(home)) throw noService(home, error.message);
    if (Date.now() >= giveUpAt) throw noService(home, trouble);
    await Bun.sleep(50);
  }
}

const noService = (home: string, why: string) =>
  new NoService(`The kirokiu service can't be reached. ${why}.\nMore may be in ${files.serviceLogFile(home)}`);

async function start(home: string, { aroundStart, script }: ClientOptions): Promise<void> {
  files.makeHome(home);
  const program = {
    script: script ?? join(import.meta.dir, "main.ts"),
    args: [home],
    // Not the caller's: its `bunfig.toml` would count, and it couldn't be deleted on Windows. Nor the one that
    // kirokiu is installed in, which couldn't be updated.
    folder: home,
  };
  const begin = () => startDetached(program);
  await (aroundStart ? aroundStart(begin) : begin());
}

/** Whether the service with this file really is there. */
export async function answers(info: ServiceInfo): Promise<boolean> {
  return new Service(info).status().then(
    () => true,
    () => false,
  );
}

export class Service {
  constructor(private readonly info: ServiceInfo) {}

  get pid(): number {
    return this.info.pid;
  }

  get port(): number {
    return this.info.port;
  }

  /** Whether its process is still there. */
  get lives(): boolean {
    return lives(this.info);
  }

  async hello(): Promise<Welcome["answer"]> {
    return ((await this.#ask("POST", paths.hello, ownHello)) as Welcome).answer;
  }

  async status(patienceMs?: number): Promise<ServiceStatus> {
    return (await this.#ask("GET", paths.status, undefined, patienceMs)) as ServiceStatus;
  }

  async queue(): Promise<QueueView> {
    return (await this.#ask("GET", paths.queue)) as QueueView;
  }

  /** Null if there never was such a run. */
  async run(id: RunId): Promise<OneRun | null> {
    return ((await this.#ask("GET", `${paths.run}?id=${id}`)) as RunAnswer).run;
  }

  /** Lets one browser in, once and soon. See `pages.ts`. */
  async ticket(): Promise<string> {
    return ((await this.#ask("POST", paths.ticket)) as TicketAnswer).ticket;
  }

  async isUsed(ticket: string): Promise<boolean> {
    return ((await this.#ask("GET", `${paths.ticket}?ticket=${ticket}`)) as TicketUse).isUsed;
  }

  /** Asks it to end. It is gone a moment later. */
  async stop(patienceMs?: number): Promise<void> {
    await this.#ask("POST", paths.stop, undefined, patienceMs);
  }

  /**
   * Ends its process by force, if that really is the service of this home: it started when `service.json` says, and
   * its command is that of a service. Returns whether it did. Only for a person who stops it, and never because it is slow.
   */
  endByForce(home: string): boolean {
    return endIfRight(this.info, (words) => isServiceOf(home, words));
  }

  /** The connection of a runner. */
  connect(): WebSocket {
    return new WebSocket(`ws://127.0.0.1:${this.info.port}${paths.runner}`, { headers: this.#headers() });
  }

  #headers() {
    return { authorization: `Bearer ${this.info.token}` };
  }

  /** Not with `fetch`: where HTTP_PROXY is set, it would send the token to that proxy. */
  #ask(method: "GET" | "POST", path: string, body?: object, patienceMs = usualPatienceMs): Promise<unknown> {
    const answer = Promise.withResolvers<unknown>();
    const asked = request(
      { host: "127.0.0.1", port: this.info.port, method, path, headers: this.#headers(), agent: false },
      (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("error", answer.reject);
        response.on("end", () => {
          const text = Buffer.concat(parts).toString();
          if (response.statusCode !== 200) return answer.reject(new Error(`${response.statusCode} ${text.trim()}`));
          try {
            answer.resolve(JSON.parse(text));
          } catch (error) {
            answer.reject(error);
          }
        });
      },
    );
    // Counted in short steps, and not by the clock: on a busy computer this process may itself get no time for seconds,
    // and would then give up before it reads an answer that is there already. Such a break counts as one step.
    let steps = Math.ceil(patienceMs / stepMs);
    const patience = setInterval(() => {
      if (--steps <= 0) asked.destroy(new NoAnswer(`no answer for ${patienceMs / 1000} seconds`));
    }, stepMs);
    asked.on("error", answer.reject);
    asked.end(body && JSON.stringify(body));
    return answer.promise.finally(() => clearInterval(patience));
  }
}

const stepMs = 100;

/** Whether these are the words that `start` gives to a service of this home. */
export function isServiceOf(home: string, words: readonly string[]): boolean {
  const [script = "", itsHome = ""] = words.slice(-2);
  if (!/[\\/]service[\\/]main\.ts$/.test(script)) return false;
  try {
    // The one who started it may have written the same folder in another way.
    return realpathSync.native(itsHome) === realpathSync.native(home);
  } catch {
    return false;
  }
}
