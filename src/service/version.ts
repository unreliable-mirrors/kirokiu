// When a service is too old for what is installed, and has to make room for a new one.
//
// Two things tell. A command with a higher protocol or version than the service: never one with a lower or the same,
// so two installations on one computer can't keep restarting each other's service. And the service's own files: if
// they aren't what it started with, it was updated in its place, even if nobody raised the version. Only the service
// looks at that, and the next one starts from the files as they are now, so that ends at once too.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../package.json";
import { oldestProtocol, protocol, type Hello, type Welcome } from "./protocol.ts";

export const ownHello: Hello = { protocol, version };

const root = join(import.meta.dir, "../..");

/** Stands for the content of all files of this installation. Null if they can't be read, as in the middle of an update. */
export function readInstallation(folder = root): string | null {
  try {
    const hash = new Bun.CryptoHasher("sha256");
    const files = [...new Bun.Glob("src/**/*").scanSync({ cwd: folder }), "package.json"].sort();
    // A new service also renews the copy of the rules that agents read.
    if (existsSync(join(folder, "SOP.md"))) files.push("SOP.md");
    for (const file of files) hash.update(`${file}\0`).update(readFileSync(join(folder, file))).update("\0");
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export function isNewer(one: Hello, other: Hello): boolean {
  if (one.protocol !== other.protocol) return one.protocol > other.protocol;
  return Bun.semver.order(one.version, other.version) > 0;
}

export function answerTo(command: Hello, service: Hello, isUpdated: () => boolean): Welcome["answer"] {
  if (isNewer(command, service) || isUpdated()) return "restarting";
  return command.protocol < oldestProtocol ? "too-old" : "welcome";
}
