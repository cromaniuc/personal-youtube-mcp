import OAuthProvider, { OAuthError } from '@cloudflare/workers-oauth-provider';
import { AuthError } from './auth/access.ts';
import { refreshGoogleToken } from './auth/google-oauth.ts';
import { authHandler } from './auth/handler.ts';
import { MCP_SCOPE, SCOPES } from './auth/mcp-scopes.ts';
import { isConfigured, type Env, type GrantProps } from './config.ts';
import { mcpHandler } from './mcp/handler.ts';

const HOUR_SECONDS = 3600;
const DAY_SECONDS = 24 * HOUR_SECONDS;
const PERMANENT_FAILURES = ['invalid_grant', 'owner_mismatch', 'scope_mismatch'];

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!isConfigured(env)) return new Response('Server is not configured.', { status: 503 });
    if (new URL(request.url).origin !== env.MCP_BASE_URL) {
      return new Response('Unknown host.', { status: 421 });
    }
    return oauthProvider(env).fetch(request, env, ctx);
  },
};

function oauthProvider(env: Env): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: '/mcp',
    apiHandler: mcpHandler,
    defaultHandler: authHandler,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    clientRegistrationEndpoint: '/register',
    scopesSupported: SCOPES,
    requiredScopes: [MCP_SCOPE],
    resourceMetadata: {
      resource: `${env.MCP_BASE_URL}/mcp`,
      authorization_servers: [env.MCP_BASE_URL],
    },
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: HOUR_SECONDS,
    refreshTokenTTL: 30 * DAY_SECONDS,
    tokenExchangeCallback: async ({ grantType, props }) => {
      if (grantType !== 'refresh_token') return;
      return { newProps: await renewGrant(env, props as GrantProps) };
    },
  });
}

/** An MCP token is renewed only while the Google authorization behind it is still valid. */
async function renewGrant(env: Env, props: GrantProps): Promise<GrantProps> {
  try {
    const token = await refreshGoogleToken(env, props);
    return { ...props, googleRefreshToken: token.refresh_token ?? props.googleRefreshToken };
  } catch (error) {
    if (error instanceof AuthError && PERMANENT_FAILURES.includes(error.reason)) {
      throw new OAuthError('invalid_grant', {
        description: 'Google authorization is no longer valid.',
      });
    }
    throw new OAuthError('temporarily_unavailable', {
      description: 'Google is temporarily unavailable.',
      statusCode: 503,
    });
  }
}
