// The log of a run, `logs/<id>.log`: what the command prints, byte for byte and both outputs together.

import { closeSync, openSync, writeSync } from "node:fs";

const MB = 1024 * 1024;
export const mostLogBytes = 50 * MB;

/** It never throws. A log that can't be written must not stop the run. */
export class RunLog {
  #file: number | null = null;
  #left: number;

  constructor(
    path: string,
    /** Called once, when it can't be written. What was written stays. */
    private readonly onTrouble: (why: string) => void,
    private readonly most = mostLogBytes,
  ) {
    this.#left = most;
    this.#try(() => (this.#file = openSync(path, "w", 0o600)));
  }

  write(chunk: Uint8Array): void {
    const file = this.#file;
    if (file === null) return;
    this.#try(() => {
      const fits = chunk.subarray(0, this.#left);
      writeAll(file, fits);
      this.#left -= fits.length;
      if (fits.length === chunk.length) return;
      writeAll(file, Buffer.from(`\n[kirokiu: the log is cut here, at ${Math.round(this.most / MB)} MB. The run went on.]\n`));
      this.close();
    });
  }

  close(): void {
    const file = this.#file;
    this.#file = null;
    if (file !== null) this.#try(() => closeSync(file));
  }

  #try(act: () => void): void {
    try {
      act();
    } catch (error) {
      this.#file = null;
      this.onTrouble((error as Error).message);
    }
  }
}

function writeAll(file: number, bytes: Uint8Array): void {
  for (let done = 0; done < bytes.length; ) done += writeSync(file, bytes, done);
}
