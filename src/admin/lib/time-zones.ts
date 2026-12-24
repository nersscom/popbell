const known = () => ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')];

/** To choose from. Browsers name some places differently, so the zone that is set is always among them. */
export function timeZones(current: string): string[] {
  const zones = known();
  return !current || zones.includes(current) ? zones : [current, ...zones];
}

/** Empty when the browser cannot tell. */
export function browserZone(): string {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return known().includes(timeZone) ? timeZone : '';
}
