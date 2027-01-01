import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "sop",
  summary: "prints the rules for agents",
  async run() {
    process.stdout.write(await Bun.file(new URL("../../SOP.md", import.meta.url)).text());
    return 0;
  },
});
