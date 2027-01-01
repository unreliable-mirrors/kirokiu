// Keeps the computer awake while something runs, unless its battery is low. The service does it and not each runner:
// it knows all runs, it sees every end of a runner, and a run doesn't start later for it.

import { stayAwake, type Request } from "../platform/awake.ts";
import type { Power } from "../platform/power.ts";

const lowPercent = 20;
/** Every 30 s. So often it also asks again, if the system refused. */
const looksPerBattery = 15;

export interface AwakeWorld {
  power(): Promise<Power | null>;
  stayAwake?: typeof stayAwake;
  log(message: string): void;
}

export class Awake {
  readonly #world: AwakeWorld;
  #request: Request | null = null;
  #looks = 0;
  #isLooking = false;
  #lastTrouble = "";

  constructor(world: AwakeWorld) {
    this.#world = world;
  }

  /** Called every 2 s. Whatever goes wrong here stays here. */
  async look(somethingRuns: boolean): Promise<void> {
    if (this.#isLooking) return;
    this.#isLooking = true;
    try {
      if (!somethingRuns) {
        this.#looks = 0;
        this.#release();
        return;
      }
      if (this.#looks++ % looksPerBattery !== 0) return;
      if (isLow(await this.#world.power().catch(() => null))) this.#release();
      else if (!this.#request) this.#ask();
    } catch (error) {
      this.#tell((error as Error).message);
    } finally {
      this.#isLooking = false;
    }
  }

  #ask(): void {
    // The number tells a person which process it is, where the system doesn't.
    const request = (this.#world.stayAwake ?? stayAwake)(`kirokiu: something runs (service ${process.pid})`);
    this.#request = request;
    void request.lost.then((why) => {
      if (this.#request !== request) return;
      this.#request = null;
      this.#tell(why);
    });
  }

  #release(): void {
    const request = this.#request;
    this.#request = null;
    request?.release();
  }

  /** Once, and not for each run. */
  #tell(trouble: string): void {
    if (trouble === this.#lastTrouble) return;
    this.#lastTrouble = trouble;
    this.#world.log(`The computer may go to sleep during a run: ${trouble}`);
  }
}

/** A computer without a battery is never low. */
const isLow = (power: Power | null) => power !== null && !power.isPluggedIn && power.percent < lowPercent;
