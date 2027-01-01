// How commands that only look ask the service. Each question is asked again while one service makes room for the next,
// so none of them notices a restart.

import { exitCodes, KirokiuError } from "../errors.ts";
import type { RunId } from "../scheduler/types.ts";
import { findOrStartService, NoService, type ClientOptions, type Service } from "./client.ts";
import type { EndState, OneRun } from "./protocol.ts";

/** How long it goes on without an answer, before the first one and after it. */
const firstPatienceMs = 10_000;
const patienceMs = 60_000;
/** How often a run is looked at. The service answers from memory. */
const lookEveryMs = 500;

/**
 * It starts a service if there is none. Only the service can tell runs that still live from those that are gone, and
 * without one "nothing runs" would be a guess: runs go on when it ends.
 */
export class Questions {
  #service: Service | null = null;
  #wasAnswered = false;

  constructor(private readonly options: ClientOptions = {}) {}

  /** Throws `NoService` if nobody answers in time. */
  async ask<Answer>(question: (service: Service) => Promise<Answer>): Promise<Answer> {
    const giveUpAt = Date.now() + (this.#wasAnswered ? patienceMs : firstPatienceMs);
    let startAfterMs = 0;
    for (;;) {
      try {
        this.#service ??= await findOrStartService(this.options, startAfterMs);
        const answer = await question(this.#service);
        this.#wasAnswered = true;
        return answer;
      } catch (error) {
        this.#service = null;
        const isNoService = error instanceof NoService;
        if (isNoService && (error.isFinal || !this.#wasAnswered)) throw error;
        if (Date.now() >= giveUpAt) {
          throw isNoService ? error : new NoService(`The kirokiu service doesn't answer: ${(error as Error).message}`);
        }
        // Whoever ended it has more reason to start the next one, and so has the runner of a run.
        startAfterMs = 2_000 + Math.random() * 300;
        await Bun.sleep(100);
      }
    }
  }
}

export type EndedRun = Extract<OneRun, { state: EndState }>;

export const isOver = (run: OneRun): run is EndedRun => run.state !== "waiting" && run.state !== "running";

/** Until the run has ended. `see` gets it each time it is looked at, the last one too. */
export async function followRun(id: RunId, see: (run: OneRun) => void = () => {}): Promise<EndedRun> {
  const questions = new Questions();
  for (;;) {
    const run = await questions.ask((service) => service.run(id));
    if (!run) throw new KirokiuError(`There is no run ${id}. kirokiu queue shows those that run and wait`, exitCodes.noRun);
    see(run);
    if (isOver(run)) return run;
    await Bun.sleep(lookEveryMs);
  }
}
