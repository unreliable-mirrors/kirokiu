import type { Config } from "../config.ts";
import type { Computer, Cost, Kind, Places, Reason, RunId } from "./types.ts";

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
  /** In the older queue. */
  place?: number | null;
  /** Not a run, but the wish of somebody in the older queue to be alone. */
  isClaim?: boolean;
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
  /** In the older queue. */
  readonly #taken = new Set<number>();
  #claims = 0;

  constructor(
    private readonly computer: Computer,
    private readonly settings: Settings,
    private readonly places: Places | null = null,
  ) {
    this.#processorsLeft = this.#processorsBesideLong = computer.processors;
    this.#memoryLeft = this.#memoryBesideLong = computer.freeMemoryGiB - settings.memoryToSpareGiB;
  }

  /** `memoryInUse` is the part of its memory that is already missing from what is free. */
  add(occupant: Occupant, memoryInUse = 0): void {
    let at = this.occupants.length;
    while (at > 0 && this.occupants[at - 1]!.endsAt > occupant.endsAt) at--;
    this.occupants.splice(at, 0, occupant);
    if (occupant.place) this.#taken.add(occupant.place);
    if (occupant.isClaim) this.#claims++;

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
    const room = new Room(this.computer, this.settings, this.places);
    room.occupants.push(...this.occupants);
    room.#processorsLeft = this.#processorsLeft;
    room.#memoryLeft = this.#memoryLeft;
    room.#long = this.#long;
    room.#alone = this.#alone;
    room.#processorsBesideLong = this.#processorsBesideLong;
    room.#memoryBesideLong = this.#memoryBesideLong;
    for (const place of this.#taken) room.#taken.add(place);
    room.#claims = this.#claims;
    for (const occupant of this.occupants) {
      if (!left(occupant)) continue;
      room.occupants.splice(room.occupants.indexOf(occupant), 1);
      room.#giveBack(occupant);
    }
    return room;
  }

  #giveBack(occupant: Occupant): void {
    if (occupant.place) this.#taken.delete(occupant.place);
    if (occupant.isClaim) this.#claims--;
    this.#processorsLeft += occupant.processors;
    this.#memoryLeft += occupant.memoryGiB;
    if (occupant.kind === "alone") this.#alone--;
    if (occupant.kind !== "long") return;
    this.#long--;
    this.#processorsBesideLong += occupant.processors;
    this.#memoryBesideLong += occupant.memoryGiB;
  }

  /** How many run. Some may have no place: they started before the bridge was on. */
  get #running(): number {
    return this.occupants.length - this.#claims;
  }

  /**
   * The place in the older queue that it would take, or null if none is left for it. 0 if it needs none, or all.
   * `behindAlone`: the first one that waits wants to be alone, so it has `wants-all.lock` or is about to.
   */
  placeFor(kind: Kind, behindAlone = false): number | null {
    if (!this.places) return 0;
    const isClaimed = this.#claims > 0;
    if (kind === "alone") return isClaimed ? null : 0;
    if (this.#running >= this.places.count) return null;
    if ((isClaimed || behindAlone) && !this.#taken.has(1)) return null;
    if (isClaimed && !this.places.othersWantAll?.isSecondFree) return null;
    if (kind === "long") return this.#taken.has(1) ? null : 1;
    // The last one first, as the long ones can only take the first.
    for (let place = this.places.count; place > 0; place--) if (!this.#taken.has(place)) return place;
    return null;
  }

  fits(kind: Kind, cost: Cost, behindAlone = false): boolean {
    if (this.placeFor(kind, behindAlone) === null) return false;
    // However much it asks for: otherwise it would wait for ever on a small computer.
    if (this.occupants.length === 0) return true;
    if (this.#alone > 0 || kind === "alone") return false;
    return this.#hasProcessors(cost) && this.#hasMemory(cost) && (kind !== "long" || this.#leavesPlace(cost));
  }

  /** Everything that keeps a run from starting in this room. Empty if it fits. `first` is the one that waits before it. */
  lacks(kind: Kind, cost: Cost, first?: { id: RunId; kind: Kind }): Reason[] {
    const behindAlone = first?.kind === "alone";
    if (this.fits(kind, cost, behindAlone)) return [];
    const alone = this.occupants.find((occupant) => occupant.kind === "alone");
    if (alone) return [{ type: "alone-runs", run: alone.id }];
    const reasons: Reason[] = [];
    if (kind === "alone") {
      if (this.#running > 0) reasons.push({ type: "wants-alone", running: this.#running });
      if (this.#claims > 0) reasons.push({ type: "older-wants-alone" });
      return reasons;
    }

    if (this.placeFor(kind, behindAlone) === null) reasons.push(this.#lacksPlace(kind, first));
    if (!this.#hasProcessors(cost)) {
      reasons.push({ type: "processors", needs: cost.processors, left: Math.max(0, this.#processorsLeft) });
    }
    if (!this.#hasMemory(cost)) {
      reasons.push({ type: "memory", needsGiB: cost.memoryGiB, leftGiB: Math.max(0, this.#memoryLeft) });
    }
    if (kind === "long" && !this.#leavesPlace(cost)) reasons.push({ type: "long-room" });
    return reasons;
  }

  #lacksPlace(kind: Kind, first?: { id: RunId }): Reason {
    const { count, trouble } = this.places!;
    if (trouble !== null) return { type: "older-files", why: trouble };
    if (this.#claims > 0 && !this.places!.othersWantAll?.isSecondFree) return { type: "older-wants-alone" };
    if (this.#running >= count) return { type: "places", count };
    if (kind === "long" && this.#taken.has(1)) return { type: "first-place" };
    if (this.#claims > 0) return { type: "older-wants-alone" };
    return first && this.placeFor(kind) !== null ? { type: "alone-gathers", run: first.id } : { type: "places", count };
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
