/** What a command and everything that it started use together, without kirokiu itself. */
export interface TreeUse {
  /** Since it began. It never goes down. */
  processorSeconds: number;
  memoryGiB: number;
  /** The most that it had at once. Exact on Windows; elsewhere what was seen at each look. */
  peakMemoryGiB: number;
}

export const GiB = 2 ** 30;
