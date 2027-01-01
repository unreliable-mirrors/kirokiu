import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { queueAsJson, queueInWords } from "../queue-view.ts";
import { otherOlderFolder } from "../service/bridge.ts";
import { Questions } from "../service/follow.ts";

export default defineCommand({
  name: "queue",
  summary: "shows who runs, who waits and why",
  details: `If the service can't be asked it says so, prints nothing on the output and ends with ${exitCodes.noService}.
So "Nothing runs, and nothing waits." is always an answer. If no service runs, it starts one: only the
service can tell which runs still live.`,
  options: {
    json: { type: "flag", help: "the same for programs. The README has its shape" },
  },
  async run({ options }) {
    const view = await new Questions().ask((service) => service.queue());
    const ownFolder = view.older ? otherOlderFolder(view.older.folder) : null;
    const json = () => `${JSON.stringify(queueAsJson(view, ownFolder), null, 2)}\n`;
    process.stdout.write(options.json ? json() : queueInWords(view, ownFolder));
    return 0;
  },
});
