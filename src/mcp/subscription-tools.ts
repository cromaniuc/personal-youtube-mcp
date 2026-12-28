import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { feedBatch, startFeed, type FeedState } from '../services/subscription-feed.ts';
import { searchBatch, startSearch, type SearchState } from '../services/subscription-search.ts';
import type { CursorStore } from '../storage/cursors.ts';
import type { FeedCheckpointStore } from '../storage/feed-checkpoint.ts';
import type { NotebookIndexStore } from '../storage/notebook-index.ts';
import type { TopicStore } from '../storage/topics.ts';
import { RESUMABLE_READ, WRITES } from './annotations.ts';
import type { GoogleSession } from './google-session.ts';
import { atLeast, continuationToken } from './schemas.ts';

type Stores = {
  cursors: CursorStore;
  checkpoints: FeedCheckpointStore;
  topics: TopicStore;
  index: NotebookIndexStore;
};

/** Work across all subscriptions, continued with a token when it does not fit in one call. */
export function registerSubscriptionTools(
  server: McpServer,
  session: GoogleSession,
  { cursors, checkpoints, topics, index }: Stores,
): void {
  server.registerTool(
    'search_subscribed_videos',
    {
      description:
        'Search titles and descriptions of subscribed channels within the last days (keywords are required unless continuing; to list everything new use get_subscription_feed), with optional duration/views filters. Results are ranked per batch (not globally); follow continuationToken until null, merge by videoId and sort by the requested criterion. Each batch traverses up to six uploads pages, stopping each channel at an entirely older page. No transcripts. Reports unavailable channels and coverage.',
      inputSchema: {
        keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(10).optional(),
        match: z.enum(['any', 'all']).default('any'),
        days: atLeast(1).max(3650).default(90),
        minDurationSeconds: atLeast(0).optional(),
        maxDurationSeconds: atLeast(0).optional(),
        minViews: atLeast(0).optional(),
        sort: z.enum(['relevance', 'recent', 'views']).default('relevance'),
        continuationToken,
      },
      annotations: RESUMABLE_READ,
    },
    async ({ continuationToken, keywords = [], ...query }) =>
      session.youtube(async (client) => {
        const state = continuationToken
          ? await cursors.take<SearchState>('search', continuationToken)
          : startSearch({ ...query, keywords });
        const batch = await searchBatch(client, state);
        return {
          ...batch,
          continuationToken: batch.done ? null : await cursors.save('search', state),
        };
      }),
  );

  server.registerTool(
    'get_subscription_feed',
    {
      description:
        'New videos from all subscribed channels, newest first, with duration and views. Use this for "what is new in my subscriptions". Omit hours to get everything since the last completed check (24 hours the first time, 7 days at most); set hours only when the user names a period. Videos under 10 minutes, or under the minimum of the topic their channel belongs to, are hidden and counted in hiddenByDuration: mention that count. Omit minDurationSeconds unless the user asks for another length; 0 shows everything. To show videos hidden in an earlier check, pass hours reaching back to its coverage.from. Follow continuationToken until null (about one call per 38 channels), then merge the items and sort by publishedAt. checkpointSaved tells whether the next check starts from here; it stays false for a shorter period or a stricter filter. topic is set when the channel belongs to a topic; without it, compare the title with list_topics and suggest a topic only when the subject clearly fits. Do not suggest videos marked tooOldForTopic. savedIn names notebooks that already have the video, from a cached index. Channels that failed are listed in errors. Metadata only.',
      inputSchema: {
        hours: atLeast(1).max(168).optional(),
        minDurationSeconds: atLeast(0).optional(),
        continuationToken,
      },
      annotations: WRITES,
    },
    async ({ continuationToken, ...query }) =>
      session.youtube(async (client) => {
        const state = continuationToken
          ? await cursors.take<FeedState>('feed', continuationToken)
          : startFeed(query, await checkpoints.load());
        const batch = await feedBatch(client, state, {
          topics: await topics.list(),
          index: await index.load(),
        });
        if (!batch.done) return { ...batch, continuationToken: await cursors.save('feed', state) };
        const checkpointSaved =
          state.advances && (await checkpoints.save({ at: state.before, seen: state.recent }));
        return { ...batch, checkpointSaved, continuationToken: null };
      }),
  );
}
