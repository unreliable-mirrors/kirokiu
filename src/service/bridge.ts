// The bridge to the older queue: kirokiu takes its lock files too, so that projects that haven't moved stay safe beside
// those that have. The rules are in the architecture under "The old lock files", and the older scripts can't be changed.
//
// - A file belongs to the run whose runner's process id is in it. Nothing else is kept, so a service that starts again
//   knows its files at once, and one that isn't there leaves nothing behind: the file of a dead process is free.
// - A file is taken before its turn is written down, and a turn before its runner hears of it.
// - A dead one's file is deleted now, and its place is taken a moment later. Somebody else who saw the same dead file
//   may be just about to delete it, and would delete ours.
// - Nothing here throws. See `#fails` for what happens when the files can't be used.

import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "../config.ts";
import type { ProcessId } from "../platform/process.ts";
import type { Decision, Kind, Places, RunId, RunningRun, Start } from "../scheduler/types.ts";
import type { OlderQueue } from "./protocol.ts";

export interface BridgeSettings {
  folder: string;
  places: number;
}

/** What one place stands for, by the older rule. */
const olderPlace = { processors: 4, memoryGiB: 6 };
/** Nobody knows how long the others take, so they count as a run that isn't known yet. */
const olderMs = 10 * 60 * 1000;

/** One without a process id is just being written, for this long after its last change. */
const writingMs = 10_000;
/** How long a place stays empty after a dead one's file was deleted. */
const settleMs = 1_000;
/** How long the files may be out of order before runs go on without them. */
const patienceMs = 30_000;

/** Where the older queue is for this process. Another one may have another temporary folder, and so another queue. */
export const olderFolder = () => join(tmpdir(), "heavy-test-slots");

/** Where it is for this process, if that isn't the folder of the service. Only the folders around them are looked at. */
export function otherOlderFolder(folder: string): string | null {
  const real = (path: string) => {
    try {
      return realpathSync.native(dirname(path));
    } catch {
      return dirname(path);
    }
  };
  return real(folder) === real(olderFolder()) ? null : olderFolder();
}

/** Where the older queue is, or null if the bridge is off. */
export function usualBridge({ bridge }: Pick<Config, "bridge">): BridgeSettings | null {
  return bridge ? { folder: olderFolder(), places: placesFor(cpus().length, totalmem() / 2 ** 30) } : null;
}

/** The same sum as in the older scripts, as both sides must agree on it. */
export const placesFor = (processors: number, memoryGiB: number) =>
  Math.max(1, Math.floor(Math.min(processors / olderPlace.processors, memoryGiB / olderPlace.memoryGiB)));

export interface BridgeWorld {
  now(): number;
  lives(process: ProcessId): boolean;
  /** Whether no process has this id. */
  isGone(pid: number): boolean;
  log(message: string): void;
}

/** A run of ours that may have files. */
export interface Owner {
  run: RunId;
  kind: Kind;
  process: ProcessId;
  isRunning: boolean;
  label: string;
}

/** What the scheduler has to know of the files. */
export interface Picture {
  places: Places;
  /** Those that have a place by the older way, with made-up numbers below 0. */
  others: RunningRun[];
  /** The place of each running one of ours that has a file. */
  placeOf: ReadonlyMap<RunId, number>;
}

/** What is in a file. */
interface Content {
  /** Null if there is no id in it, or nobody knows. */
  pid: number | null;
  label: string;
  /** Its last change. */
  since: number;
  text: string;
  /** It can't be read, or not be deleted. */
  isBroken?: boolean;
}

/** `wants-all.lock`. The places are 1 and up. */
const wantsAll = 0;

export class Bridge {
  readonly #settings: BridgeSettings;
  readonly #world: BridgeWorld;
  readonly #all: number[];
  /** As it was at the last look, with what was done since. Null if it is free. */
  #files: (Content | null)[] = [];
  #owners: readonly Owner[] = [];
  #ownerByPid = new Map<number, Owner>();
  #clearedAt = new Map<number, number>();
  #trouble: { during: "read" | "write"; why: string; since: number; at: number } | null = null;

  constructor(settings: BridgeSettings, world: BridgeWorld) {
    this.#settings = settings;
    this.#world = world;
    this.#all = Array.from({ length: settings.places }, (_, i) => i + 1);
  }

  /** Reads all files, frees those of the dead, and gives running ones of ours that have no file one, if it can. */
  look(owners: readonly Owner[]): void {
    this.#owners = owners;
    // Should two have the same id, the file belongs to the one that runs.
    const sorted = [...owners].sort((a, b) => Number(a.isRunning) - Number(b.isRunning));
    this.#ownerByPid = new Map(sorted.map((owner) => [owner.process.pid, owner]));

    let isWell = true;
    this.#files = [wantsAll, ...this.#all].map((file) => {
      try {
        return this.#readAndFree(file);
      } catch (error) {
        isWell = false;
        this.#fails("read", error);
        return unknown(this.#world.now(), true);
      }
    });
    if (isWell && this.#trouble?.during === "read") this.#isWellAgain();

    for (const owner of owners) if (owner.isRunning && this.#world.lives(owner.process)) this.#keep(owner);
  }

  /** For the scheduler. It changes with each `take`. */
  picture(): Picture {
    const placeOf = new Map<RunId, number>();
    const others: RunningRun[] = [];
    for (const place of this.#all) {
      const content = this.#files[place];
      if (!content || this.#isIgnored(content)) continue;
      const owner = this.#ownerOf(content);
      if (owner?.isRunning && !placeOf.has(owner.run)) placeOf.set(owner.run, place);
      // What one of ours has that waits is given back, or is its own when it starts.
      if (owner) continue;
      others.push({
        id: -place,
        kind: "ordinary",
        expected: { ...olderPlace, ms: olderMs },
        startedAt: Math.min(content.since, this.#world.now()),
        // What it really uses is missing already from what is free.
        memoryGiB: olderPlace.memoryGiB,
        place,
      });
    }
    const claim = this.#files[wantsAll];
    const isClaimed = claim && !this.#isIgnored(claim) && !this.#ownerOf(claim);
    return {
      others,
      placeOf,
      places: {
        count: this.#settings.places,
        othersWantAll: isClaimed ? { isSecondFree: this.#isFirstOfAnother(claim) } : null,
        trouble: this.#trouble && !this.#goesWithout ? this.#trouble.why : null,
      },
    };
  }

  /**
   * Takes the files for those that the scheduler starts, and returns those that got theirs. If one didn't, somebody
   * was faster: the picture shows it now, and the scheduler has to be asked again. That ends, as each time there is
   * one place less.
   */
  take({ start, waiting }: Decision): Start[] {
    const starting = new Set(start.map(({ run }) => run));
    const gatherer = this.#gatherer(waiting);
    // One that starts before it, as a person moved it to the front, may need what it has.
    const keeper = start.every(({ passed }) => passed) ? gatherer : undefined;
    for (const owner of this.#owners) {
      if (!owner.isRunning && !starting.has(owner.run) && owner !== keeper) this.#giveBack(owner);
    }
    const got = start.filter(({ run, place }) => {
      const owner = this.#byRun(run)!;
      const hasIt = owner.kind === "alone" ? this.#gather(owner) : this.#takePlace(owner, place!);
      if (!hasIt) return false;
      if (owner.kind === "alone") this.#remove(wantsAll, owner);
      owner.isRunning = true;
      return true;
    });
    // After those, as one of them may have `wants-all.lock` until now.
    if (gatherer && got.length === start.length) this.#gather(gatherer);
    return got;
  }

  /** The run has ended or given up, and its runner is still there. If it isn't, its files are those of a dead one. */
  release(process: ProcessId): void {
    if (!this.#world.lives(process)) return;
    for (const file of [wantsAll, ...this.#all]) {
      try {
        const content = this.#read(file);
        if (content?.pid === process.pid) this.#delete(file, content);
      } catch {
        // Its runner is about to end, and then it is free anyway.
      }
    }
  }

  view(): OlderQueue {
    const holders = [...this.#all, wantsAll].flatMap((file) => {
      const content = this.#files[file];
      if (!content || content.pid === null || this.#ownerOf(content)) return [];
      const { pid, label, since } = content;
      return [{ place: file === wantsAll ? null : file, label, pid, since }];
    });
    return {
      folder: this.#settings.folder,
      places: this.#settings.places,
      holders,
      trouble: this.#trouble && { why: this.#trouble.why, goesWithout: this.#goesWithout },
    };
  }

  /**
   * Who has `wants-all.lock` of ours, or should have it: the first that waits, if it wants to be alone. One that can't
   * start however many others end must hold nobody up.
   */
  #gatherer(waiting: Decision["waiting"]): Owner | undefined {
    const [first] = waiting;
    const owner = first && this.#byRun(first.run);
    if (owner?.kind !== "alone") return undefined;
    const why = first!.reasons[0]?.type;
    if (why === "paused") return undefined;
    if (why === "low-memory" && !this.#isAnyoneRunning()) return undefined;
    return owner;
  }

  #isAnyoneRunning(): boolean {
    return this.#owners.some(({ isRunning }) => isRunning) || this.picture().others.length > 0;
  }

  /** All places in order, and keeps what it has. Returns whether it has them all. */
  #gather(owner: Owner): boolean {
    return this.#create(wantsAll, owner) && this.#all.every((place) => this.#create(place, owner));
  }

  #takePlace(owner: Owner, place: number): boolean {
    const own = this.#all.find((file) => this.#files[file]?.pid === owner.process.pid);
    if (own !== undefined && (owner.kind !== "long" || own === 1)) return true;
    if (this.#mayTake(owner, place) && this.#create(place, owner)) return true;
    // So that the scheduler doesn't choose it again before the next look.
    this.#files[place] ??= unknown(this.#world.now());
    return false;
  }

  /** The rules while somebody else has `wants-all.lock`, to the letter. */
  #mayTake(owner: Owner, place: number): boolean {
    const claim = this.#files[wantsAll];
    if (!claim || claim.pid === owner.process.pid || this.#isIgnored(claim)) return true;
    return place > 1 && this.#isFirstOfAnother(claim);
  }

  /** Whether `slot-1.lock` belongs to a living process that isn't the one in `wants-all.lock`. */
  #isFirstOfAnother(claim: Content): boolean {
    const pid = this.#files[1]?.pid ?? null;
    return pid !== null && pid !== claim.pid;
  }

  /** A running one without a file: the bridge was off when it started, or somebody deleted it. */
  #keep(owner: Owner): void {
    if (owner.kind === "alone") {
      this.#remove(wantsAll, owner);
      for (const place of this.#all) if (!this.#files[place] && this.#mayTake(owner, place)) this.#create(place, owner);
      return;
    }
    if (this.#all.some((place) => this.#files[place]?.pid === owner.process.pid)) return;
    const places = owner.kind === "long" ? [1] : this.#all.toReversed();
    const place = places.find((place) => !this.#files[place] && this.#mayTake(owner, place));
    if (place !== undefined) this.#create(place, owner);
  }

  /** Whether the file is its own now, or can't be used and no longer counts. */
  #create(file: number, owner: Owner): boolean {
    const before = this.#files[file];
    if (before) return before.pid === owner.process.pid || this.#isIgnored(before);
    const text = `${owner.process.pid}\n${oneLine(owner.label)}\n`;
    try {
      this.#write(file, text);
      this.#files[file] = this.#read(file) ?? unknown(this.#world.now());
      if (this.#trouble?.during === "write") this.#isWellAgain();
      return this.#files[file]!.text === text;
    } catch (error) {
      this.#files[file] = unknown(this.#world.now());
      // Somebody was faster.
      if (codeOf(error) === "EEXIST") return false;
      this.#fails("write", error);
      if (!this.#goesWithout) return false;
      this.#files[file] = null;
      return true;
    }
  }

  #write(file: number, text: string): void {
    const write = () => writeFileSync(this.#path(file), text, { flag: "wx" });
    try {
      write();
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw error;
      try {
        mkdirSync(this.#settings.folder, { recursive: true });
      } catch (error) {
        // Without its code: a file in the place of the folder isn't somebody who was faster.
        throw new Error((error as Error).message);
      }
      write();
    }
  }

  #giveBack(owner: Owner): void {
    for (const file of [wantsAll, ...this.#all]) this.#remove(file, owner);
  }

  #remove(file: number, owner: Owner): void {
    const content = this.#files[file];
    if (content?.pid !== owner.process.pid || this.#ownerOf(content) !== owner) return;
    try {
      this.#delete(file, content);
      this.#files[file] = null;
    } catch {
      // The next look tries again.
      this.#files[file] = unknown(this.#world.now());
    }
  }

  #readAndFree(file: number): Content | null {
    const content = this.#read(file);
    if (!content) {
      const clearedAt = this.#clearedAt.get(file);
      if (clearedAt !== undefined && Math.abs(this.#world.now() - clearedAt) < settleMs) return unknown(clearedAt);
      this.#clearedAt.delete(file);
      return null;
    }
    const isFree =
      content.pid === null
        ? Math.abs(this.#world.now() - content.since) >= writingMs
        : this.#world.isGone(content.pid);
    if (!isFree) return content;
    if (!this.#delete(file, content)) return this.#read(file) ?? unknown(this.#world.now());
    this.#clearedAt.set(file, this.#world.now());
    return unknown(this.#world.now());
  }

  /** Reads it again just before, and leaves it if it changed: then somebody has just taken it. */
  #delete(file: number, seen: Content): boolean {
    const now = this.#read(file);
    if (!now) return true;
    if (now.text !== seen.text || now.since !== seen.since) return false;
    return deleteOnly(this.#path(file), seen.text);
  }

  #read(file: number): Content | null {
    try {
      const since = statSync(this.#path(file)).mtimeMs;
      const text = readFileSync(this.#path(file), "utf8");
      const [first = "", second = ""] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
      // Some older scripts write more behind the id on the same line. It is theirs all the same.
      const [, id = "0", behind = ""] = /^\s*(\d+)(.*)$/.exec(first) ?? [];
      const pid = Number(id);
      return { pid: pid > 0 && pid < 2 ** 31 ? pid : null, label: oneLine(second || behind), since, text };
    } catch (error) {
      if (codeOf(error) === "ENOENT") return null;
      throw error;
    }
  }

  #ownerOf({ pid }: Content): Owner | undefined {
    const owner = pid === null ? undefined : this.#ownerByPid.get(pid);
    // The id of a runner that is gone may belong to somebody in the older queue by now.
    return owner && this.#world.lives(owner.process) ? owner : undefined;
  }

  #byRun(run: RunId): Owner | undefined {
    return this.#owners.find((owner) => owner.run === run);
  }

  #path(file: number): string {
    return join(this.#settings.folder, file === wantsAll ? "wants-all.lock" : `slot-${file}.lock`);
  }

  /**
   * A file can't be read, written or deleted: no rights, a full disk, or only another program that has it open just
   * now. At first runs wait, and say why. If it stays so they go on without the files, as a queue that stands still
   * for ever is worse than two that don't know of each other for a while. All other rules stay, also how many run at
   * once, and `queue` and `service.log` say it.
   */
  #fails(during: "read" | "write", error: unknown): void {
    const now = this.#world.now();
    const last = this.#trouble;
    const why = (error as Error).message;
    const goesOn = last && (this.#goesWithout || now - last.at < writingMs);
    const before = this.#goesWithout;
    this.#trouble = { during, why, since: goesOn ? last.since : now, at: now };
    if (!goesOn) this.#world.log(`The older queue's files can't be used, so nothing starts for now: ${why}`);
    if (!before && this.#goesWithout) this.#world.log("Runs go on without the older queue's files. It doesn't know of them");
  }

  #isWellAgain(): void {
    this.#trouble = null;
    this.#world.log("The older queue's files can be used again");
  }

  get #goesWithout(): boolean {
    return this.#trouble !== null && this.#trouble.at - this.#trouble.since >= patienceMs;
  }

  #isIgnored({ isBroken }: Content): boolean {
    return isBroken === true && this.#goesWithout;
  }
}

/**
 * Deletes the file if this is in it. Somebody may replace it at any moment, also just after it was read. So it is moved
 * aside first, which only one can do, and if it turns out to be another one it is put back. Returns whether it is gone.
 */
export function deleteOnly(path: string, text: string): boolean {
  const aside = `${path}.${process.pid}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return true;
    throw error;
  }
  try {
    if (readFileSync(aside, "utf8") === text) return true;
    putBack(aside, path);
    return false;
  } finally {
    unlinkSync(aside);
  }
}

/** Never over a file that somebody has made since. */
function putBack(aside: string, path: string): void {
  try {
    // The same file, so that whoever is still writing it goes on in it.
    linkSync(aside, path);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return;
    // A disk without links.
    writeFileSync(path, readFileSync(aside), { flag: "wx" });
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Taken, but nobody knows by whom. */
const unknown = (since: number, isBroken = false): Content => ({ pid: null, label: "", since, text: "", isBroken });

/** Others print it, and we print theirs. */
const oneLine = (text: string) => text.replace(/\p{Cc}/gu, " ").trim().slice(0, 200);
