import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export const VERSION = '0.6.0';

export type GoogleCredentials = { GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string };

export type Env = GoogleCredentials & {
  MCP_BASE_URL: string;
  ALLOWED_CHANNEL_ID: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Only needed when Google asks for an explicit quota project. */
  GOOGLE_PROJECT_ID?: string;
};

/** Stored encrypted with each MCP grant. */
export type GrantProps = {
  channelId: string;
  googleRefreshToken: string;
  notebookAuthorized?: boolean;
};

export function isConfigured(env: Env): boolean {
  return Boolean(
    env.MCP_BASE_URL &&
    /^https:\/\/[a-z0-9.-]+$/.test(env.MCP_BASE_URL) &&
    /^UC[A-Za-z0-9_-]{22}$/.test(env.ALLOWED_CHANNEL_ID) &&
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    env.OAUTH_KV,
  );
}
