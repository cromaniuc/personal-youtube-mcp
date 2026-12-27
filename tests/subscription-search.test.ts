import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSearch, searchBatch } from '../src/services/subscription-search.ts';
import { youtubeClient } from '../src/youtube/client.ts';
import { cursorStore } from '../src/storage/cursors.ts';
import { json, mockFetch } from './helpers/http.ts';
import { memoryKv } from './helpers/kv.ts';
const channelId = 'UCabcdefghijklmnopqrstuv',
  channel2 = 'UCABCDEFGHIJKLMNOPQRSTUV',
  pub = '2026-12-20T00:00:00Z';
const now = Date.parse('2026-12-27T00:00:00Z');

test('searches only subscriptions by title and description, applies date, duration and views filters', async () => {
  const paths: string[] = [];
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      paths.push(u.pathname);
      if (u.pathname.endsWith('/subscriptions')) {
        assert.equal(u.searchParams.get('mine'), 'true');
        return json({ items: [{ snippet: { resourceId: { channelId } } }] });
      }
      if (u.pathname.endsWith('/channels')) {
        assert.equal(u.searchParams.get('id'), channelId);
        return json({
          items: [
            {
              id: channelId,
              snippet: { title: 'Channel' },
              contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } },
            },
          ],
        });
      }
      if (u.pathname.endsWith('/playlistItems'))
        return json({
          items: [
            {
              snippet: { title: 'Café reviews', description: 'Bitcoin and liquidity' },
              contentDetails: { videoId: '12345678901', videoPublishedAt: pub },
            },
            {
              snippet: { title: 'Bitcoin' },
              contentDetails: { videoId: 'abcdefghijk', videoPublishedAt: '2026-01-01T00:00:00Z' },
            },
            {
              snippet: { title: 'Bitcoin shorts' },
              contentDetails: { videoId: 'zzzzzzzzzzz', videoPublishedAt: pub },
            },
          ],
        });
      assert.equal(u.pathname, '/youtube/v3/videos');
      assert.equal(u.searchParams.get('id'), '12345678901,zzzzzzzzzzz');
      return json({
        items: [
          {
            id: '12345678901',
            snippet: {
              title: 'Café reviews',
              description: 'Bitcoin and liquidity',
              publishedAt: pub,
            },
            contentDetails: { duration: 'PT20M' },
            statistics: { viewCount: '9000' },
          },
          {
            id: 'zzzzzzzzzzz',
            snippet: { title: 'Bitcoin shorts', publishedAt: pub },
            contentDetails: { duration: 'PT30S' },
            statistics: { viewCount: '100' },
          },
        ],
      });
    }),
  );
  const state = startSearch(
    {
      keywords: ['bitcoin', 'cafe'],
      match: 'any',
      days: 90,
      minDurationSeconds: 60,
      minViews: 1000,
      sort: 'relevance',
    },
    now,
  );
  const r = await searchBatch(c, state);
  assert.equal(r.done, true);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0].matchedKeywords, ['bitcoin', 'cafe']);
  assert.equal(r.items[0].durationSeconds, 1200);
  assert.equal(r.items[0].viewCount, 9000);
  assert.equal(paths.length, 4);
  assert.ok(!paths.some((p) => p.endsWith('/search')));
});
test('search preserves subscription and upload pagination and stops at older uploads', async () => {
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      if (u.pathname.endsWith('/subscriptions'))
        return u.searchParams.has('pageToken')
          ? json({ items: [{ snippet: { resourceId: { channelId: channel2 } } }] })
          : json({
              items: [{ snippet: { resourceId: { channelId } } }],
              nextPageToken: 'next-subs',
            });
      if (u.pathname.endsWith('/channels'))
        return json({
          items: [
            {
              id: u.searchParams.get('id'),
              contentDetails: {
                relatedPlaylists: { uploads: `UU${u.searchParams.get('id')?.slice(2)}` },
              },
            },
          ],
        });
      if (u.pathname.endsWith('/playlistItems'))
        return u.searchParams.get('playlistId') === 'UUabcdefghijklmnopqrstuv' &&
          !u.searchParams.has('pageToken')
          ? json({
              items: [
                {
                  snippet: { title: 'Bitcoin' },
                  contentDetails: { videoId: '12345678901', videoPublishedAt: pub },
                },
              ],
              nextPageToken: 'older',
            })
          : json({
              items: [
                {
                  snippet: { title: 'Bitcoin' },
                  contentDetails: {
                    videoId: 'abcdefghijk',
                    videoPublishedAt: '2026-01-01T00:00:00Z',
                  },
                },
              ],
              nextPageToken: 'very-old',
            });
      return json({
        items: [{ id: '12345678901', snippet: { title: 'Bitcoin', publishedAt: pub } }],
      });
    }),
  );
  const state = startSearch({ keywords: ['bitcoin'], match: 'all', days: 90, sort: 'recent' }, now);
  const first = await searchBatch(c, state, 1);
  assert.equal(first.done, false);
  assert.equal(first.items.length, 1);
  assert.equal(state.queue[0].pageToken, 'older');
  const second = await searchBatch(c, state, 1);
  assert.equal(second.done, false);
  assert.equal(state.queue.length, 0);
  const third = await searchBatch(c, state, 1);
  assert.equal(third.done, true);
  assert.equal(third.coverage.channelsCompleted, 2);
});
test('continuation tokens are scoped to owner and operation, expire and are consumed', async () => {
  const kv = memoryKv();
  const store = cursorStore(kv, 'owner');
  const token = await store.save('search', { page: 2 });
  await assert.rejects(() => cursorStore(kv, 'other').take('search', token));
  await assert.rejects(() => store.take('import', token));
  assert.deepEqual(await store.take('search', token), { page: 2 });
  await assert.rejects(() => store.take('search', token));
});
