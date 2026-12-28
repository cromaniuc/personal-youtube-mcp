import { AuthError, requireOwner } from '../auth/access.ts';
import { refreshGoogleToken } from '../auth/google-oauth.ts';
import type { Env, GrantProps } from '../config.ts';
import { AppError } from '../lib/errors.ts';
import { logError } from '../lib/log.ts';
import type { TokenCache } from '../lib/token-cache.ts';
import { notebookClient, type NotebookClient } from '../notebooks/client.ts';
import { NotebookError } from '../notebooks/errors.ts';
import { youtubeClient, type YouTubeClient } from '../youtube/client.ts';

export type GoogleSession = ReturnType<typeof googleSession>;

/** Runs tool operations with an authorized Google client and turns the outcome into a tool result. */
export function googleSession(
  env: Env,
  props: GrantProps,
  fetcher: typeof fetch,
  tokens?: TokenCache,
) {
  async function accessToken(): Promise<string> {
    if (!props.googleRefreshToken) {
      throw new AuthError('Reconnect Google authorization.', 'invalid_grant', 401);
    }
    const cached = tokens?.get(props.googleRefreshToken);
    if (cached) return cached;
    const token = await refreshGoogleToken(env, props, fetcher);
    tokens?.set(props.googleRefreshToken, token.access_token, token.expires_in);
    return token.access_token;
  }

  function failure(error: unknown) {
    const known = error instanceof AppError ? error : undefined;
    if (known?.status === 401) tokens?.delete(props.googleRefreshToken);
    logError('tool_error', { reason: known?.reason ?? 'unexpected', status: known?.status });
    return {
      isError: true,
      ...textContent(
        known?.message ??
          'Google API request failed. Check the result before retrying a write operation.',
      ),
    };
  }

  async function run(operation: () => Promise<unknown>) {
    try {
      requireOwner(props.channelId, env.ALLOWED_CHANNEL_ID);
      return textContent(JSON.stringify(await operation()));
    } catch (error) {
      return failure(error);
    }
  }

  return {
    /** For operations that need only this server's storage. */
    local: run,

    youtube: (operation: (client: YouTubeClient) => Promise<unknown>) =>
      run(async () => operation(youtubeClient(await accessToken(), fetcher))),

    notebooks: (operation: (client: NotebookClient) => Promise<unknown>) =>
      run(async () => {
        if (props.notebookAuthorized !== true) {
          throw new NotebookError(
            'Reconnect this MCP in Claude and select Allow YouTube + Notebook creation.',
            'notebook_scope_required',
            403,
          );
        }
        return operation(notebookClient(await accessToken(), env.GOOGLE_PROJECT_ID, fetcher));
      }),
  };
}

const textContent = (text: string) => ({ content: [{ type: 'text' as const, text }] });
