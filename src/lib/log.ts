/** Logs event names, reason codes and statuses only: never titles, IDs, tokens or upstream bodies. */
export function logError(event: string, details: { reason?: string; status?: number } = {}): void {
  console.error(JSON.stringify({ event, ...details }));
}
