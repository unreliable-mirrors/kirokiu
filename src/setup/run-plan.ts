// Shows each change, asks, and makes it.

import { KirokiuError } from "../errors.ts";
import type { Plan } from "./plan.ts";

interface Conversation {
  /** Whether to make the change that was just shown. Null if nobody is there to be asked. */
  ask: (() => boolean) | null;
  isUndo: boolean;
  say(line: string): void;
}

/** False if something should have been changed and couldn't be. What somebody has said no to is fine. */
export function runPlan({ command, scope, changes, troubles }: Plan, { ask, isUndo, say }: Conversation): boolean {
  if (scope) say(`${scope}\n`);
  let isDone = troubles.length === 0;
  for (const [i, { file, why, lines, make }] of changes.entries()) {
    say(`${i + 1} of ${changes.length}: ${file}\n${why}\n${lines.map((line) => `    ${line}`).join("\n")}`);
    if (!ask) say("");
    else if (!ask()) say("Left as it is.\n");
    else {
      try {
        const kept = make();
        say(`Done.${kept ? ` As it was before: ${kept}` : ""}\n`);
      } catch (error) {
        if (!(error instanceof KirokiuError)) throw error;
        say(`Not done. ${error.message}\n`);
        isDone = false;
      }
    }
  }
  for (const trouble of troubles) say(`Left alone: ${trouble}\nRepair it, and call ${command} again.\n`);
  if (changes.length === 0 && troubles.length === 0) {
    say(isUndo ? "There is nothing to take back." : "Everything is set up already. Nothing was changed.");
  }
  if (changes.length > 0 && !ask) {
    say(`Nothing was changed, as there is no terminal to ask on. To make ${changes.length === 1 ? "this change" : "these changes"}: ${command} --yes`);
    return false;
  }
  return isDone;
}
