export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
/** Consumes a single-use continuation token. */
export const RESUMABLE_READ = { ...READ_ONLY, idempotentHint: false };
/** Saves settings or where the next check starts, or creates notebooks and sources. */
export const WRITES = { ...READ_ONLY, readOnlyHint: false, idempotentHint: false };
/** Removes something the owner saved on this server. */
export const DELETES = { ...WRITES, destructiveHint: true, idempotentHint: true };
