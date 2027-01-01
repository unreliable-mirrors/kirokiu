// The older queue's rules, as its scripts have them, on a folder that the test gives. It is written from "The old lock
// files" in the architecture and shares no code with `src/service/bridge.ts`, or a mistake there would be here too.

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Kind } from "../../src/scheduler/types.ts";

/** What `fast.ts` reads. */
export const bridgeFile = (home: string) => join(home, "bridge.json");

interface File {
  pid: number | null;
  label: string;
  text: string;
}

export class OlderQueue {
  constructor(
    readonly folder: string,
    readonly places: number,
    private readonly now: () => number = Date.now,
    private readonly lives: (pid: number) => boolean = hasProcess,
  ) {
    mkdirSync(folder, { recursive: true });
  }

  /** One look of a run that waits. Returns whether it may start. */
  look(pid: number, kind: Kind, label = "older"): boolean {
    if (kind === "alone") {
      // Without `wants-all.lock` it may still have all places, if it is asked again after it started.
      if (!this.#take("wants-all", pid, label)) return false;
      for (let i = 1; i <= this.places; i++) if (!this.#take(`slot-${i}`, pid, label)) return false;
      this.#delete("wants-all");
      return true;
    }
    for (let i = 1; i <= (kind === "long" ? 1 : this.places); i++) {
      const wantsAll = this.#owner("wants-all");
      if (wantsAll !== null && wantsAll !== pid) {
        const first = this.#owner("slot-1");
        const isLong = typeof first === "number" && first !== wantsAll;
        if (i === 1 || !isLong) continue;
      }
      if (this.#take(`slot-${i}`, pid, label)) return true;
    }
    return false;
  }

  /** Its end, or that it gives up. */
  end(pid: number): void {
    for (const name of this.names) if (this.read(name)?.pid === pid) this.#delete(name);
  }

  get names(): string[] {
    return ["wants-all", ...Array.from({ length: this.places }, (_, i) => `slot-${i + 1}`)];
  }

  path(name: string): string {
    return join(this.folder, `${name}.lock`);
  }

  read(name: string): File | null {
    try {
      const text = readFileSync(this.path(name), "utf8");
      const [first = "", label = ""] = text.split("\n");
      return { pid: Number.parseInt(first) || null, label, text };
    } catch {
      return null;
    }
  }

  write(name: string, text: string): void {
    writeFileSync(this.path(name), text);
  }

  /** The process ids in the places, in their order. */
  slots(): (number | null)[] {
    return this.names.slice(1).map((name) => this.read(name)?.pid ?? null);
  }

  /** Who has it, or null if it is free. Taken by one that is just writing counts too. */
  #owner(name: string): number | "writing" | null {
    const file = this.read(name);
    if (!file) return null;
    if (file.pid !== null) return this.lives(file.pid) ? file.pid : null;
    return this.#isOld(name) ? null : "writing";
  }

  #isOld(name: string): boolean {
    try {
      return this.now() - statSync(this.path(name)).mtimeMs > 10_000;
    } catch {
      return false;
    }
  }

  #take(name: string, pid: number, label: string): boolean {
    const before = this.read(name);
    if (before?.pid === pid) return true;
    if (before) {
      if (this.#owner(name) !== null) return false;
      if (this.read(name)?.text !== before.text) return false;
      this.#delete(name);
    }
    try {
      writeFileSync(this.path(name), `${pid}\n${label}\n`, { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }

  #delete(name: string): void {
    try {
      rmSync(this.path(name), { force: true });
    } catch {
      // Windows, while somebody reads it. The dead one's file is free anyway.
    }
  }
}

function hasProcess(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
