// Reads the log of a run while it is written, as bytes: it may hold anything.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const chunkBytes = 1024 * 1024;
const newline = 10;

export class LogReader {
  #file: number | null = null;
  /** Where the next piece begins. */
  #at = 0;

  constructor(private readonly path: string) {}

  /** False if there is none, or not yet. */
  open(): boolean {
    if (this.#file !== null) return true;
    try {
      this.#file = openSync(this.path, "r");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  /** How many bytes are still to be read. */
  get behind(): number {
    return fstatSync(this.#file!).size - this.#at;
  }

  /** What was added, or null if there is nothing new. */
  read(most = chunkBytes): Uint8Array | null {
    const piece = this.#readAt(this.#at, most);
    this.#at += piece.length;
    return piece.length > 0 ? piece : null;
  }

  /**
   * Goes to the last lines, or to the last `mostBytes` if they are longer, and returns whether they are. It reads from
   * the end, so a log of 50 MB takes no longer than a small one. A last line without an end counts too.
   */
  skipToLast(lines: number, mostBytes: number): boolean {
    const end = fstatSync(this.#file!).size;
    const from = Math.max(0, end - mostBytes);
    const tail = this.#readAt(from, end - from);
    let begin = tail.length;
    // The end of the last line begins no other one.
    if (tail[begin - 1] === newline) begin--;
    for (let left = lines; left > 0 && begin >= 0; left--) begin = begin === 0 ? -1 : tail.lastIndexOf(newline, begin - 1);
    const isCut = begin < 0 && from > 0;
    begin++;
    // Not in the middle of a letter. In UTF-8 the bytes that go on with one begin with 10.
    if (isCut) for (let i = 0; i < 3 && (tail[begin]! & 0xc0) === 0x80; i++) begin++;
    this.#at = from + begin;
    return isCut;
  }

  close(): void {
    if (this.#file !== null) closeSync(this.#file);
    this.#file = null;
  }

  #readAt(from: number, most: number): Uint8Array {
    const bytes = new Uint8Array(most);
    let length = 0;
    while (length < most) {
      const count = readSync(this.#file!, bytes, length, most - length, from + length);
      if (count === 0) break;
      length += count;
    }
    return bytes.subarray(0, length);
  }
}
