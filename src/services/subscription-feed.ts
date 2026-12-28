import { parseDuration } from '../lib/duration.ts';
import { pool } from '../lib/pool.ts';
import type { FeedCheckpoint } from '../storage/feed-checkpoint.ts';
import type { NotebookIndex } from '../storage/notebook-index.ts';
import type { Topic } from '../storage/topics.ts';
import type { YouTubeClient } from '../youtube/client.ts';
import { YouTubeError, isFatal } from '../youtube/errors.ts';
import { watchUrl } from '../youtube/mappers.ts';
import {
  isQueueFinished,
  loadNextChannels,
  type ChannelFailure,
  type SubscriptionQueue,
} from './subscription-queue.ts';
import { findTopic, isTooOld } from './topics.ts';

export const DEFAULT_MIN_DURATION = 600;
const HOUR = 3600000;
const FIRST_WINDOW = 24 * HOUR;
const MAX_WINDOW = 168 * HOUR;
const OVERLAP = HOUR;
/** Up to this window a small page usually reaches past the start of the period. */
const SHORT_WINDOW = 48 * HOUR;
/**
 * Workers Free allows 50 external subrequests per call: 38 upload pages leave room for OAuth,
 * subscriptions and video details.
 */
const UPLOAD_PAGES_PER_BATCH = 38;
const SUBSCRIPTION_PAGES_PER_BATCH = 2;
const DETAIL_PAGES_PER_BATCH = 5;
const DETAIL_PAGE_SIZE = 50;

/**
 * Without hours, the feed starts from the last completed check. Without a duration, each topic's
 * own minimum applies to its channels and the default to all others.
 */
export type FeedQuery = { hours?: number; minDurationSeconds?: number };

export type FeedState = SubscriptionQueue & {
  query: FeedQuery;
  previousCheck?: string;
  /** Videos already returned by the previous check. */
  seen: string[];
  /** Videos from the final hour of this check, for the next checkpoint. */
  recent: string[];
  truncated: boolean;
  /** Whether the next check may start where this one ends. */
  advances: boolean;
  after: string;
  before: string;
  channelsCompleted: number;
};

type FoundVideo = { title?: string; channel?: string; channelId: string; publishedAt: string };

/** What the owner has set up and saved, used to annotate the feed. */
export type FeedLibrary = { topics: Topic[]; index: NotebookIndex };

export function startFeed(
  query: FeedQuery,
  checkpoint: FeedCheckpoint | null = null,
  now = Date.now(),
): FeedState {
  const lastCheck = checkpoint ? Date.parse(checkpoint.at) : undefined;
  const continues = query.hours === undefined && lastCheck !== undefined;
  const requestedStart = feedStart(query.hours, lastCheck, now);
  const start = Math.max(requestedStart, now - MAX_WINDOW);
  // A narrower look (short window or stricter filter) must not make the next check skip videos.
  const coversGap = continues || lastCheck === undefined || start <= lastCheck;
  const showsDefaults = (query.minDurationSeconds ?? DEFAULT_MIN_DURATION) <= DEFAULT_MIN_DURATION;
  return {
    query,
    previousCheck: checkpoint?.at,
    seen: continues && checkpoint ? checkpoint.seen : [],
    recent: [],
    truncated: start > requestedStart,
    advances: coversGap && showsDefaults,
    after: new Date(start).toISOString(),
    before: new Date(now).toISOString(),
    queue: [],
    subscriptionsExhausted: false,
    channelsCompleted: 0,
  };
}

function feedStart(hours: number | undefined, lastCheck: number | undefined, now: number): number {
  if (hours !== undefined) return now - hours * HOUR;
  if (lastCheck !== undefined) return lastCheck - OVERLAP;
  return now - FIRST_WINDOW;
}

/** Reads the next channels and returns what they published. Updates state for the next batch. */
export async function feedBatch(
  client: YouTubeClient,
  state: FeedState,
  { topics, index }: FeedLibrary = { topics: [], index: {} },
) {
  const { found, errors } = await collectUploads(client, state, UPLOAD_PAGES_PER_BATCH);
  rememberRecent(state, found);
  for (const id of state.seen) found.delete(id);

  const videos = await withDetails(client, found);
  const items = videos
    .filter(({ durationSeconds, channelId }) => {
      const topicMinimum = findTopic(topics, channelId)?.minDurationSeconds;
      const minimum = state.query.minDurationSeconds ?? topicMinimum ?? DEFAULT_MIN_DURATION;
      return durationSeconds === undefined || durationSeconds >= minimum;
    })
    .map((video) => ({
      ...video,
      ...topicSuggestion(topics, video, Date.parse(state.before)),
      savedIn: notebooksWith(index, video.videoId),
    }));
  items.sort(
    (a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.videoId.localeCompare(b.videoId),
  );
  return {
    items,
    minDurationSeconds: state.query.minDurationSeconds ?? DEFAULT_MIN_DURATION,
    hiddenByDuration: videos.length - items.length,
    previousCheck: state.previousCheck,
    truncatedTo7Days: state.truncated || undefined,
    done: isQueueFinished(state),
    coverage: {
      from: state.after,
      to: state.before,
      channelsCompleted: state.channelsCompleted,
    },
    errors,
  };
}

function topicSuggestion(topics: Topic[], video: FoundVideo, now: number) {
  const topic = findTopic(topics, video.channelId);
  if (!topic) return {};
  return {
    topic: topic.name,
    tooOldForTopic: isTooOld(topic, video.publishedAt, now) || undefined,
  };
}

function notebooksWith(index: NotebookIndex, videoId: string): string[] | undefined {
  const notebooks = Object.entries(index).filter(([, { videos }]) => videos[videoId]);
  return notebooks.length ? notebooks.map(([name, { title }]) => title ?? name) : undefined;
}

async function collectUploads(client: YouTubeClient, state: FeedState, maxPages: number) {
  const found = new Map<string, FoundVideo>();
  const errors: ChannelFailure[] = [];
  const window = Date.parse(state.before) - Date.parse(state.after);
  const pageSize = window <= SHORT_WINDOW ? 15 : 50;
  let pages = 0;
  let subscriptionPages = 0;

  while (pages < maxPages) {
    if (!state.queue.length) {
      const canLoadMore = subscriptionPages < SUBSCRIPTION_PAGES_PER_BATCH;
      if (state.subscriptionsExhausted || !canLoadMore) break;
      errors.push(...(await loadNextChannels(client, state)));
      subscriptionPages++;
      continue;
    }

    const batch = state.queue.splice(0, maxPages - pages);
    pages += batch.length;
    const unfinished: typeof batch = [];
    await pool(batch, async (channel) => {
      let page: Awaited<ReturnType<YouTubeClient['uploadTitles']>>;
      try {
        page = await client.uploadTitles(channel.uploads, pageSize, channel.pageToken);
      } catch (error) {
        if (!(error instanceof YouTubeError) || isFatal(error)) throw error;
        errors.push({ channelId: channel.id, channel: channel.title, reason: error.reason });
        return;
      }
      for (const { id, title, publishedAt } of page.items) {
        if (id && publishedAt && publishedAt >= state.after && publishedAt <= state.before) {
          found.set(id, { title, channel: channel.title, channelId: channel.id, publishedAt });
        }
      }
      const reachedOlder =
        !page.items.length ||
        page.items.some(({ publishedAt }) => publishedAt && publishedAt < state.after);
      if (page.nextPageToken && !reachedOlder) {
        unfinished.push({ ...channel, pageToken: page.nextPageToken });
      } else {
        state.channelsCompleted++;
      }
    });
    state.queue.unshift(...unfinished);
  }
  return { found, errors };
}

function rememberRecent(state: FeedState, found: Map<string, FoundVideo>): void {
  const recentFrom = new Date(Date.parse(state.before) - OVERLAP).toISOString();
  for (const [id, { publishedAt }] of found) {
    if (publishedAt >= recentFrom) state.recent.push(id);
  }
}

/** Adds durations and views. Beyond the page limit, videos are still returned without them. */
async function withDetails(client: YouTubeClient, found: Map<string, FoundVideo>) {
  const ids = [...found.keys()];
  const pageCount = Math.min(DETAIL_PAGES_PER_BATCH, Math.ceil(ids.length / DETAIL_PAGE_SIZE));
  const idPages = Array.from({ length: pageCount }, (_, i) =>
    ids.slice(i * DETAIL_PAGE_SIZE, (i + 1) * DETAIL_PAGE_SIZE),
  );
  type Details = Awaited<ReturnType<YouTubeClient['durationsAndViews']>>[number];
  const details = new Map<string, Details>();
  await pool(idPages, async (page) => {
    for (const video of await client.durationsAndViews(page)) details.set(video.id, video);
  });

  return [...found].map(([videoId, video]) => {
    const detail = details.get(videoId);
    // Live and scheduled videos have no final duration, so the duration filter leaves them in.
    const live = detail?.live && detail.live !== 'none' ? detail.live : undefined;
    return {
      videoId,
      ...video,
      durationSeconds: live ? undefined : parseDuration(detail?.duration),
      live,
      views: detail?.views,
      url: watchUrl(videoId),
    };
  });
}
