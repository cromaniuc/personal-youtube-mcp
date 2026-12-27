import type { Env, GoogleCredentials, GrantProps } from '../config.ts';
import { AuthError, googleScopes, requireGoogleScopes, requireOwner } from './access.ts';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
};
export type GoogleToken = TokenResponse & { access_token: string };

export function googleAuthorizeUrl(
  env: Env,
  state: string,
  codeChallenge: string,
  notebookAuthorized = false,
): string {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: callbackUrl(env),
    response_type: 'code',
    scope: googleScopes(notebookAuthorized).join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
  }).toString();
  return url.toString();
}

export function callbackUrl(env: Env): string {
  return `${env.MCP_BASE_URL}/callback`;
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export async function exchangeGoogleToken(
  credentials: GoogleCredentials,
  params: Record<string, string>,
  fetcher: typeof fetch = fetch,
): Promise<GoogleToken> {
  const response = await fetcher(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.GOOGLE_CLIENT_ID,
      client_secret: credentials.GOOGLE_CLIENT_SECRET,
      ...params,
    }),
  });
  const token = (await response.json()) as TokenResponse;
  if (response.ok && token.access_token) return { ...token, access_token: token.access_token };
  if (token.error === 'invalid_grant') {
    throw new AuthError(
      'Google authorization expired or was revoked. Reconnect the plugin.',
      'invalid_grant',
      response.status,
    );
  }
  throw new AuthError(
    'Google token exchange failed. Check OAuth configuration or retry later.',
    'token_exchange_failed',
    response.status,
  );
}

/** Refreshes the Google token behind a grant, checking its owner and permissions again. */
export async function refreshGoogleToken(
  env: Env,
  props: GrantProps,
  fetcher: typeof fetch = fetch,
): Promise<GoogleToken> {
  requireOwner(props.channelId, env.ALLOWED_CHANNEL_ID);
  const token = await exchangeGoogleToken(
    env,
    { grant_type: 'refresh_token', refresh_token: props.googleRefreshToken },
    fetcher,
  );
  if (token.scope !== undefined) {
    requireGoogleScopes(token.scope, props.notebookAuthorized === true);
  }
  return token;
}
