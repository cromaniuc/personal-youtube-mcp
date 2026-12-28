import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { VERSION, type Env, type GrantProps } from '../config.ts';
import type { TokenCache } from '../lib/token-cache.ts';
import { cursorStore } from '../storage/cursors.ts';
import { feedCheckpointStore } from '../storage/feed-checkpoint.ts';
import { notebookIndexStore } from '../storage/notebook-index.ts';
import { topicStore } from '../storage/topics.ts';
import { googleSession } from './google-session.ts';
import { registerNotebookTools } from './notebook-tools.ts';
import { registerSubscriptionTools } from './subscription-tools.ts';
import { registerTopicTools } from './topic-tools.ts';
import { registerYouTubeTools } from './youtube-tools.ts';

/** Wires the tools to one owner's Google session and storage. */
export function createServer(
  env: Env,
  props: GrantProps,
  fetcher: typeof fetch = fetch,
  tokens?: TokenCache,
): McpServer {
  const server = new McpServer({ name: 'personal-youtube', version: VERSION });
  const session = googleSession(env, props, fetcher, tokens);
  const cursors = cursorStore(env.OAUTH_KV, props.channelId);
  const checkpoints = feedCheckpointStore(env.OAUTH_KV, props.channelId);
  const index = notebookIndexStore(env.OAUTH_KV, props.channelId);
  const topics = topicStore(env.OAUTH_KV, props.channelId);

  registerYouTubeTools(server, session, props.channelId);
  registerSubscriptionTools(server, session, { cursors, checkpoints, topics, index });
  registerNotebookTools(server, session, { cursors, index });
  registerTopicTools(server, session, { topics, index });
  return server;
}
