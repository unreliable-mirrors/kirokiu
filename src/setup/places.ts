// The folders that setup changes and doctor looks at. They are passed on from here, so that a test can give others.

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { exitCodes, KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { olderFolder } from "../service/bridge.ts";

export interface Places {
  /** Claude Code's own folder, with the user's settings.json and CLAUDE.md. */
  claude: string;
  /** Kirokiu's. */
  home: string;
  /** Where the older queue would be. */
  older: string;
}

export function usualPlaces(env: Record<string, string | undefined> = process.env): Places {
  const claude = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!isAbsolute(claude)) {
    throw new KirokiuError(`CLAUDE_CONFIG_DIR must be a full path, but is ${JSON.stringify(claude)}`, exitCodes.config);
  }
  return { claude: resolve(claude), home: kirokiuHome(env), older: olderFolder() };
}

export const memoryFile = ({ claude }: Places) => join(claude, "CLAUDE.md");
export const settingsFile = ({ claude }: Places) => join(claude, "settings.json");
export const configFile = ({ home }: Places) => join(home, "config.json");
