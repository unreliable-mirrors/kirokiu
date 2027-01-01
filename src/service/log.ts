import { appendFileSync, renameSync, statSync } from "node:fs";

/** With the older part beside it, a log takes up to twice as much. */
const maxBytes = 1024 * 1024;

export type Log = (message: string) => void;

/**
 * Writes to a file that can't grow without limit. It never fails: a full disk must not end the service.
 * Nothing that a command could hold as a secret goes in here: no command lines, and never the token.
 */
export function openLog(path: string, limit = maxBytes): Log {
  return (message) => {
    try {
      const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      if (size >= limit) renameSync(path, `${path}.1`);
      appendFileSync(path, `${new Date().toISOString()} ${process.pid} ${message.slice(0, 10_000)}\n`, { mode: 0o600 });
    } catch {}
  };
}

/** An error with where it happened. */
export const explain = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error));
