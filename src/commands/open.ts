import { rmSync } from "node:fs";
import { defineCommand } from "../command.ts";
import { KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { openBrowser } from "../platform/browser.ts";
import { findOrStartService, type Service } from "../service/client.ts";
import { openFile } from "../service/files.ts";

/** A browser that has to start first may take long on a busy computer. */
const patienceMs = 20_000;

export default defineCommand({
  name: "open",
  summary: "opens the dashboard in the browser",
  details: `It starts the service if there is none. The browser then stays let in until the service ends: after that, call this again.`,
  options: {
    link: { type: "flag", help: "only prints a link. It lets in one browser, once, within 2 minutes" },
  },
  async run({ options }) {
    const service = await findOrStartService();
    const ticket = await service.ticket();
    const link = `http://127.0.0.1:${service.port}/open?ticket=${ticket}`;
    if (options.link) console.log(link);
    else await open(service, ticket, link);
    return 0;
  },
});

async function open(service: Service, ticket: string, link: string): Promise<void> {
  const file = openFile(kirokiuHome());
  try {
    openBrowser(link, file);
    const giveUpAt = Date.now() + patienceMs;
    while (!(await service.isUsed(ticket))) {
      if (Date.now() > giveUpAt) {
        throw new KirokiuError("The browser was asked to open the dashboard, but it hasn't come. For a link to open yourself: kirokiu open --link");
      }
      await Bun.sleep(100);
    }
    console.log("The dashboard is open in your browser.");
  } finally {
    rmSync(file, { force: true });
  }
}
