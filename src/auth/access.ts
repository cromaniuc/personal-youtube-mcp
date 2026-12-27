import { AppError } from '../lib/errors.ts';

export class AuthError extends AppError {}

export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const NOTEBOOK_SCOPE = 'https://www.googleapis.com/auth/notebook';

export function googleScopes(notebookAuthorized: boolean): string[] {
  return notebookAuthorized ? [YOUTUBE_SCOPE, NOTEBOOK_SCOPE] : [YOUTUBE_SCOPE];
}

/** Rejects both missing and additional permissions. */
export function requireGoogleScopes(scope: string | undefined, notebookAuthorized: boolean): void {
  const granted = new Set((scope ?? '').split(/\s+/).filter(Boolean));
  const expected = googleScopes(notebookAuthorized);
  if (granted.size === expected.length && expected.every((s) => granted.has(s))) return;
  throw new AuthError(
    notebookAuthorized
      ? 'Google must grant YouTube read-only and Notebook permissions, without additional scopes. Reconnect and approve both.'
      : 'Google must grant only the YouTube read-only scope. Reconnect with the requested permissions.',
    'scope_mismatch',
    403,
  );
}

export function requireOwner(channelId: string | undefined, expected: string): void {
  if (expected && channelId === expected) return;
  throw new AuthError(
    'This Google account is not authorized for this server.',
    'owner_mismatch',
    403,
  );
}
