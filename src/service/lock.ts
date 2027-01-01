import { Database } from "bun:sqlite";
import { join } from "node:path";

/**
 * Makes sure that only one service runs for each home folder. Returns what gives the lock back, or null if another
 * process has it.
 *
 * The port can't do this: another program may have it, and `config.json` may name another one meanwhile. A file with a
 * process id can't either, as it stays behind when its process is killed. So this is the lock of an empty SQLite
 * database, which the system itself frees when the process ends in any way.
 */
export function takeLock(home: string): (() => void) | null {
  const database = new Database(join(home, "service.lock"));
  try {
    database.run("PRAGMA busy_timeout = 0");
    database.run("PRAGMA journal_mode = MEMORY");
    database.run("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();
    if ((error as { code?: string }).code?.startsWith("SQLITE_BUSY")) return null;
    throw error;
  }
  return () => database.close();
}
