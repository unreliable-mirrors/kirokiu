// Knows the rules for both sides of the bridge by itself, from the architecture, and looks only at who runs and at
// what is in the files.

import type { Kind } from "../../src/scheduler/types.ts";

export interface Seen {
  name: string;
  pid: number;
  kind: Kind;
}

/** `slots` are the process ids in the places, in their order. */
export function brokenRules(running: readonly Seen[], slots: readonly (number | null)[]): string[] {
  const broken: string[] = [];
  const names = running.map(({ name }) => name).join(", ");
  if (running.length > slots.length) broken.push(`${running.length} run in ${slots.length} places: ${names}`);
  for (const { name, pid, kind } of running) {
    const own = slots.filter((owner) => owner === pid).length;
    if (kind === "alone" && running.length > 1) broken.push(`${name} isn't alone: ${names}`);
    if (kind === "alone" && own !== slots.length) broken.push(`${name} is alone with ${own} of ${slots.length} places`);
    if (kind !== "alone" && own !== 1) broken.push(`${name} runs with ${own} places`);
    if (kind === "long" && slots[0] !== pid) broken.push(`${name} is long and not at the first place`);
  }
  return broken;
}

/** Whether one may take a place, from how it was just before. `wantsAll` is somebody else who lives, or null. */
export function mayStart(wantsAll: number | null, first: number | null, place: number): boolean {
  return wantsAll === null || (place > 1 && first !== null && first !== wantsAll);
}
