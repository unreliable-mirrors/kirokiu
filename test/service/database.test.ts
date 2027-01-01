import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../src/service/database.ts";
import { openLog } from "../../src/service/log.ts";
import { highestLogged, removeOldLogs } from "../../src/service/run-logs.ts";
import { request } from "./request.ts";

const folder = mkdtempSync(join(tmpdir(), "kirokiu-database-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const day = 24 * 60 * 60 * 1000;
const newRun = (key: string, id: number | null = null) => ({
  id,
  key,
  request: request(),
  process: { pid: 1, started: "then" },
  askedAt: 1,
  startedAt: null,
  expected: { processors: 4, memoryGiB: 6, ms: 600_000 },
});

test("what is written is there after opening it again", () => {
  const path = join(folder, "again.db");
  const first = new Store(path);
  const row = first.add(newRun("a"));
  first.update(row.id, { state: "running", startedAt: 5, passed: 1, reservedAt: 4, movedToFrontAt: 3 });
  first.close();
  const again = new Store(path);
  expect(again.current()).toEqual([
    { ...row, state: "running", startedAt: 5, passed: 1, reservedAt: 4, movedToFrontAt: 3 },
  ]);
  again.close();
});

test("the database of a newer kirokiu is refused with a clear message, and stays as it is", () => {
  const path = join(folder, "newer.db");
  const database = new Database(path);
  database.run("CREATE TABLE runs (something)");
  database.run("PRAGMA user_version = 99");
  database.close();
  const before = readFileSync(path);
  expect(() => new Store(path)).toThrow("was made by a newer kirokiu (its schema is 99");
  expect(readFileSync(path).equals(before)).toBe(true);
  expect(readdirSync(folder).filter((file) => file.startsWith("newer"))).toEqual(["newer.db"]);
});

test("a number is never used again: not after its row is gone, and not by a new database beside older logs", () => {
  const path = join(folder, "numbers.db");
  const store = new Store(path);
  store.add(newRun("a"));
  store.add(newRun("b", 7));
  store.close();
  const database = new Database(path);
  database.run("DELETE FROM runs");
  database.close();
  const again = new Store(path);
  expect(again.add(newRun("c")).id).toBe(8);
  // The number that a runner says it has belongs to another run by now.
  expect(again.add(newRun("d", 8)).id).toBe(9);
  again.close();

  const logs = join(folder, "older logs");
  mkdirSync(logs);
  for (const file of ["9.log", "41.log", "notes.txt", "500.log.bak"]) writeFileSync(join(logs, file), "");
  const fresh = new Store(":memory:", highestLogged(logs));
  expect(fresh.add(newRun("e")).id).toBe(42);
  fresh.close();
});

test("measures are removed after 30 days, and runs never", () => {
  const path = join(folder, "old.db");
  const store = new Store(path);
  const now = 100 * day;
  const use = { processors: 1, memoryGiB: 1, processorSeconds: 1 };
  const { id } = store.add(newRun("a"));
  for (const age of [31, 29]) store.addSample(id, now - age * day, use);
  const database = new Database(path);
  for (const age of [31, 29]) database.run("INSERT INTO computer VALUES (?, 1, 1, 1, 0, 0)", [now - age * day]);
  store.removeOld(now);
  for (const table of ["samples", "computer"]) {
    expect(database.query(`SELECT at FROM ${table}`).all()).toEqual([{ at: now - 29 * day }]);
  }
  expect(store.find("a")).not.toBeNull();
  database.close();
  store.close();
});

test("logs of runs are removed after as many days as the settings say, but not of a run that goes on", () => {
  const logs = join(folder, "logs");
  mkdirSync(logs);
  const now = Date.now();
  for (const [file, age] of [["1.log", 15], ["2.log", 13], ["3.log", 15], ["mine.txt", 99]] as const) {
    writeFileSync(join(logs, file), "");
    utimesSync(join(logs, file), new Date(), new Date(now - age * day));
  }
  removeOldLogs(logs, 14, now, new Set([3]));
  expect(readdirSync(logs).sort()).toEqual(["2.log", "3.log", "mine.txt"]);
});

test("the service's log never takes more than twice its limit, and keeps the newest", () => {
  const path = join(folder, "service.log");
  const log = openLog(path, 2_000);
  for (let i = 0; i < 500; i++) log(`line ${i}`);
  expect(statSync(path).size + statSync(`${path}.1`).size).toBeLessThan(2 * 2_200);
  expect(readFileSync(path, "utf8")).toEndWith("line 499\n");
});

test("a database from before sleep was written down: stats read it as it is, and the service takes it further", () => {
  const path = join(folder, "older.db");
  const first = new Store(path);
  const { id } = first.add(newRun("a"));
  first.update(id, { state: "passed", startedAt: 1, endedAt: 2 });
  first.close();
  const database = new Database(path);
  database.run("ALTER TABLE runs DROP COLUMN slept");
  database.run("PRAGMA user_version = 1");
  database.close();
  const sort = { project: request().project, name: request().name };
  const reader = new Store(path, 0, "read");
  expect(reader.lastOf(sort, "time", 10)).toHaveLength(1);
  reader.close();
  const writer = new Store(path);
  expect(writer.lastOf(sort, "time", 10)).toMatchObject([{ id, slept: 0 }]);
  writer.close();
});
