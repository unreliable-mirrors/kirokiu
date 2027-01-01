#!/usr/bin/env -S bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null --user-agent=kirokiu#\c --config=\\.\NUL --tsconfig-override=\\.\NUL
// Bun would use the .env, bunfig.toml and tsconfig.json of whatever folder kirokiu is called from. They can run code
// in here, or stop it, and the command that kirokiu runs would get settings that its caller doesn't have. So it reads
// empty ones. What is always empty has another name on Windows, and there is only this one line for all systems:
// - macOS itself stops reading it at `#`, and `env` on Linux at `\c`. The flag around them is there only for that.
// - On Windows kirokiu.exe passes everything on, and of two flags with the same name Bun takes the last one.
// What kirokiu starts itself gets the same: `aloneFlags` in platform/detached.ts.

import { version } from "../package.json";
import { help, parseInput, table, wantsHelp } from "./command.ts";
import { commands } from "./commands/index.ts";
import { exitCodes, KirokiuError, UsageError } from "./errors.ts";

process.exitCode = await main(process.argv.slice(2));

async function main(words: string[]): Promise<number> {
  const [first, ...rest] = words;
  try {
    if (first === undefined) {
      process.stderr.write(overview());
      return exitCodes.usage;
    }
    if (first === "--version") {
      console.log(version);
      return 0;
    }
    if (first === "--help" || first === "-h" || (first === "help" && rest.length === 0)) {
      process.stdout.write(overview());
      return 0;
    }
    const command = find(first === "help" ? rest[0]! : first);
    if (first === "help" || wantsHelp(rest)) {
      process.stdout.write(help(command));
      return 0;
    }
    try {
      return await command.run(parseInput(command, rest));
    } catch (error) {
      if (error instanceof UsageError) error.message += `\nSee: kirokiu ${command.name} --help`;
      throw error;
    }
  } catch (error) {
    if (!(error instanceof KirokiuError)) throw error;
    console.error(error.message);
    return error.exitCode;
  }
}

function find(name: string) {
  const command = commands.find((each) => each.name === name);
  if (!command) throw new UsageError(`There is no command ${JSON.stringify(name)}\nSee: kirokiu --help`);
  return command;
}

function overview(): string {
  return `Usage: kirokiu <command>

One queue for all the heavy work on this computer.

Commands:
${table(commands.map((command) => [command.name, command.summary]))}

  kirokiu <command> --help  explains one
  kirokiu --version         prints the version
`;
}
