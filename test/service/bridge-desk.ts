// Both sides of the bridge in one process, with real lock files in a folder of their own, and with a clock and
// processes that the test moves. Runs of kirokiu go through `Turns`, as in the service.

import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../../src/config.ts";
import type { Cost, Kind } from "../../src/scheduler/types.ts";
import { Bridge } from "../../src/service/bridge.ts";
import { Store } from "../../src/service/database.ts";
import type { ServiceMessage } from "../../src/service/protocol.ts";
import { Turns, type Runner } from "../../src/service/turns.ts";
import { OlderQueue } from "./older.ts";
import { request } from "./request.ts";

export interface Run {
  name: string;
  side: "ours" | "older";
  kind: Kind;
  pid: number;
  state: "waiting" | "running" | "over";
  /** What it was told last. */
  last: ServiceMessage | null;
  /** Ends in order: it passed, or it gave up. */
  end(): void;
}

export class BridgeDesk {
  readonly folder = mkdtempSync(join(tmpdir(), "kirokiu bridge "));
  readonly older: OlderQueue;
  readonly store = new Store(":memory:");
  readonly runs: Run[] = [];
  readonly logged: string[] = [];
  /** From the real time, as the files have it too. */
  time = Date.now();
  cost: Cost = { processors: 1, memoryGiB: 1, ms: 60_000 };
  freeMemoryGiB = 64;
  turns!: Turns;
  #runners = new Map<Run, Runner>();
  #gone = new Set<number>();
  /** Ids that belong to another program by now. */
  #reused = new Set<number>();
  #lastPid = 1_000;

  constructor(
    readonly places: number,
    private isBridgeOn = true,
  ) {
    this.older = new OlderQueue(this.folder, places, () => this.time, (pid) => !this.#gone.has(pid));
    this.restart();
  }

  /** The service ends in any way, and another one begins with the same database and the same files. */
  restart(isBridgeOn = this.isBridgeOn): void {
    this.turns?.stop();
    this.isBridgeOn = isBridgeOn;
    const now = () => this.time;
    const lives = ({ pid }: { pid: number }) => !this.#gone.has(pid) && !this.#reused.has(pid);
    const log = (line: string) => void this.logged.push(line);
    this.turns = new Turns({
      store: this.store,
      config: defaultConfig,
      costs: () => this.cost,
      now,
      computer: () => ({ processors: 64, freeMemoryGiB: this.freeMemoryGiB }),
      lives,
      endLeftovers: () => true,
      log,
      bridge: isBridgeOn
        ? new Bridge({ folder: this.folder, places: this.places }, { now, lives, isGone: (pid) => this.#gone.has(pid), log })
        : null,
    });
    for (const run of this.runs) if (run.side === "ours" && run.state !== "over") this.connect(run);
    this.turns.begin();
  }

  ours(name: string, kind: Kind = "ordinary"): Run {
    const run: Run = {
      name,
      side: "ours",
      kind,
      pid: ++this.#lastPid,
      state: "waiting",
      last: null,
      end: () => {
        run.state = "over";
        const id = this.store.find(name)!.id;
        this.turns.end(this.#runners.get(run)!, id, { result: "passed", exitCode: 0 });
        this.#gone.add(run.pid);
      },
    };
    this.runs.push(run);
    this.connect(run);
    return run;
  }

  connect(run: Run): void {
    const runner: Runner = {
      send(message) {
        run.last = message;
        if (message.type === "granted") run.state = "running";
      },
    };
    this.#runners.set(run, runner);
    const row = this.store.find(run.name);
    this.turns.ask(runner, {
      type: "ask",
      key: run.name,
      request: request({ name: run.name, kind: run.kind }),
      process: { pid: run.pid, started: "then" },
      askedAt: this.time,
      id: row?.id ?? null,
      grantedAt: row?.startedAt ?? null,
    });
  }

  /** It looks once, and again with each `looks`. */
  theirs(name: string, kind: Kind = "ordinary"): Run {
    const run: Run = {
      name,
      side: "older",
      kind,
      pid: ++this.#lastPid,
      state: "waiting",
      last: null,
      end: () => {
        run.state = "over";
        this.older.end(run.pid);
        this.#gone.add(run.pid);
      },
    };
    this.runs.push(run);
    this.looks(run);
    return run;
  }

  looks(run: Run): void {
    if (run.state === "waiting" && this.older.look(run.pid, run.kind, run.name)) run.state = "running";
  }

  /** Its process ends without a word. */
  kill(run: Run): void {
    run.state = "over";
    this.#gone.add(run.pid);
    if (run.side === "ours") this.turns.disconnected(this.#runners.get(run)!, this.store.find(run.name)!.id);
  }

  /** Its process ends without a word, and another program gets its id at once. */
  reuse(run: Run): void {
    run.state = "over";
    this.#reused.add(run.pid);
  }

  /** Time passes, and then the service looks at everything, and each of the older ones. */
  pass(ms = 2_000): void {
    this.time += ms;
    this.tick();
    for (const run of this.runs) if (run.side === "older") this.looks(run);
  }

  tick(): void {
    this.turns.check();
    this.turns.schedule();
  }

  write(name: string, text: string, ageMs = 0): void {
    this.older.write(name, text);
    const at = (this.time - ageMs) / 1000;
    utimesSync(this.older.path(name), at, at);
  }

  /** Whose the files are, by name: `wants-all` first, and then each place. */
  files(): (string | null)[] {
    return this.older.names.map((name) => {
      const file = this.older.read(name);
      return file && (this.runs.find(({ pid }) => pid === file.pid)?.name ?? "?");
    });
  }

  why(run: Run): string[] {
    return run.last?.type === "waiting" ? run.last.reasons.map(({ type }) => type) : [];
  }

  [Symbol.dispose](): void {
    this.turns.stop();
    this.store.close();
    rmSync(this.folder, { recursive: true, force: true });
  }
}
