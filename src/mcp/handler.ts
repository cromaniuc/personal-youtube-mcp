import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Env, GrantProps } from '../config.ts';
import { tokenCache } from '../lib/token-cache.ts';
import { createServer } from './server.ts';

const MAX_REQUEST_BYTES = 65536;
const tokens = tokenCache();

/** Serves authenticated MCP requests. Each request gets its own server and transport. */
export const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (new URL(request.url).pathname !== '/mcp') return new Response('Not found', { status: 404 });
    const props = ctx.props as GrantProps | undefined;
    if (!props?.googleRefreshToken || props.channelId !== env.ALLOWED_CHANNEL_ID) {
      return new Response('Forbidden', { status: 403 });
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_REQUEST_BYTES,
    });
    const server = createServer(env, props, fetch, tokens);
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    ctx.waitUntil(server.close());

    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  },
};
