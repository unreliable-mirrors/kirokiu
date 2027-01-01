import { readMemory } from "../platform/memory.ts";
import { ProcessorMeter } from "../platform/processors.ts";
import type { ComputerUse, Store } from "./database.ts";

/** 180 points in a chart of 30 minutes, and about 10 MB for the 30 days that they are kept. */
const everyMs = 10_000;

/**
 * Writes down how busy the whole computer is, whoever uses it. Call the result as often as you like: it returns what
 * it has written, or null if it isn't time yet.
 */
export function makeRecorder(store: Store, count: () => { running: number; waiting: number }): () => ComputerUse | null {
  const processors = new ProcessorMeter();
  let writtenAt = -Infinity;
  return () => {
    if (performance.now() - writtenAt < everyMs) return null;
    writtenAt = performance.now();
    const { freeGiB, inUseGiB } = readMemory();
    const use = { processors: processors.read(), memoryGiB: inUseGiB, freeMemoryGiB: freeGiB, ...count() };
    store.addComputer(Date.now(), use);
    return use;
  };
}
