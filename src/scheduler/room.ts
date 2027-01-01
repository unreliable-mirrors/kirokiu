import type { Config } from "../config.ts";
import type { Computer, Cost, Kind, Reason, RunId } from "./types.ts";

export type Settings = Pick<Config, "memoryToSpareGiB" | "ordinaryPlace">;

/** A run that has its part of the computer. */
export interface Occupant {
  id: RunId;
  kind: Kind;
  processors: number;
  /** What is free again once it has ended. */
  memoryGiB: number;
  endsAt: number;
  /** When it started, if it passed a run with a reservation. */
  passedAt: number | null;
}

/** Sums of fractions are a little off. */
const tiny = 1e-6;

/** What is promised of the computer, and what is left. */
export class Room {
  /** The first to end is the first. */
  readonly occupants: Occupant[] = [];
  #processorsLeft: number;
  #memoryLeft: number;
  #long = 0;
  #alone = 0;
  /** What would be left if only the long ones ran. */
  #processorsBesideLong: number;
  #memoryBesideLong: number;

  constructor(
    private readonly computer: Computer,
    private readonly settings: Settings,
  ) {
    this.#processorsLeft = this.#processorsBesideLong = computer.processors;
    this.#memoryLeft = this.#memoryBesideLong = computer.freeMemoryGiB - settings.memoryToSpareGiB;
  }

  /** `memoryInUse` is the part of its memory that is already missing from what is free. */
  add(occupant: Occupant, memoryInUse = 0): void {
    let at = this.occupants.length;
    while (at > 0 && this.occupants[at - 1]!.endsAt > occupant.endsAt) at--;
    this.occupants.splice(at, 0, occupant);

    this.#processorsLeft -= occupant.processors;
    this.#memoryLeft -= occupant.memoryGiB - memoryInUse;
    if (occupant.kind === "alone") this.#alone++;
    if (occupant.kind === "long") {
      this.#long++;
      this.#processorsBesideLong -= occupant.processors;
      this.#memoryBesideLong -= occupant.memoryGiB - memoryInUse;
    } else {
      this.#memoryBesideLong += memoryInUse;
    }
  }

  removeFirst(): Occupant {
    const occupant = this.occupants.shift()!;
    this.#giveBack(occupant);
    return occupant;
  }

  /** The same room as if some had never started. */
  without(left: (occupant: Occupant) => boolean): Room {
    const room = new Room(this.computer, this.settings);
    room.occupants.push(...this.occupants);
    room.#processorsLeft = this.#processorsLeft;
    room.#memoryLeft = this.#memoryLeft;
    room.#long = this.#long;
    room.#alone = this.#alone;
    room.#processorsBesideLong = this.#processorsBesideLong;
    room.#memoryBesideLong = this.#memoryBesideLong;
    for (const occupant of this.occupants) {
      if (!left(occupant)) continue;
      room.occupants.splice(room.occupants.indexOf(occupant), 1);
      room.#giveBack(occupant);
    }
    return room;
  }

  #giveBack(occupant: Occupant): void {
    this.#processorsLeft += occupant.processors;
    this.#memoryLeft += occupant.memoryGiB;
    if (occupant.kind === "alone") this.#alone--;
    if (occupant.kind !== "long") return;
    this.#long--;
    this.#processorsBesideLong += occupant.processors;
    this.#memoryBesideLong += occupant.memoryGiB;
  }

  fits(kind: Kind, cost: Cost): boolean {
    // However much it asks for: otherwise it would wait for ever on a small computer.
    if (this.occupants.length === 0) return true;
    if (this.#alone > 0 || kind === "alone") return false;
    return this.#hasProcessors(cost) && this.#hasMemory(cost) && (kind !== "long" || this.#leavesPlace(cost));
  }

  /** Everything that keeps a run from starting in this room. Empty if it fits. */
  lacks(kind: Kind, cost: Cost): Reason[] {
    if (this.fits(kind, cost)) return [];
    const alone = this.occupants.find((occupant) => occupant.kind === "alone");
    if (alone) return [{ type: "alone-runs", run: alone.id }];
    if (kind === "alone") return [{ type: "wants-alone", running: this.occupants.length }];

    const reasons: Reason[] = [];
    if (!this.#hasProcessors(cost)) {
      reasons.push({ type: "processors", needs: cost.processors, left: Math.max(0, this.#processorsLeft) });
    }
    if (!this.#hasMemory(cost)) {
      reasons.push({ type: "memory", needsGiB: cost.memoryGiB, leftGiB: Math.max(0, this.#memoryLeft) });
    }
    if (kind === "long" && !this.#leavesPlace(cost)) reasons.push({ type: "long-room" });
    return reasons;
  }

  #hasProcessors(cost: Cost): boolean {
    return cost.processors <= this.#processorsLeft + tiny;
  }

  #hasMemory(cost: Cost): boolean {
    return cost.memoryGiB <= this.#memoryLeft + tiny;
  }

  /** Whether an ordinary one still fits beside this one and all other long ones. */
  #leavesPlace(cost: Cost): boolean {
    if (this.#long === 0) return true;
    const { processors, memoryGiB } = this.settings.ordinaryPlace;
    return (
      cost.processors + processors <= this.#processorsBesideLong + tiny &&
      cost.memoryGiB + memoryGiB <= this.#memoryBesideLong + tiny
    );
  }
}
