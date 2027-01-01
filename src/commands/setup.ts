import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { usualPlaces } from "../setup/places.ts";
import { planSetup, planUndo } from "../setup/plan.ts";
import { runPlan } from "../setup/run-plan.ts";

export default defineCommand({
  name: "setup",
  summary: "prepares this computer, and asks before each change",
  details:
    "It adds the rules for agents to the CLAUDE.md of your user, and a hook to the settings of Claude Code that stops heavy\ncommands outside kirokiu. If the older queue is here, it offers the bridge to it. Each file is kept in backups/ first.",
  options: {
    yes: { type: "flag", help: "makes every change without asking" },
    undo: { type: "flag", help: "takes back what setup has changed, and nothing else" },
  },
  run({ options }) {
    const places = usualPlaces();
    const plan = options.undo ? planUndo(places) : planSetup(places);
    const ask = options.yes ? () => true : process.stdin.isTTY && process.stdout.isTTY ? () => confirm("Do it?") : null;
    const isDone = runPlan(plan, { ask, isUndo: options.undo, say: (line) => console.log(line) });
    return isDone ? 0 : exitCodes.failed;
  },
});
