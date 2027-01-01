import type { TurnRequest } from "../../src/service/protocol.ts";

export const request = (given: Partial<TurnRequest> = {}): TurnRequest => ({
  project: "a game",
  name: "test",
  command: ["bun", "test"],
  folder: "/somewhere",
  branch: null,
  commit: null,
  requester: null,
  kind: "ordinary",
  work: null,
  hold: false,
  ...given,
});
