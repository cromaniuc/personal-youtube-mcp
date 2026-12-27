import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
} from '@cloudflare/workers-oauth-provider';
import { VERSION, type Env, type GrantProps } from '../config.ts';
import { youtubeClient } from '../youtube/client.ts';
import { AuthError, requireGoogleScopes, requireOwner } from './access.ts';
import { consentPage } from './consent-page.ts';
import {
  callbackUrl,
  exchangeGoogleToken,
  googleAuthorizeUrl,
  pkceChallenge,
} from './google-oauth.ts';
import { NOTEBOOK_MCP_SCOPE, SCOPES, mcpScopes } from './mcp-scopes.ts';

/** Serves everything except /mcp: the consent page, the Google callback and the landing page. */
export const authHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      return errorResponse(error);
    }
  },
};

function route(request: Request, env: Env): Response | Promise<Response> {
  switch (`${request.method} ${new URL(request.url).pathname}`) {
    case 'GET /authorize':
      return showConsent(request, env);
    case 'POST /authorize':
      return handleConsent(request, env);
    case 'GET /callback':
      return handleGoogleCallback(request, env);
    case 'GET /':
      return textResponse(
        `Personal YouTube and Notebook MCP v${VERSION}. Connect via /mcp with OAuth. No anonymous data access.`,
        200,
      );
    default:
      return textResponse('Not found.', 404);
  }
}

async function showConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const auth = await oauth.parseAuthRequest(request);
  if (auth.codeChallengeMethod !== 'S256' || !auth.codeChallenge) {
    return textResponse('This client must use PKCE S256.');
  }
  if (auth.scope.some((scope) => !SCOPES.includes(scope))) {
    return textResponse('Unsupported scope.');
  }
  const description = await oauth.describeConsent(auth);
  const { handle, headers } = await oauth.beginConsent(auth);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Content-Security-Policy', consentPolicy(auth.redirectUri));
  headers.set('Referrer-Policy', 'same-origin');
  return new Response(consentPage(description, handle), { headers });
}

/** Browsers apply form-action to the whole redirect chain, so the client's origin must be listed too. */
function consentPolicy(redirectUri: string): string {
  const { protocol, origin } = new URL(redirectUri);
  const clientOrigin = ['https:', 'http:'].includes(protocol) ? ` ${origin}` : '';
  return `default-src 'none'; form-action 'self' https://accounts.google.com${clientOrigin}; frame-ancestors 'none'; base-uri 'none'`;
}

async function handleConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const origin = request.headers.get('Origin');
  if (origin && origin !== env.MCP_BASE_URL) return textResponse('Invalid origin.', 403);

  const form = await request.formData();
  const handle = String(form.get('handle') ?? '');
  const decision = form.get('decision');
  if (decision !== 'approve' && decision !== 'approve_notebook') {
    const denied = await oauth.denyConsent(request, handle);
    return redirect(denied.headers, denied.redirectTo);
  }

  const notebookAuthorized = decision === 'approve_notebook';
  const approved = await oauth.approveConsent(request, handle, {
    scope: mcpScopes(notebookAuthorized),
  });
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const upstream = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  const challenge = await pkceChallenge(verifier);
  return redirect(
    upstream.headers,
    googleAuthorizeUrl(env, upstream.state, challenge, notebookAuthorized),
  );
}

async function handleGoogleCallback(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const upstream = await oauth.finishUpstream<{ verifier: string }>(request);
  const params = new URL(request.url).searchParams;
  const code = params.get('code');
  if (params.has('error') || !code) {
    return redirect(
      upstream.headers,
      authorizationErrorRedirect(upstream.request, 'access_denied'),
    );
  }

  const token = await exchangeGoogleToken(env, {
    grant_type: 'authorization_code',
    code,
    code_verifier: upstream.data.verifier,
    redirect_uri: callbackUrl(env),
  });
  const notebookAuthorized = upstream.request.scope.includes(NOTEBOOK_MCP_SCOPE);
  requireGoogleScopes(token.scope, notebookAuthorized);
  const channel = await youtubeClient(token.access_token).ownChannel();
  requireOwner(channel?.id, env.ALLOWED_CHANNEL_ID);
  if (!token.refresh_token) {
    return textResponse(
      'Google did not issue offline access. Reconnect and approve the selected permissions.',
    );
  }

  const props: GrantProps = {
    channelId: env.ALLOWED_CHANNEL_ID,
    googleRefreshToken: token.refresh_token,
    notebookAuthorized,
  };
  const { redirectTo } = await oauth.completeAuthorization({
    request: upstream.request,
    userId: env.ALLOWED_CHANNEL_ID,
    metadata: {},
    scope: mcpScopes(notebookAuthorized),
    props,
  });
  return redirect(upstream.headers, redirectTo);
}

const COOKIE_MISSING =
  'AUTH_COOKIE_MISSING: The browser did not return the authorization cookie. Start a new connection in Claude on the web or desktop.';
const COOKIE_MISMATCH =
  'AUTH_COOKIE_MISMATCH: The authorization belongs to another browser session. Start a new connection.';
const TRANSACTION_UNAVAILABLE =
  'AUTH_TRANSACTION_UNAVAILABLE: The authorization expired, was already used, or is temporarily unavailable. Start a new connection and wait a few seconds before approving.';
const STATE_MISSING =
  'AUTH_STATE_MISSING: The authorization state is missing. Start a new connection.';
const REQUEST_INVALID =
  'AUTH_REQUEST_INVALID: Authorization could not be completed. Start again from your MCP client.';

/** Keyed by the descriptions that workers-oauth-provider reports. */
const AUTHORIZATION_MESSAGES = new Map([
  ['This authorization was not started in this browser; start again', COOKIE_MISSING],
  ['This authorization belongs to a different browser session; start again', COOKIE_MISMATCH],
  ['This authorization expired or was already used; start again', TRANSACTION_UNAVAILABLE],
  ['Missing transaction handle', STATE_MISSING],
  ['Missing state parameter', STATE_MISSING],
]);

function errorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError) {
    if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
    return textResponse(AUTHORIZATION_MESSAGES.get(error.description ?? '') ?? REQUEST_INVALID);
  }
  if (error instanceof AuthError && error.reason === 'scope_mismatch') {
    return textResponse(`GOOGLE_SCOPE_MISMATCH: ${error.message}`, 403);
  }
  if (error instanceof CimdFetchError) {
    return textResponse(
      'AUTH_CLIENT_METADATA: Could not verify the OAuth client metadata. Start again from your MCP client.',
    );
  }
  return textResponse(
    'Google account authorization failed. Verify the channel, OAuth configuration and quota, then reconnect.',
    403,
  );
}

function redirect(headers: Headers, destination: string): Response {
  headers.set('Location', destination);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 302, headers });
}

function textResponse(message: string, status = 400): Response {
  return new Response(message, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    },
  });
}
