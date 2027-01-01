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

const day = 24 * 60 * 60 * 1000;
const keepMeasuresMs = 30 * day;

export class Store {
  readonly #database: Database;

  /** In a new database the runs are numbered from above `usedIds`. */
  constructor(path: string, usedIds: RunId = 0) {
    this.#database = new Database(path, { create: true, strict: true });
    try {
      this.#database.run("PRAGMA busy_timeout = 2000");
      // Before anything else is written: a newer one stays as it is.
      this.#migrate(path, usedIds);
      this.#database.run("PRAGMA journal_mode = WAL");
      this.#database.run("PRAGMA synchronous = NORMAL");
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  #migrate(path: string, usedIds: RunId): void {
    const { user_version: version } = this.#database.query("PRAGMA user_version").get() as { user_version: number };
    if (version > migrations.length) {
      throw new KirokiuError(
        `${path} was made by a newer kirokiu (its schema is ${version}, and this one knows ${migrations.length}). ` +
          "Nothing was changed. Update kirokiu.",
      );
    }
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
