/** The processor time that this process has had, by what the system says. */
export function usedSeconds(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1e6;
}

let sum = 0;

/** Uses this much processor time, and hardly any memory: asking for the time each time round would fill it. */
export function burn(seconds: number): void {
  const beganWith = usedSeconds();
  while (usedSeconds() - beganWith < seconds) for (let i = 0; i < 5e6; i++) sum = (sum + i) | 0;
}
