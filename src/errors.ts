// Exit codes of kirokiu itself. `run` and `wait` otherwise end with the code of the command.
export const exitCodes = {
  failed: 1,
  usage: 64,
  /** There is no run with this number. */
  noRun: 66,
  noService: 69,
  /** The system refused something without which a command couldn't be ended for sure. */
  system: 71,
  /** For `wait`: the run ended without an exit code, and nobody knows whether it would have passed. */
  noResult: 75,
  config: 78,
  /** These two as shells have them. */
  cannotStart: 126,
  notFound: 127,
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
  constructor(command: string, issue: number) {
    super(
      `kirokiu ${command} doesn't exist yet. It is planned: https://github.com/unreliable-mirrors/kirokiu/issues/${issue}`,
    );
  }
}
