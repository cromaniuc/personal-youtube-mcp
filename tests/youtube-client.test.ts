import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeClient } from '../src/youtube/client.ts';
import { YouTubeError } from '../src/youtube/errors.ts';
import { json, mockFetch } from './helpers/http.ts';

const owner = 'UC1234567890123456789012';

test('lists owned playlists with privacy and pagination', async () => {
  const c = youtubeClient(
    'fake',
    mockFetch((u, init) => {
      assert.equal(u.pathname, '/youtube/v3/playlists');
      assert.equal(u.searchParams.get('mine'), 'true');
      assert.equal(u.searchParams.get('pageToken'), 'page2');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake');
      return json({
        items: [
          {
            id: 'PLtest',
            snippet: { title: 'private' },
            status: { privacyStatus: 'private' },
            contentDetails: { itemCount: 104 },
          },
        ],
        nextPageToken: 'next',
        pageInfo: { totalResults: 9 },
      });
    }),
  );
  const r = await c.playlists(50, 'page2');
  assert.equal(r.items[0].privacy, 'private');
  assert.equal(r.items[0].count, 104);
  assert.equal(r.nextPageToken, 'next');
});
test('reads entries only after verifying ownership', async () => {
  let calls = 0;
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      calls++;
      if (u.pathname.endsWith('/playlists'))
        return json({ items: [{ id: 'PLtest', snippet: { channelId: owner } }] });
      assert.equal(u.pathname, '/youtube/v3/playlistItems');
      assert.equal(u.searchParams.get('playlistId'), 'PLtest');
      return json({
        items: [{ snippet: { title: 'test' }, contentDetails: { videoId: '12345678901' } }],
        nextPageToken: 'p2',
      });
    }),
  );
  const r = await c.playlistVideos('PLtest', owner, 50);
  assert.equal(calls, 2);
  assert.equal(r.items[0].url, 'https://www.youtube.com/watch?v=12345678901');
  assert.equal(r.nextPageToken, 'p2');
});
test('does not request entries of a non-owned playlist', async () => {
  let calls = 0;
  const c = youtubeClient(
    'fake',
    mockFetch(() => {
      calls++;
      return json({ items: [{ snippet: { channelId: 'not-owner' } }] });
    }),
  );
  await assert.rejects(() => c.playlistVideos('PLother', owner, 50), /not authorized/);
  assert.equal(calls, 1);
});
test('distinguishes quota errors from auth errors', async () => {
  const c = youtubeClient(
    'fake',
    mockFetch(() => json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403)),
  );
  await assert.rejects(
    () => c.playlists(50),
    (e: unknown) => e instanceof YouTubeError && e.reason === 'quotaExceeded',
  );
});
test('batch video details are deduplicated and omit missing IDs', async () => {
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      assert.equal(u.searchParams.get('id'), '12345678901,abcdefghijk');
      return json({
        items: [
          { id: '12345678901', snippet: { title: 'one' }, contentDetails: { duration: 'PT5M' } },
        ],
      });
    }),
  );
  const r = await c.videos(['12345678901', '12345678901', 'abcdefghijk']);
  assert.equal(r.length, 1);
  assert.equal(r[0].duration, 'PT5M');
});
test('loads recent uploads from another channel without weakening playlist ownership', async () => {
  const channelId = 'UCabcdefghijklmnopqrstuv';
  const calls: string[] = [];
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      calls.push(u.pathname);
      if (u.pathname.endsWith('/channels')) {
        assert.equal(u.searchParams.get('id'), channelId);
        assert.equal(u.searchParams.get('mine'), null);
        return json({
          items: [
            {
              id: channelId,
              snippet: { title: 'Subscribed channel' },
              contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } },
            },
          ],
        });
      }
      assert.equal(u.pathname, '/youtube/v3/playlistItems');
      assert.equal(u.searchParams.get('playlistId'), 'UUabcdefghijklmnopqrstuv');
      assert.equal(u.searchParams.get('pageToken'), 'older');
      assert.equal(u.searchParams.get('maxResults'), '10');
      return json({
        items: [
          {
            snippet: { title: 'Upload', publishedAt: '2026-12-27T09:00:00Z' },
            contentDetails: { videoId: '12345678901', videoPublishedAt: '2026-12-25T10:00:00Z' },
          },
        ],
        nextPageToken: 'next',
      });
    }),
  );
  const r = await c.channelVideos(channelId, 10, 'older');
  assert.equal(calls.length, 2);
  assert.equal(r.channelTitle, 'Subscribed channel');
  assert.equal(r.items[0].channelId, channelId);
  assert.equal(r.items[0].publishedAt, '2026-12-25T10:00:00Z');
  assert.ok(!('addedAt' in r.items[0]));
  assert.equal(r.items[0].url, 'https://www.youtube.com/watch?v=12345678901');
  assert.equal(r.nextPageToken, 'next');
});
test('rejects missing channels and missing uploads without reading any playlist', async () => {
  const channelId = 'UCabcdefghijklmnopqrstuv';
  let calls = 0;
  const absent = youtubeClient(
    'fake',
    mockFetch(() => {
      calls++;
      return json({ items: [] });
    }),
  );
  await assert.rejects(
    () => absent.channelVideos(channelId, 10),
    (e: unknown) => e instanceof YouTubeError && e.reason === 'channel_not_found',
  );
  const noUploads = youtubeClient(
    'fake',
    mockFetch(() => {
      calls++;
      return json({ items: [{ id: channelId }] });
    }),
  );
  await assert.rejects(
    () => noUploads.channelVideos(channelId, 10),
    (e: unknown) => e instanceof YouTubeError && e.reason === 'uploads_unavailable',
  );
  assert.equal(calls, 2);
});
test('resolves channel details by handle', async () => {
  const channelId = 'UCabcdefghijklmnopqrstuv';
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      assert.equal(u.searchParams.get('forHandle'), '@example');
      assert.equal(u.searchParams.get('id'), null);
      return json({
        items: [
          {
            id: channelId,
            snippet: { title: 'Example', description: 'About', customUrl: '@example' },
            statistics: { subscriberCount: '100' },
          },
        ],
      });
    }),
  );
  const r = await c.channelDetails('@example');
  assert.equal(r.channelId, channelId);
  assert.equal(r.handle, '@example');
  assert.equal(r.statistics?.subscriberCount, '100');
});
test('merges recent uploads by publication date with per-channel failures and deduplicated IDs', async () => {
  const a = 'UCabcdefghijklmnopqrstuv',
    b = 'UCABCDEFGHIJKLMNOPQRSTUV',
    missing = 'UC1234567890123456789012',
    inaccessible = 'UCzzzzzzzzzzzzzzzzzzzzzz';
  let calls = 0;
  const c = youtubeClient(
    'fake',
    mockFetch((u) => {
      calls++;
      if (u.pathname.endsWith('/channels')) {
        assert.equal(u.searchParams.get('id'), [a, b, missing, inaccessible].join(','));
        return json({
          items: [a, b, inaccessible].map((id) => ({
            id,
            snippet: { title: id },
            contentDetails: { relatedPlaylists: { uploads: `UU${id.slice(2)}` } },
          })),
        });
      }
      assert.equal(u.searchParams.get('maxResults'), '5');
      const id = u.searchParams.get('playlistId');
      if (id === `UU${inaccessible.slice(2)}`)
        return json({ error: { errors: [{ reason: 'playlistNotFound' }] } }, 404);
      return json({
        items: [
          {
            contentDetails: {
              videoId: id === `UU${a.slice(2)}` ? '12345678901' : 'abcdefghijk',
              videoPublishedAt:
                id === `UU${a.slice(2)}` ? '2026-12-25T10:00:00Z' : '2026-12-27T10:00:00Z',
            },
          },
        ],
        nextPageToken: 'older',
      });
    }),
  );
  const r = await c.recentChannelVideos([a, b, a, missing, inaccessible], 5);
  assert.equal(calls, 4);
  assert.deepEqual(
    r.items.map((v) => v.channelId),
    [b, a],
  );
  assert.equal(r.channels[0].nextPageToken, 'older');
  assert.equal(r.channels[2].error, 'channel_not_found');
  assert.equal(r.channels[3].error, 'playlistNotFound');
});
