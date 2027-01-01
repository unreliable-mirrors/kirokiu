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
  expected?: { processors: number; memoryGiB: number; ms: number };
}

let at = 1_700_000_000_000;

export function addPast(store: Store, past: Past = {}): RunRow {
  const { name = "test", project = "a game", state = "passed", minutes = 10, processors = 2, memoryGiB = 3 } = past;
  const { work = null, hold = false, waitedMinutes = 1, expected = { processors: 4, memoryGiB: 6, ms: 10 * minute } } = past;
  at += 1000 * minute;
  const startedAt = at + waitedMinutes * minute;
  const row = store.add({
    id: null,
    key: crypto.randomUUID(),
    request: request({ name, project, work, hold }),
    process: { pid: 1, started: "then" },
    askedAt: at,
    startedAt,
    expected,
  });
  store.update(row.id, {
    state,
    endedAt: startedAt + minutes * minute,
    processorSeconds: processors === null ? null : processors * minutes * 60,
    peakMemoryGiB: memoryGiB,
  });
  return row;
}
