import { parseDuration } from '../lib/duration.ts';
import type { YouTubeClient } from '../youtube/client.ts';
import { YouTubeError, isFatal } from '../youtube/errors.ts';
import { toCount } from '../youtube/mappers.ts';
import {
  isQueueFinished,
  loadNextChannels,
  type ChannelFailure,
  type SubscriptionQueue,
} from './subscription-queue.ts';

const DAY = 86400000;
const UPLOAD_PAGES_PER_BATCH = 6;
const SUBSCRIPTION_PAGES_PER_BATCH = 2;
const DETAIL_PAGE_SIZE = 50;
const MAX_RESULTS = 50;
const DESCRIPTION_LENGTH = 600;
const TITLE_WEIGHT = 3;
const DESCRIPTION_WEIGHT = 1;

export type SearchQuery = {
  keywords: string[];
  match: 'any' | 'all';
  days: number;
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  minViews?: number;
  sort: 'relevance' | 'recent' | 'views';
};

export type SearchState = SubscriptionQueue & {
  query: SearchQuery;
  after: string;
  before: string;
  channelsCompleted: number;
  videosScanned: number;
  unavailableChannels: number;
};

type Candidates = Map<string, { channelId: string; channel?: string }>;
type Match = { keyword: string; inTitle: boolean; inDescription: boolean };
type SearchResult = NonNullable<ReturnType<typeof toResult>>;

export function startSearch(query: SearchQuery, now = Date.now()): SearchState {
  const keywords = [...new Set(query.keywords.map((k) => k.trim()).filter(Boolean))];
  if (!keywords.length) {
    throw new YouTubeError(
      'Provide at least one keyword to start a search. To list everything new without keywords, use get_subscription_feed.',
      'invalid_search',
      400,
    );
  }
  const { minDurationSeconds: min = 0, maxDurationSeconds: max = Infinity } = query;
  if (min > max) {
    throw new YouTubeError(
      'minDurationSeconds must not exceed maxDurationSeconds.',
      'invalid_search',
      400,
    );
  }
  return {
    query: { ...query, keywords },
    after: new Date(now - query.days * DAY).toISOString(),
    before: new Date(now).toISOString(),
    queue: [],
    subscriptionsExhausted: false,
    channelsCompleted: 0,
    videosScanned: 0,
    unavailableChannels: 0,
  };
}

/** Searches the next upload pages. Updates state for the next batch. */
export async function searchBatch(
  client: YouTubeClient,
  state: SearchState,
  maxPages = UPLOAD_PAGES_PER_BATCH,
) {
  const findMatches = keywordMatcher(state.query);
  const { candidates, errors } = await collectCandidates(client, state, findMatches, maxPages);

  const ids = [...candidates.keys()];
  const results: SearchResult[] = [];
  for (let offset = 0; offset < ids.length; offset += DETAIL_PAGE_SIZE) {
    for (const video of await client.videos(ids.slice(offset, offset + DETAIL_PAGE_SIZE))) {
      const result = toResult(video, state, candidates, findMatches);
      if (result) results.push(result);
    }
  }
  results.sort(comparator(state.query.sort));

  return {
    items: results.slice(0, MAX_RESULTS),
    matchedInBatch: results.length,
    returnedInBatch: Math.min(MAX_RESULTS, results.length),
    done: isQueueFinished(state),
    coverage: {
      channelsCompleted: state.channelsCompleted,
      videosScanned: state.videosScanned,
      unavailableChannels: state.unavailableChannels,
      from: state.after,
      to: state.before,
    },
    errors,
  };
}

type Matcher = (title?: string, description?: string) => Match[] | undefined;

/** Ignores case and diacritics. Returns undefined when the text does not satisfy the query. */
function keywordMatcher({ keywords, match }: SearchQuery): Matcher {
  const terms = keywords.map((keyword) => ({ keyword, term: normalize(keyword) }));
  const required = match === 'all' ? terms.length : 1;
  return (title = '', description = '') => {
    const normalizedTitle = normalize(title);
    const normalizedDescription = normalize(description);
    const matches = terms
      .map(({ keyword, term }) => ({
        keyword,
        inTitle: normalizedTitle.includes(term),
        inDescription: normalizedDescription.includes(term),
      }))
      .filter(({ inTitle, inDescription }) => inTitle || inDescription);
    return matches.length >= required ? matches : undefined;
  };
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

async function collectCandidates(
  client: YouTubeClient,
  state: SearchState,
  findMatches: Matcher,
  maxPages: number,
) {
  const candidates: Candidates = new Map();
  const errors: ChannelFailure[] = [];
  let pages = 0;
  let subscriptionPages = 0;

  while (pages < maxPages && subscriptionPages < SUBSCRIPTION_PAGES_PER_BATCH) {
    if (!state.queue.length) {
      if (state.subscriptionsExhausted) break;
      const unavailable = await loadNextChannels(client, state);
      subscriptionPages++;
      state.unavailableChannels += unavailable.length;
      errors.push(...unavailable);
      if (!state.queue.length) continue;
    }

    const channel = state.queue[0];
    pages++;
    let page: Awaited<ReturnType<YouTubeClient['uploadTexts']>>;
    try {
      page = await client.uploadTexts(channel.uploads, channel.pageToken);
    } catch (error) {
      if (!(error instanceof YouTubeError) || isFatal(error)) throw error;
      errors.push({ channelId: channel.id, reason: error.reason });
      state.unavailableChannels++;
      state.queue.shift();
      continue;
    }

    state.videosScanned += page.items.length;
    for (const video of page.items) {
      if (!video.id || video.privacy === 'private') continue;
      // Without a date the video stays a candidate; its details decide.
      if (video.publishedAt && !isInPeriod(video.publishedAt, state)) continue;
      if (findMatches(video.title, video.description)) {
        candidates.set(video.id, { channelId: channel.id, channel: channel.title });
      }
    }

    const entirelyOlder =
      page.items.length > 0 &&
      page.items.every(({ publishedAt }) => publishedAt && publishedAt < state.after);
    if (page.nextPageToken && !entirelyOlder) {
      channel.pageToken = page.nextPageToken;
    } else {
      state.channelsCompleted++;
      state.queue.shift();
    }
  }
  return { candidates, errors };
}

const isInPeriod = (publishedAt: string, { after, before }: SearchState) =>
  publishedAt >= after && publishedAt <= before;

/** Checks the current video details, which can differ from the playlist entry. */
function toResult(
  video: Awaited<ReturnType<YouTubeClient['videos']>>[number],
  state: SearchState,
  candidates: Candidates,
  findMatches: Matcher,
) {
  const { publishedAt } = video;
  if (!publishedAt || !isInPeriod(publishedAt, state) || video.privacy === 'private') return;
  const matches = findMatches(video.title, video.description);
  if (!matches) return;

  const { minDurationSeconds, maxDurationSeconds, minViews } = state.query;
  const durationSeconds = parseDuration(video.duration);
  const viewCount = toCount(video.statistics?.viewCount);
  if (!isWithin(durationSeconds, minDurationSeconds, maxDurationSeconds)) return;
  if (!isWithin(viewCount, minViews)) return;

  const candidate = candidates.get(video.id);
  return {
    videoId: video.id,
    title: video.title,
    description: video.description?.slice(0, DESCRIPTION_LENGTH),
    channel: video.channel ?? candidate?.channel,
    channelId: candidate?.channelId,
    publishedAt,
    durationSeconds,
    viewCount,
    matchedKeywords: matches.map(({ keyword }) => keyword),
    relevance: relevance(matches),
    url: video.url,
  };
}

/** An unknown value passes only when there is no limit to compare it with. */
function isWithin(value: number | undefined, min?: number, max?: number): boolean {
  if (min === undefined && max === undefined) return true;
  if (value === undefined || !Number.isFinite(value)) return false;
  return value >= (min ?? -Infinity) && value <= (max ?? Infinity);
}

function relevance(matches: Match[]): number {
  return matches.reduce(
    (score, { inTitle, inDescription }) =>
      score + (inTitle ? TITLE_WEIGHT : 0) + (inDescription ? DESCRIPTION_WEIGHT : 0),
    0,
  );
}

function comparator(sort: SearchQuery['sort']) {
  const primary = {
    views: (a: SearchResult, b: SearchResult) => (b.viewCount ?? -1) - (a.viewCount ?? -1),
    relevance: (a: SearchResult, b: SearchResult) => b.relevance - a.relevance,
    recent: () => 0,
  }[sort];
  return (a: SearchResult, b: SearchResult) =>
    primary(a, b) ||
    b.publishedAt.localeCompare(a.publishedAt) ||
    a.videoId.localeCompare(b.videoId);
}
