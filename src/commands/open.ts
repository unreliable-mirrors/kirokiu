import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "open",
  summary: "opens the dashboard",
  run() {
    throw new NotBuiltYet("open", 11);
  },
});
