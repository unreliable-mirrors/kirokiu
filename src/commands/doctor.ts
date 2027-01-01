import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "doctor",
  summary: "says what is wrong, and how to repair it",
  run() {
    throw new NotBuiltYet("doctor", 9);
  },
});
