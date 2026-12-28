import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedBatch, startFeed } from '../src/services/subscription-feed.ts';
import type { FeedCheckpoint } from '../src/storage/feed-checkpoint.ts';
import { tokenCache } from '../src/lib/token-cache.ts';
import { youtubeClient } from '../src/youtube/client.ts';
import { YouTubeError } from '../src/youtube/errors.ts';

const now = Date.parse('2026-12-27T17:00:00Z');
const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600000).toISOString();
const chan = (n: number) => `UC${String(n).padStart(22, '0')}`;
const vid = (n: number, k: number) => `v${String(n).padStart(5, '0')}${String(k).padStart(5, '0')}`;

function service(
  channels: number,
  uploads: (n: number, page: number) => { items: number[]; more?: boolean } | number,
  durations: (id: string) => object = () => ({}),
) {
  const s = { calls: 0 };
  const client = youtubeClient('t', (async (input: string) => {
    s.calls++;
    const u = new URL(input),
      p = u.searchParams,
      page = Number(p.get('pageToken') || 0);
    if (u.pathname.endsWith('/subscriptions'))
      return Response.json({
        items: Array.from({ length: Math.min(50, channels - page) }, (_, i) => ({
          snippet: { resourceId: { channelId: chan(page + i) } },
        })),
        nextPageToken: page + 50 < channels ? String(page + 50) : undefined,
      });
    if (u.pathname.endsWith('/channels'))
      return Response.json({
        items: p
          .get('id')!
          .split(',')
          .map((id) => ({
            id,
            snippet: { title: `C${Number(id.slice(2))}` },
            contentDetails: { relatedPlaylists: { uploads: `UU${id.slice(2)}` } },
          })),
      });
    if (u.pathname.endsWith('/playlistItems')) {
      const n = Number(p.get('playlistId')!.slice(2)),
        r = uploads(n, page);
      if (typeof r === 'number')
        return Response.json(
          { error: { errors: [{ reason: r === 403 ? 'quotaExceeded' : 'playlistNotFound' }] } },
          { status: r },
        );
      return Response.json({
        items: r.items.map((h, k) => ({
          snippet: { title: 't' },
          contentDetails: { videoId: vid(n, page * 100 + k), videoPublishedAt: at(h) },
        })),
        nextPageToken: r.more ? String(page + 1) : undefined,
      });
    }
    return Response.json({
      items: p
        .get('id')!
        .split(',')
        .map((id) => ({
          id,
          snippet: { liveBroadcastContent: 'none' },
          contentDetails: { duration: 'PT15M' },
          statistics: { viewCount: '7' },
          ...durations(id),
        })),
    });
  }) as unknown as typeof fetch);
  return { s, client };
}

test('covers 90 channels in three calls, each within the free subrequest limit', async () => {
  const { s, client } = service(90, () => ({ items: [1, 20], more: true }));
  const state = startFeed({ hours: 10 }, null, now),
    ids = new Set<string>();
  let calls = 0,
    done = false;
  while (!done) {
    s.calls = 0;
    const r = await feedBatch(client, state);
    r.items.forEach((i) => ids.add(i.videoId));
    done = r.done;
    calls++;
    assert.ok(s.calls + 1 <= 50);
  }
  assert.equal(calls, 3);
  assert.equal(ids.size, 90);
  assert.equal(state.channelsCompleted, 90);
});

test('keeps paging a busy channel, sorts by date and reports unavailable channels', async () => {
  const { client } = service(3, (n, page) =>
    n === 0
      ? page === 0
        ? { items: [3, 4], more: true }
        : { items: [5, 30], more: true }
      : n === 1
        ? 404
        : { items: [1] },
  );
  const r = await feedBatch(client, startFeed({ hours: 10 }, null, now));
  assert.equal(r.done, true);
  assert.deepEqual(
    r.items.map((i) => i.publishedAt),
    [at(1), at(3), at(4), at(5)],
  );
  assert.deepEqual(
    r.errors.map((e) => e.reason),
    ['playlistNotFound'],
  );
  assert.equal(r.items[0].durationSeconds, 900);
  assert.equal(r.items[0].views, 7);
});

test('duration filter hides short clips but keeps live videos', async () => {
  const { client } = service(
    1,
    () => ({ items: [1, 2, 3] }),
    (id) =>
      id.endsWith('0')
        ? { contentDetails: { duration: 'PT45S' } }
        : id.endsWith('1')
          ? { snippet: { liveBroadcastContent: 'live' }, contentDetails: { duration: 'P0D' } }
          : {},
  );
  const r = await feedBatch(client, startFeed({ hours: 10, minDurationSeconds: 181 }, null, now));
  assert.equal(r.items.length, 2);
  assert.equal(r.hiddenByDuration, 1);
  assert.equal(r.items[0].live, 'live');
});

test('quota exhaustion stops the feed instead of looking like an empty one', async () => {
  const { client } = service(2, () => 403);
  await assert.rejects(
    () => feedBatch(client, startFeed({ hours: 10 }, null, now)),
    (e: unknown) => e instanceof YouTubeError && e.reason === 'quotaExceeded',
  );
});

test('access tokens are reused until shortly before expiry', () => {
  let time = 0;
  const cache = tokenCache(() => time);
  cache.set('r', 'a', 3600);
  assert.equal(cache.get('r'), 'a');
  time = 3300_000;
  assert.equal(cache.get('r'), undefined);
  cache.set('r', 'a', undefined);
  assert.equal(cache.get('r'), undefined);
});

test('defaults to 10 minutes; zero shows everything', async () => {
  const { client } = service(
    1,
    () => ({ items: [1, 2] }),
    (id) =>
      id.endsWith('0')
        ? { contentDetails: { duration: 'PT9M59S' } }
        : { contentDetails: { duration: 'PT10M' } },
  );
  const short = await feedBatch(client, startFeed({}, null, now));
  assert.equal(short.items.length, 1);
  assert.equal(short.hiddenByDuration, 1);
  assert.equal(
    (await feedBatch(client, startFeed({ minDurationSeconds: 0 }, null, now))).items.length,
    2,
  );
});

test('continues from the last check, catches late arrivals and repeats nothing', async () => {
  const { client } = service(1, () => ({ items: [1, 5.5, 5.8, 7] }));
  const checkpoint: FeedCheckpoint = { at: at(5), seen: [vid(0, 2)] };
  const state = startFeed({}, checkpoint, now),
    r = await feedBatch(client, state);
  assert.deepEqual(
    r.items.map((i) => i.publishedAt),
    [at(1), at(5.5)],
  );
  assert.equal(r.previousCheck, at(5));
  assert.equal(state.advances, true);
  assert.deepEqual(state.recent, [vid(0, 0)]);
});

test('only a look that covers the gap moves the checkpoint', () => {
  const last: FeedCheckpoint = { at: at(20), seen: ['x'] };
  assert.equal(startFeed({ hours: 2 }, last, now).advances, false);
  assert.equal(startFeed({ hours: 24 }, last, now).advances, true);
  assert.deepEqual(
    startFeed({ hours: 24 }, last, now).seen,
    [],
    'an explicit period repeats what was already shown',
  );
  assert.equal(startFeed({ minDurationSeconds: 1800 }, last, now).advances, false);
  assert.equal(startFeed({}, null, now).after, at(24));
  const old = startFeed({}, { at: at(400), seen: [] }, now);
  assert.equal(old.after, at(168));
  assert.equal(old.truncated, true);
  assert.equal(old.advances, true);
});

test('topics set the minimum duration and are suggested, saved videos are marked', async () => {
  const { client } = service(
    3,
    () => ({ items: [100] }),
    () => ({ contentDetails: { duration: 'PT5M' } }),
  );
  const topic = {
    name: 'Spanish',
    channels: [{ channelId: chan(0) }],
    maxAgeDays: 3,
    minDurationSeconds: 180,
    period: 'permanent' as const,
    maxSources: 50,
  };
  const library = {
    topics: [topic],
    index: { 'notebooks/x': { title: 'Saved', at: 0, videos: { [vid(0, 0)]: 'source' } } },
  };
  const result = await feedBatch(client, startFeed({ hours: 168 }, null, now), library);
  assert.equal(result.hiddenByDuration, 2);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].topic, 'Spanish');
  assert.equal(result.items[0].tooOldForTopic, true);
  assert.deepEqual(result.items[0].savedIn, ['Saved']);

  const all = await feedBatch(
    client,
    startFeed({ hours: 168, minDurationSeconds: 0 }, null, now),
    library,
  );
  assert.equal(all.items.length, 3);
  assert.equal(all.items.filter((item) => 'topic' in item).length, 1);
});
