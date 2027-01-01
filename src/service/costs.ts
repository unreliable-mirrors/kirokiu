import type { Config } from "../config.ts";
import type { Cost } from "../scheduler/types.ts";
import type { TurnRequest } from "./protocol.ts";

/** What a run is expected to take, asked once when it joins the queue, and kept with it. */
export type Costs = (request: TurnRequest) => Cost;

/** Nothing is learned yet, so each counts as an ordinary place for 10 minutes. Issue #7 puts what it learned here. */
export const ordinaryCosts =
  ({ ordinaryPlace }: Config): Costs =>
  () => ({ ...ordinaryPlace, ms: 10 * 60 * 1000 });
