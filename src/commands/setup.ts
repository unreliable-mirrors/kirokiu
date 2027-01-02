import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { usualPlaces } from "../setup/places.ts";
import { planSetup, planUndo } from "../setup/plan.ts";
import { runPlan } from "../setup/run-plan.ts";

export default defineCommand({
  name: "setup",
  summary: "prepares this computer, and asks before each change",
  details:
    "It adds a hook to your settings of Claude Code. In projects with a kirokiu.json it gives agents the rules, and stops\nheavy commands outside kirokiu. Other projects aren't concerned, unless you give --all-projects: then the CLAUDE.md of\nyour user gives the rules to every agent. Call it again with or without that to change it.\nIf the older queue is here, it offers the bridge to it. Each file is kept in backups/ first.",
  onlyOneOf: ["all-projects", "undo"],
  options: {
    "all-projects": { type: "flag", help: "gives agents the rules in every project, also without a kirokiu.json" },
    yes: { type: "flag", help: "makes every change without asking" },
    undo: { type: "flag", help: "takes back what setup has changed, and nothing else" },
  },
  run({ options }) {
    const places = usualPlaces();
    const plan = options.undo ? planUndo(places) : planSetup(places, options["all-projects"]);
    const ask = options.yes ? () => true : process.stdin.isTTY && process.stdout.isTTY ? () => confirm("Do it?") : null;
    const isDone = runPlan(plan, { ask, isUndo: options.undo, say: (line) => console.log(line) });
    return isDone ? 0 : exitCodes.failed;
  },
});
