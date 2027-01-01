// Passes on what the command prints, as it comes, and never holds more than a few chunks: the next one is read only
// once the last one is out. So a slow reader makes the command wait, and not our memory grow.

import { write } from "node:fs";
import type { Chunks } from "../platform/tree.ts";

/** How long it may be silent after the command and its tree are gone. Something may have got away with a pipe of it. */
const silenceMs = 500;

export class Output {
  readonly #keep: (chunk: Uint8Array) => void;
  readonly #streams: Promise<void>[] = [];
  #isWriting = 0;
  #changedAt = 0;

  /** `keep` gets a copy of everything, before it goes on. */
  constructor(keep: (chunk: Uint8Array) => void) {
    this.#keep = keep;
  }

  pass(chunks: Chunks | null, file: 1 | 2): void {
    // One that can't be read any more is over.
    if (chunks) this.#streams.push(this.#pass(chunks, file).catch(() => {}));
  }

  async #pass(chunks: Chunks, file: 1 | 2): Promise<void> {
    for await (const chunk of chunks) {
      this.#keep(chunk);
      this.#isWriting++;
      const isOut = await writeAll(file, chunk);
      this.#isWriting--;
      this.#changedAt = Date.now();
      // Nobody reads it any more. Leaving closes the command's side too, and it gets what it would get in a shell's
      // pipeline: SIGPIPE, or an error when it writes. Most programs end then.
      if (!isOut) return;
    }
  }

  /** Until all is out. Only once the tree has ended: before, a silent command isn't a finished one. */
  async finish(mostMs = Infinity): Promise<void> {
    const beganAt = Date.now();
    this.#changedAt = beganAt;
    let isOver = false;
    void Promise.all(this.#streams).then(() => (isOver = true));
    while (!isOver && Date.now() - beganAt < mostMs) {
      if (this.#isWriting === 0 && Date.now() - this.#changedAt > silenceMs) return;
      await Promise.race([Promise.all(this.#streams), Bun.sleep(50)]);
    }
  }
}

/** False if nobody can take it. */
export async function writeAll(file: number, bytes: Uint8Array): Promise<boolean> {
  for (let done = 0; done < bytes.length; ) {
    try {
      done += await writeSome(file, bytes, done);
    } catch (error) {
      // Somebody who shares it with us has made it one that doesn't wait.
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") return false;
      await Bun.sleep(5);
    }
  }
  return true;
}

/** On a thread of its own, so that a reader who takes his time holds up nothing else here. */
const writeSome = (file: number, bytes: Uint8Array, from: number) =>
  new Promise<number>((resolve, reject) => {
    write(file, bytes, from, bytes.length - from, null, (error, count) => (error ? reject(error) : resolve(count)));
  });
