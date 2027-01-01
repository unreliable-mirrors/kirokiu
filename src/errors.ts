// Exit codes of kirokiu itself. `run` and `wait` otherwise end with the code of the command.
export const exitCodes = {
  failed: 1,
  usage: 64,
  noService: 69,
  config: 78,
} as const;

/** An error that is explained to the user by its message alone, without a stack. */
export class KirokiuError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = exitCodes.failed,
  ) {
    super(message);
  }
}

export class UsageError extends KirokiuError {
  constructor(message: string) {
    super(message, exitCodes.usage);
  }
}

/** For a command that the architecture names and a later issue builds. */
export class NotBuiltYet extends KirokiuError {
  constructor(command: string, issue: number, more = "") {
    super(
      `kirokiu ${command} doesn't exist yet. It is planned: https://github.com/unreliable-mirrors/kirokiu/issues/${issue}${more}`,
    );
  }
}
