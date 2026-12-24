/** Milliseconds of work that this process has done. Unlike a clock, it does not run while other programs are busy. */
export function cpuTime(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
