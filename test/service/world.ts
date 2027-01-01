// A home folder with a free port for each test, and the processes that it starts. Leaving it ends them all.

import { Database } from "bun:sqlite";
import { afterAll } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lives, type ProcessId } from "../../src/platform/process.ts";
import { aloneFlags, startDetached } from "../../src/platform/detached.ts";
import { findService, type Service } from "../../src/service/client.ts";
import type { RunRow } from "../../src/service/database.ts";
import { databaseFile, makeHome, readLiveService } from "../../src/service/files.ts";
import { takeLock } from "../../src/service/lock.ts";
import type { Kind } from "../../src/scheduler/types.ts";
import { childrenFolder } from "../runner/children.ts";
import { bridgeFile, OlderQueue } from "./older.ts";
import { testIsOver } from "./over.ts";

type Found<T> = Exclude<T, null | undefined | false | 0 | "">;

export async function until<T>(what: string, look: () => T | Promise<T>, ms = 25_000): Promise<Found<T>> {
  const giveUpAt = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found as Found<T>;
    if (Date.now() > giveUpAt) throw new Error(`Waited in vain for: ${what}`);
    await Bun.sleep(20);
  }
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Keeps a port, and everything that is sent there. */
export async function listener(port = 0) {
  const heard: string[] = [];
  const server = createServer((socket) => {
    socket.on("data", (data) => {
      heard.push(data.toString());
      socket.destroy();
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve, reject) => server.on("error", reject).listen(port, "127.0.0.1", resolve));
  return {
    heard,
    port: (server.address() as { port: number }).port,
    [Symbol.dispose]: () => void server.close(),
  };
}

const open = new Set<World>();
// Those of tests that ran out of time.
afterAll(async () => {
  for (const world of [...open]) await world[Symbol.asyncDispose]();
}, 60_000);

const scripts = import.meta.dir;
/** Started as the first line of `cli.ts` says. */
export const kirokiu = [process.execPath, ...aloneFlags, join(scripts, "../../src/cli.ts")];

export class World {
  readonly home = realpathSync(mkdtempSync(join(tmpdir(), "kirokiu test ")));
  readonly #processes: { kill(signal?: NodeJS.Signals): void; exited: Promise<number> }[] = [];

  static async open(config: object = {}): Promise<World> {
    if ("bridge" in config) throw new Error("Use world.bridge(): with this a real service would use the real older queue");
    const world = new World();
    makeHome(world.home);
    writeFileSync(join(world.home, "config.json"), JSON.stringify({ port: await freePort(), keepAwake: false, ...config }));
    open.add(world);
    return world;
  }

  /** Turns the bridge on for the next service, with an older queue of its own. */
  bridge(places: number): OlderQueue {
    const folder = join(this.home, "older");
    writeFileSync(bridgeFile(this.home), JSON.stringify({ folder, places }));
    return new OlderQueue(folder, places);
  }

  /** A run of the older queue, in a process of its own. */
  older(queue: OlderQueue, name: string, kind: Kind = "ordinary"): Runner {
    return new Runner(this.spawn([process.execPath, join(scripts, "older-run.ts"), queue.folder, String(queue.places), name, kind]));
  }

  get env(): Record<string, string | undefined> {
    // What a CI runner or a run around these tests has set would let everything start at once.
    return { ...process.env, KIROKIU_HOME: this.home, KIROKIU_RUN: undefined, CI: undefined };
  }

  spawn(command: string[], env: Record<string, string | undefined> = {}, folder?: string, isVerbatim = false) {
    const child = Bun.spawn(command, {
      env: { ...this.env, ...env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      cwd: folder,
      // On Windows with a console of its own, that nobody sees.
      windowsHide: true,
      windowsVerbatimArguments: isVerbatim,
    });
    this.#processes.push(child);
    return child;
  }

  /** A runner in a process of its own. `folder` is another copy of kirokiu. */
  runner(words: string[] = [], { env = {}, folder = scripts }: { env?: Record<string, string>; folder?: string } = {}): Runner {
    return new Runner(this.spawn([process.execPath, join(folder, "runner.ts"), ...words], env));
  }

  kirokiu(...words: string[]) {
    return outcome(this.spawn([...kirokiu, ...words]));
  }

  /** What each process of `child.ts` has written down about itself, by its name. */
  children(): Record<string, ProcessId> {
    const folder = childrenFolder(this.home);
    if (!existsSync(folder)) return {};
    return Object.fromEntries(
      readdirSync(folder)
        .filter((name) => !name.endsWith(".draft"))
        .map((name) => [name, JSON.parse(readFileSync(join(folder, name), "utf8")) as ProcessId]),
    );
  }

  /** Starts the service as a command does, and waits until it answers. */
  async service(): Promise<Service> {
    await startDetached({ script: join(scripts, "fast.ts"), args: [this.home], folder: this.home });
    return this.found();
  }

  /** The same, and then until its beginning is over, when it grants turns. */
  async readyService(): Promise<Service> {
    const service = await this.service();
    await until("the beginning to be over", async () => !(await service.status()).beginning);
    return service;
  }

  /** The service that runs now, once it is another one than `before`. */
  found(before?: number): Promise<Service> {
    return until("a service", async () => {
      const service = findService(this.home);
      if (!service || service.pid === before) return null;
      return service.status().then(
        () => service,
        () => null,
      );
    });
  }

  /** All runs in the database, the first that asked first. */
  rows(): RunRow[] {
    const database = new Database(databaseFile(this.home));
    try {
      return database.query("SELECT * FROM runs ORDER BY id").all() as RunRow[];
    } finally {
      database.close();
    }
  }

  /** Those in the database, but not this process, which some tests let ask for a turn itself. */
  #runners(): ProcessId[] {
    try {
      return this.rows()
        .map(({ pid, processStarted: started }) => ({ pid, started }))
        .filter(({ pid }) => pid !== process.pid);
    } catch {
      // There is no database, or a test has made it one that nobody can read.
      return [];
    }
  }

  log(): Promise<string> {
    return Bun.file(join(this.home, "service.log")).text();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!open.delete(this)) return;
    // A service that isn't in service.json ends by this, and one that starts only now doesn't start. Without the file
    // it would be a real one with the usual settings, and take the port of the user's own. See `fast.ts`.
    writeFileSync(join(this.home, "config.json"), testIsOver);
    for (const child of this.#processes) child.kill("SIGKILL");
    await Promise.all(this.#processes.map(({ exited }) => exited));
    // Behind kirokiu.exe, or behind a program that called it, a runner lives on for a moment. It would miss the service
    // and start a real one.
    for (const runner of this.#runners()) end(runner);
    for (const child of Object.values(this.children())) end(child);
    // One that somebody has just started could come later. While the lock is here it can't, and then its home is gone.
    const unlock = await until("the end of the service", () => {
      const service = readLiveService(this.home);
      if (service && lives(service)) process.kill(service.pid, "SIGKILL");
      return takeLock(this.home);
    });
    unlock();
    // Windows keeps the working folder of a process for a moment after its end.
    await until("the end of the home folder", () => {
      try {
        rmSync(this.home, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    });
  }
}

function end(who: ProcessId): void {
  try {
    if (lives(who)) process.kill(who.pid, "SIGKILL");
  } catch {
    // It was just ending.
  }
}

interface Heard {
  waiting?: number;
  why?: string;
  granted?: number;
  connected?: number;
  disconnected?: true;
  ending?: true;
  ended?: boolean;
  /** When it said so. */
  at?: number;
}

export class Runner {
  readonly heard: Heard[] = [];
  readonly #errors: Promise<string>;

  constructor(readonly process: ReturnType<World["spawn"]>) {
    this.#errors = new Response(process.stderr).text();
    void this.#listen();
  }

  async #listen(): Promise<void> {
    let text = "";
    const decoder = new TextDecoder();
    for await (const part of this.process.stdout) {
      const lines = (text + decoder.decode(part, { stream: true })).split("\n");
      text = lines.pop()!;
      for (const line of lines) this.heard.push(JSON.parse(line) as Heard);
    }
  }

  /** What it says of this, the next time after `from` lines. */
  async hears<Name extends keyof Heard>(name: Name, from = 0): Promise<NonNullable<Heard[Name]>> {
    const line = await until(`${name}, after ${JSON.stringify(this.heard)}`, async () => {
      const found = this.heard.slice(from).find((heard) => heard[name] !== undefined);
      if (!found && this.process.exitCode !== null) throw new Error(`The runner ended: ${await this.#errors}`);
      return found;
    });
    return line[name]!;
  }

  async end(exitCode = 0): Promise<boolean> {
    this.process.stdin.write(`end ${exitCode}\n`);
    await this.process.stdin.flush();
    return this.hears("ended");
  }

  async fails() {
    return { exitCode: await this.process.exited, error: await this.#errors };
  }
}

export async function outcome(child: ReturnType<World["spawn"]>) {
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { exitCode: await child.exited, stdout, stderr };
}
