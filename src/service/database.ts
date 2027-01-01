// What kirokiu remembers. The columns are named as in TypeScript, so that a row is used as it is.
// Times are milliseconds as in `Date.now()`, and memory is in GiB.

import { Database } from "bun:sqlite";
import { KirokiuError } from "../errors.ts";
import type { ProcessId } from "../platform/process.ts";
import type { Cost, Kind, RunId } from "../scheduler/types.ts";
import type { TurnRequest, Use } from "./protocol.ts";

/** Each one takes the schema one version further. Never change one that was released: add another. */
const migrations = [
  // AUTOINCREMENT: a number is never used again, even if its row is gone. What is left of a lost run is found by it.
  `
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    project TEXT NOT NULL,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    folder TEXT NOT NULL,
    branch TEXT,
    commitHash TEXT,
    requester TEXT,
    kind TEXT NOT NULL,
    work REAL,
    hold INTEGER NOT NULL,
    pid INTEGER NOT NULL,
    processStarted TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'passed', 'failed', 'stopped', 'lost')),
    askedAt INTEGER NOT NULL,
    startedAt INTEGER,
    endedAt INTEGER,
    movedToFrontAt INTEGER,
    reservedAt INTEGER,
    passed INTEGER NOT NULL DEFAULT 0,
    exitCode INTEGER,
    processorSeconds REAL,
    peakMemoryGiB REAL,
    expectedProcessors REAL NOT NULL,
    expectedMemoryGiB REAL NOT NULL,
    expectedMs REAL NOT NULL
  );
  CREATE INDEX runsNow ON runs (state) WHERE state IN ('waiting', 'running');
  CREATE INDEX runsOfSort ON runs (project, name, id);

  CREATE TABLE samples (
    run INTEGER NOT NULL,
    at INTEGER NOT NULL,
    processors REAL NOT NULL,
    memoryGiB REAL NOT NULL,
    PRIMARY KEY (run, at)
  ) WITHOUT ROWID;
  CREATE INDEX samplesByTime ON samples (at);

  CREATE TABLE computer (
    at INTEGER PRIMARY KEY,
    processors REAL NOT NULL,
    memoryGiB REAL NOT NULL,
    freeMemoryGiB REAL NOT NULL,
    running INTEGER NOT NULL,
    waiting INTEGER NOT NULL
  );
  `,
  "ALTER TABLE runs ADD COLUMN slept INTEGER NOT NULL DEFAULT 0",
];

export type RunState = "waiting" | "running" | "passed" | "failed" | "stopped" | "lost";

export interface RunRow {
  id: RunId;
  /** Made by the runner: it knows its run again by it. */
  key: string;
  project: string;
  name: string;
  /** JSON of its words. */
  command: string;
  folder: string;
  branch: string | null;
  commitHash: string | null;
  requester: string | null;
  kind: Kind;
  work: number | null;
  /** 1 if it is a `hold`. */
  hold: number;
  /** Of the runner. */
  pid: number;
  processStarted: string;
  state: RunState;
  askedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  movedToFrontAt: number | null;
  reservedAt: number | null;
  /** 1 if it went before a run that had the reservation. */
  passed: number;
  exitCode: number | null;
  processorSeconds: number | null;
  peakMemoryGiB: number | null;
  expectedProcessors: number;
  expectedMemoryGiB: number;
  expectedMs: number;
  /** 1 if the computer slept while it ran. */
  slept: number;
}

export interface NewRun {
  /** Null for the next free number. */
  id: RunId | null;
  key: string;
  request: TurnRequest;
  process: ProcessId;
  askedAt: number;
  /** Null if it waits. */
  startedAt: number | null;
  expected: Cost;
}

/** Runs of the same sort are expected to cost the same. */
export type Sort = Pick<RunRow, "project" | "name">;

export interface EndedSort extends Sort {
  /** All that started and ended. */
  runs: number;
  failed: number;
  /** Each a `hold` that did nothing, so it doesn't count for what the sort costs. */
  letGo: number;
  /** When the last one ended. */
  lastAt: number;
}

export type EndedRun = RunRow & { startedAt: number; endedAt: number };

/**
 * A `hold` that let go at once did nothing, and one whose caller was killed then looks the same. So one tells something
 * only if it took 10 s, or 10 s of one processor. Letting go takes a script far less of both.
 */
const didSomething = "(NOT hold OR endedAt - startedAt >= 10000 OR ifnull(processorSeconds, 0) >= 10)";

/** What a run has to be to tell something. One from before anything was measured has no numbers, and isn't zero. */
const telling = {
  /** However it ended, it needed at least that much. 0 is one that was over before the first look. */
  memory: `peakMemoryGiB > 0 AND ${didSomething}`,
  /** Not one that somebody stopped, maybe while it still began, nor one whose end nobody saw. */
  processors: `processorSeconds IS NOT NULL AND state IN ('passed', 'failed') AND ${didSomething}`,
  /** Not a `hold`: nobody knows whether its work was done. */
  allOfPassed: "state = 'passed' AND NOT hold AND peakMemoryGiB > 0 AND processorSeconds IS NOT NULL",
  time: "state = 'passed' AND NOT hold AND work IS NULL",
  timeOfHold: `state = 'passed' AND hold AND ${didSomething}`,
  timeOfWork: "state = 'passed' AND work > 0",
  waiting: "TRUE",
};

/** These say something about how long a run took, which nobody knows if the computer slept meanwhile. */
const byTime: readonly (keyof typeof telling)[] = ["processors", "allOfPassed", "time", "timeOfHold", "timeOfWork"];
const conditionOf = (which: Telling, knowsSleep = true) => `${telling[which]} ${knowsSleep && byTime.includes(which) ? "AND NOT slept" : ""}`;

export type Telling = keyof typeof telling;
const tellings = Object.keys(telling) as Telling[];
/** All of them for one run as one number, a bit for each. */
const allTellings = tellings.map((which, i) => `(ifnull(${conditionOf(which)}, 0) << ${i})`).join(" | ");

/** Whether a run is one of those that `lastOf` would give. */
export const tells = ({ telling }: Pick<PastRun, "telling">, which: Telling): boolean => (telling & (1 << tellings.indexOf(which))) !== 0;

/** More of a name is never looked at: two that differ only behind it count as the same in the history. */
const mostOfName = 300;
const named = (column: "project" | "name" | "requester") => `substr(${column}, 1, ${mostOfName})`;

/** Which runs of the past. Null takes them all. */
export interface PastFilter {
  /** Those that ended from then on. */
  since: number | null;
  project: string | null;
  name: string | null;
  requester: string | null;
}

/** A run that is over, with what is needed to count it. */
export interface PastRun
  extends Pick<
    RunRow,
    | "id" | "project" | "name" | "state" | "work" | "askedAt" | "startedAt"
    | "processorSeconds" | "peakMemoryGiB" | "expectedProcessors" | "expectedMemoryGiB" | "expectedMs" | "slept"
  > {
  endedAt: number;
  /** 1 if it is a `hold` that did nothing. */
  letGo: number;
  /** See `tells`. */
  telling: number;
}

/** The whole computer at one moment. */
export interface ComputerUse {
  /** Logical processors in use by all programs, on average since the last time. */
  processors: number;
  /** Physical memory in use by all programs, without what the system can take back. */
  memoryGiB: number;
  /** As the scheduler counts it. On Windows it may be less than what isn't in use. */
  freeMemoryGiB: number;
  running: number;
  waiting: number;
}

const day = 24 * 60 * 60 * 1000;
const keepMeasuresMs = 30 * day;

export class Store {
  readonly #database: Database;
  /** A reader may find the schema from before that was written down. */
  #knowsSleep = true;

  /**
   * In a new database the runs are numbered from above `usedIds`. `read` changes nothing, not even an older schema,
   * as the service that made it may still run.
   */
  constructor(path: string, usedIds: RunId = 0, access: "write" | "read" = "write") {
    const isReader = access === "read";
    this.#database = new Database(path, isReader ? { readonly: true, strict: true } : { create: true, strict: true });
    try {
      this.#database.run("PRAGMA busy_timeout = 2000");
      if (isReader) {
        this.#knowsSleep = this.#version(path) >= 2;
        return;
      }
      // Before anything else is written: a newer one stays as it is.
      this.#migrate(path, usedIds);
      this.#database.run("PRAGMA journal_mode = WAL");
      this.#database.run("PRAGMA synchronous = NORMAL");
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  /** Throws if a newer kirokiu made it. */
  #version(path: string): number {
    const { user_version: version } = this.#database.query("PRAGMA user_version").get() as { user_version: number };
    if (version > migrations.length) {
      throw new KirokiuError(
        `${path} was made by a newer kirokiu (its schema is ${version}, and this one knows ${migrations.length}). ` +
          "Nothing was changed. Update kirokiu.",
      );
    }
    return version;
  }

  #migrate(path: string, usedIds: RunId): void {
    const version = this.#version(path);
    for (const [i, migration] of migrations.entries()) {
      if (i < version) continue;
      this.together(() => {
        this.#database.run(migration);
        this.#database.run(`PRAGMA user_version = ${i + 1}`);
        if (i === 0) this.#database.query("INSERT INTO sqlite_sequence (name, seq) VALUES ('runs', ?)").run(usedIds);
      });
    }
  }

  /** All of it is written, or nothing. */
  together(write: () => void): void {
    this.#database.transaction(write).immediate();
  }

  /** Those that wait or run. */
  current(): RunRow[] {
    return this.#database.query("SELECT * FROM runs WHERE state IN ('waiting', 'running') ORDER BY id").all() as RunRow[];
  }

  find(key: string): RunRow | null {
    return this.#database.query("SELECT * FROM runs WHERE key = ?").get(key) as RunRow | null;
  }

  get(id: RunId): RunRow | null {
    return this.#database.query("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | null;
  }

  add(run: NewRun): RunRow {
    const taken = run.id !== null && this.#database.query("SELECT 1 FROM runs WHERE id = ?").get(run.id) !== null;
    const { request, expected } = run;
    const values = {
      id: taken ? null : run.id,
      key: run.key,
      project: request.project,
      name: request.name,
      command: JSON.stringify(request.command),
      folder: request.folder,
      branch: request.branch,
      commitHash: request.commit,
      requester: request.requester,
      kind: request.kind,
      work: request.work,
      hold: request.hold ? 1 : 0,
      pid: run.process.pid,
      processStarted: run.process.started,
      state: run.startedAt === null ? "waiting" : "running",
      askedAt: run.askedAt,
      startedAt: run.startedAt,
      expectedProcessors: expected.processors,
      expectedMemoryGiB: expected.memoryGiB,
      expectedMs: expected.ms,
    };
    const names = Object.keys(values);
    return this.#database
      .query(`INSERT INTO runs (${names.join(", ")}) VALUES (${names.map((name) => `$${name}`).join(", ")}) RETURNING *`)
      .get(values) as RunRow;
  }

  update(id: RunId, changes: Partial<Omit<RunRow, "id">>): void {
    const set = Object.keys(changes).map((name) => `${name} = $${name}`);
    this.#database.query(`UPDATE runs SET ${set.join(", ")} WHERE id = $id`).run({ ...changes, id });
  }

  /** The last runs of a sort that ended and tell something, the last one first. */
  lastOf({ project, name }: Sort, which: Telling, most: number): EndedRun[] {
    return this.#database
      .query(
        `SELECT * FROM runs WHERE project = ? AND name = ? AND startedAt IS NOT NULL AND endedAt IS NOT NULL
         AND ${conditionOf(which, this.#knowsSleep)} ORDER BY id DESC LIMIT ?`,
      )
      .all(project, name, most) as EndedRun[];
  }

  /** Every sort that has ended runs, the one that ran last first. */
  sorts(name: string | null): EndedSort[] {
    return this.#database
      .query(
        `SELECT project, name, count(*) AS runs, sum(state = 'failed') AS failed,
         sum(NOT ${didSomething}) AS letGo, max(endedAt) AS lastAt FROM runs
         WHERE startedAt IS NOT NULL AND endedAt IS NOT NULL AND name = ifnull(?, name)
         GROUP BY project, name ORDER BY lastAt DESC`,
      )
      .all(name) as EndedSort[];
  }

  /** The highest number that a run has, or 0. */
  lastId(): RunId {
    return (this.#database.query("SELECT ifnull(max(id), 0) AS id FROM runs").get() as { id: RunId }).id;
  }

  /**
   * Those with these numbers that are over, the last one first. The whole past is read in many such pieces: each is
   * short, as nothing else goes on in the service meanwhile.
   */
  past(from: RunId, to: RunId, { since, project, name, requester }: PastFilter): PastRun[] {
    return this.#database
      .query(
        `SELECT id, ${named("project")} AS project, ${named("name")} AS name, state, work, askedAt, startedAt, endedAt,
         processorSeconds, peakMemoryGiB, expectedProcessors, expectedMemoryGiB, expectedMs, slept,
         ifnull(NOT ${didSomething}, 0) AS letGo, ${allTellings} AS telling FROM runs
         WHERE id BETWEEN $from AND $to AND endedAt >= ifnull($since, endedAt)
         AND ($project IS NULL OR ${named("project")} = $project) AND ($name IS NULL OR ${named("name")} = $name)
         AND ($requester IS NULL OR ${named("requester")} = $requester) ORDER BY id DESC`,
      )
      .all({ from, to, since, project, name, requester }) as PastRun[];
  }

  /** For which projects the runs with these numbers were, and who asked. */
  namesOf(from: RunId, to: RunId): { project: string; requester: string | null }[] {
    return this.#database
      .query(`SELECT DISTINCT ${named("project")} AS project, ${named("requester")} AS requester FROM runs WHERE id BETWEEN ? AND ?`)
      .all(from, to) as { project: string; requester: string | null }[];
  }

  addComputer(at: number, { processors, memoryGiB, freeMemoryGiB, running, waiting }: ComputerUse): void {
    this.#database
      .query("INSERT OR REPLACE INTO computer VALUES (?, ?, ?, ?, ?, ?)")
      .run(at, processors, memoryGiB, freeMemoryGiB, running, waiting);
  }

  /** What `addComputer` wrote from then on, the first one first. */
  computer(since: number): ({ at: number } & ComputerUse)[] {
    return this.#database.query("SELECT * FROM computer WHERE at >= ? ORDER BY at").all(since) as ({ at: number } & ComputerUse)[];
  }

  addSample(run: RunId, at: number, { processors, memoryGiB }: Use): void {
    this.#database.query("INSERT OR REPLACE INTO samples VALUES (?, ?, ?, ?)").run(run, at, processors, memoryGiB);
  }

  /** Runs are kept for ever, and what was measured for 30 days. */
  removeOld(now: number): void {
    this.#database.query("DELETE FROM samples WHERE at < ?").run(now - keepMeasuresMs);
    this.#database.query("DELETE FROM computer WHERE at < ?").run(now - keepMeasuresMs);
  }

  close(): void {
    this.#database.close();
  }
}
