const ISO_DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** Converts an ISO 8601 duration such as PT1H2M3S to seconds. */
export function parseDuration(value: string | undefined): number | undefined {
  const match = value?.match(ISO_DURATION);
  if (!match) return undefined;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}
