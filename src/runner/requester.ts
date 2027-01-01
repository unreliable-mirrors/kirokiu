/** Who asks for the run. Issue #7 finds out what the environment of agents tells when `--by` isn't given. */
export const requesterOf = (by: string | undefined): string | null => by ?? null;
