// What a tree of processes uses on macOS and Linux, where nobody adds it up: each process is looked at, with the time
// of the children that it has waited for, as those are gone. What was tried out, and what it costs: ADR 0006.

import { dlopen, ptr } from "bun:ffi";
import { readdirSync, readFileSync } from "node:fs";
import { belongsTo } from "./leftovers.ts";
import type { Mark } from "./tree-posix.ts";
import { GiB, type TreeUse } from "./tree-use.ts";

interface Member {
  pid: number;
  /** Only to compare, as ids are given again. A later one is greater. */
  started: number;
  /** Its own, and that of the children it has waited for. */
  seconds: number;
}

interface Bytes {
  now: number;
  /** The most that this process alone has had, if the system knows. */
  peak: number;
}

export interface Roots {
  pid: number;
  /** All that are in this process group belong to the tree too. */
  group?: number;
  /** And all that have this mark. Only on Linux: on macOS looking for it costs too much. */
  mark?: Mark | null;
  /** This one doesn't, nor what it started. */
  except?: number;
  /** The time of the first process and of all that were waited for, once it has ended. */
  endedSeconds?: () => number | null;
}

export class ProcessMeter {
  readonly #roots: Roots;
  readonly #since: number;
  /** Those of the last look. One whose parent has ended is known by this. */
  #known = new Map<number, number>();
  #isOver = false;
  #seconds = 0;
  #peak = 0;

  constructor(roots: Roots) {
    this.#roots = roots;
    const root = system().look(roots.pid);
    this.#since = root?.started ?? 0;
    if (root) this.#known.set(root.pid, root.started);
  }

  look(): TreeUse {
    const members = this.#isOver ? [] : system().members(this.#roots, this.#known, this.#since);
    this.#known = new Map(members.map(({ pid, started }) => [pid, started]));
    let seconds = this.#roots.endedSeconds?.() ?? 0;
    let memory = 0;
    for (const member of members) {
      seconds += member.seconds;
      const { now, peak } = system().memory(member.pid);
      memory += now;
      this.#peak = Math.max(this.#peak, peak);
    }
    // One that nobody waited for takes its time with it.
    this.#seconds = Math.max(this.#seconds, seconds);
    this.#peak = Math.max(this.#peak, memory);
    return { processorSeconds: this.#seconds, memoryGiB: memory / GiB, peakMemoryGiB: this.#peak / GiB };
  }

  /** All have ended. From here on their numbers may belong to others. */
  close(): void {
    this.#isOver = true;
  }
}

/** For a process that runs already: what it used before doesn't count. */
export function meterFor(pid: number, except: number): { look(): TreeUse; close(): void } {
  const meter = new ProcessMeter({ pid, except });
  const before = meter.look().processorSeconds;
  return {
    look() {
      const use = meter.look();
      return { ...use, processorSeconds: use.processorSeconds - before };
    },
    close: () => meter.close(),
  };
}

interface System {
  look(pid: number): Member | null;
  members(roots: Roots, known: ReadonlyMap<number, number>, since: number): Member[];
  memory(pid: number): Bytes;
}

let opened: System | undefined;
const system = () => (opened ??= process.platform === "darwin" ? openMac() : linux);

/** Those in `first`, and all that hang from them. */
function withChildren<M extends Member>(first: Iterable<M>, childrenOf: (pid: number) => Iterable<M>, except?: number): Map<number, M> {
  const found = new Map<number, M>();
  const left = [...first];
  for (let member = left.pop(); member; member = left.pop()) {
    if (found.has(member.pid) || member.pid === except) continue;
    found.set(member.pid, member);
    left.push(...childrenOf(member.pid));
  }
  return found;
}

interface LinuxMember extends Member {
  parent: number;
  group: number;
}

/** The same on every Linux that Bun runs on. */
const ticksPerSecond = 100;

const linux: System = {
  look: lookOnLinux,

  members({ group, mark, except }, known, since) {
    const all: LinuxMember[] = [];
    const children = new Map<number, LinuxMember[]>();
    for (const name of readdirSync("/proc")) {
      const pid = Number(name);
      const member = Number.isInteger(pid) ? lookOnLinux(pid) : null;
      if (!member) continue;
      all.push(member);
      const siblings = children.get(member.parent);
      if (siblings) siblings.push(member);
      else children.set(member.parent, [member]);
    }
    const isRoot = ({ pid, started, group: own }: LinuxMember) =>
      known.get(pid) === started || own === group || (mark && started >= since && pid !== process.pid && belongsTo(pid, mark.run, mark.home));
    return [...withChildren(all.filter(isRoot), (pid) => children.get(pid) ?? [], except).values()];
  },

  memory(pid) {
    // The shared part is divided among those that share it. Files that the system can drop again don't count.
    const exact = sumOf(`/proc/${pid}/smaps_rollup`, /^(?:Pss_Anon|Pss_Shmem|SwapPss):\s+(\d+) kB/gm);
    // Another user's, such as after `sudo`, or a kernel from before 2020: then what is shared counts more than once.
    return { now: exact ?? sumOf(`/proc/${pid}/status`, /^(?:RssAnon|RssShmem|VmSwap):\s+(\d+) kB/gm) ?? 0, peak: 0 };
  },
};

function lookOnLinux(pid: number): LinuxMember | null {
  const stat = readText(`/proc/${pid}/stat`);
  if (!stat) return null;
  // The name comes before, in brackets, and may hold anything. One that has ended but wasn't waited for counts too:
  // its time isn't its parent's yet.
  const words = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const number = (i: number) => Number(words[i]);
  return {
    pid,
    started: number(19),
    parent: number(1),
    group: number(2),
    seconds: (number(11) + number(12) + number(13) + number(14)) / ticksPerSecond,
  };
}

/** In bytes, or null if nothing of it is there. */
function sumOf(path: string, lines: RegExp): number | null {
  const found = [...(readText(path)?.matchAll(lines) ?? [])];
  return found.length === 0 ? null : found.reduce((sum, [, kB]) => sum + Number(kB) * 1024, 0);
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "latin1");
  } catch {
    // It has ended, or isn't ours to read.
    return null;
  }
}

function openMac(): System {
  const { symbols } = dlopen("libSystem.B.dylib", {
    proc_listpids: { args: ["u32", "u32", "ptr", "i32"], returns: "i32" },
    proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" },
    mach_timebase_info: { args: ["ptr"], returns: "i32" },
  });
  const timebase = new Uint32Array(2);
  symbols.mach_timebase_info(ptr(timebase));
  const secondsPerTick = timebase[0]! / timebase[1]! / 1e9;
  const [ofGroup, ofParent] = [2, 6];
  const pids = new Int32Array(16 * 1024);
  const usage = new DataView(new ArrayBuffer(296));
  const read = (pid: number) => symbols.proc_pid_rusage(pid, 4, ptr(usage)) === 0;
  const at = (offset: number) => Number(usage.getBigUint64(offset, true));

  const look = (pid: number): Member | null =>
    pid > 0 && read(pid) ? { pid, started: at(80), seconds: (at(16) + at(24) + at(96) + at(104)) * secondsPerTick } : null;
  const list = (type: number, of: number): Member[] => {
    const bytes = symbols.proc_listpids(type, of, ptr(pids), pids.byteLength);
    return [...pids.slice(0, Math.max(0, bytes) / 4)].map(look).filter((member) => member !== null);
  };
  return {
    look,
    members({ group, except }, known) {
      const first = [...known].map(([pid, started]) => ({ member: look(pid), started }));
      const roots = first.flatMap(({ member, started }) => (member?.started === started ? [member] : []));
      if (group !== undefined) roots.push(...list(ofGroup, group));
      return [...withChildren(roots, (pid) => list(ofParent, pid), except).values()];
    },
    memory: (pid) => (read(pid) ? { now: at(72), peak: at(240) } : { now: 0, peak: 0 }),
  };
}
