// Runs that ended long ago, written straight into a database.

import type { RunRow, Store } from "../../src/service/database.ts";
import { request } from "./request.ts";

const second = 1000;
const minute = 60 * second;

export interface Past {
  name?: string;
  project?: string;
  state?: RunRow["state"];
  minutes?: number;
  processors?: number | null;
  memoryGiB?: number | null;
  work?: number | null;
  hold?: boolean;
  waitedMinutes?: number;
  requester?: string;
  /** Without it each one is some hours after the one before. */
  endedAt?: number;
  /** It gave up waiting. */
  neverStarted?: boolean;
  slept?: boolean;
  expected?: { processors: number; memoryGiB: number; ms: number };
}

let at = 1_700_000_000_000;

export function addPast(store: Store, past: Past = {}): RunRow {
  const { name = "test", project = "a game", state = "passed", minutes = 10, processors = 2, memoryGiB = 3 } = past;
  const { work = null, hold = false, waitedMinutes = 1, expected = { processors: 4, memoryGiB: 6, ms: 10 * minute } } = past;
  const { requester = null, neverStarted = false, slept = false } = past;
  at += 1000 * minute;
  const ms = neverStarted ? 0 : minutes * minute;
  const startedAt = past.endedAt === undefined ? at + waitedMinutes * minute : past.endedAt - ms;
  const row = store.add({
    id: null,
    key: crypto.randomUUID(),
    request: request({ name, project, work, hold, requester }),
    process: { pid: 1, started: "then" },
    askedAt: startedAt - waitedMinutes * minute,
    startedAt: neverStarted ? null : startedAt,
    expected,
  });
  store.update(row.id, {
    state,
    slept: slept ? 1 : 0,
    endedAt: startedAt + ms,
    processorSeconds: processors === null || neverStarted ? null : processors * minutes * 60,
    peakMemoryGiB: neverStarted ? null : memoryGiB,
  });
  return row;
}
