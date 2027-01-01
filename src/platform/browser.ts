// Opens the user's browser, without showing others what it opens: everybody on a computer may see the command lines of
// macOS and Linux, and the link lets a browser in. There the browser gets a file that only the user can read, which
// leads to it. On Windows nobody but the user and administrators sees them, and a file may belong to an editor.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { KirokiuError } from "../errors.ts";

/** What to start. `file` is where the file goes, if this system needs one. */
export function browserCommand(link: string, file: string, system: NodeJS.Platform = process.platform): string[] {
  if (system === "win32") {
    const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    return [join(system32, "rundll32.exe"), "url.dll,FileProtocolHandler", link];
  }
  writeFileSync(file, pageTo(link), { mode: 0o600 });
  return [system === "darwin" ? "/usr/bin/open" : "xdg-open", file];
}

const pageTo = (link: string) => `<!doctype html>
<meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>kirokiu</title>
<meta http-equiv="refresh" content="0;url=${link}">
`;

/** Returns at once. The browser outlives this process. */
export function openBrowser(link: string, file: string): void {
  const command = browserCommand(link, file);
  try {
    Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
  } catch {
    throw new KirokiuError(`No browser can be started with ${command[0]}. For a link to open yourself: kirokiu open --link`);
  }
}
