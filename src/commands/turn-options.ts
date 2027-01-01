// What `run` and `hold` both take, as both ask for a turn.
export const turnOptions = {
  long: { type: "flag", help: "may take more than 20 minutes: leaves room for an ordinary run" },
  alone: { type: "flag", help: "nothing else heavy runs meanwhile: only for measuring speed" },
} as const;
