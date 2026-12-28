import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notebookClient } from '../src/notebooks/client.ts';
import { NotebookError } from '../src/notebooks/errors.ts';
import { canonicalYouTubeUrl } from '../src/notebooks/video-urls.ts';
import { json, mockFetch } from './helpers/http.ts';
const notebookName = 'notebooks/550e8400-e29b-41d4-a716-446655440000';
const sourceName = `${notebookName}/sources/770e8400-e29b-41d4-a716-446655440111`;

test('normalizes YouTube links and rejects arbitrary URLs, playlists and credentials', () => {
  const canonical = 'https://www.youtube.com/watch?v=12345678901';
  for (const video of [
    '12345678901',
    'https://youtu.be/12345678901?t=12',
    'https://m.youtube.com/watch?v=12345678901&list=PLabc',
    'https://www.youtube.com/shorts/12345678901',
  ])
    assert.equal(canonicalYouTubeUrl(video), canonical);
  for (const video of [
    'https://youtube.com.evil.example/watch?v=12345678901',
    'https://evil.example/12345678901',
    'https://youtube.com@evil.example/watch?v=12345678901',
    'https://user@youtube.com/watch?v=12345678901',
    'http://youtube.com/watch?v=12345678901',
    'https://youtube.com/playlist?list=PLabc',
    'https://www.youtube.com/watch?v=12345678901&v=abcdefghijk',
  ])
    assert.throws(() => canonicalYouTubeUrl(video), NotebookError);
});
test('creates only one notebook, deduplicates sources and returns partial source results without retry', async () => {
  const calls: string[] = [];
  const c = notebookClient(
    'fake',
    'quota-project',
    mockFetch((u, init) => {
      assert.equal(u.origin, 'https://notebook.googleapis.com');
      assert.equal(new Headers(init?.headers).get('x-goog-user-project'), 'quota-project');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      calls.push(u.pathname);
      if (u.pathname === '/v1/notebooks')
        return json({ name: notebookName, displayName: 'Research' });
      assert.equal(u.pathname, `/v1/${notebookName}/sources`);
      const { web_content } = JSON.parse(String(init?.body));
      return web_content.url.endsWith('12345678901')
        ? json({ name: sourceName, state: 'PROCESSING' })
        : json({ error: { message: 'do not expose sensitive details' } }, 400);
    }),
  );
  const r = await c.createNotebookWithSources('Research', [
    '12345678901',
    'https://youtu.be/12345678901',
    'abcdefghijk',
  ]);
  assert.equal(calls.length, 3);
  assert.equal(r.notebookName, notebookName);
  assert.equal(r.sourceRequestsAccepted, 1);
  assert.equal(r.sourceRequestsFailedOrSkipped, 1);
  assert.equal(r.sources[0].source?.state, 'PROCESSING');
  assert.ok(!JSON.stringify(r).includes('sensitive details'));
});
test('validates every source before creating a notebook and restricts notebook resource paths', async () => {
  let calls = 0;
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch(() => {
      calls++;
      return json({});
    }),
  );
  await assert.rejects(
    () => c.createNotebookWithSources('Test', ['12345678901', 'https://evil.example']),
    NotebookError,
  );
  await assert.rejects(() => c.listSources('notebooks/../../evil', 50), NotebookError);
  assert.equal(calls, 0);
});
test('returns source metadata and pagination with no transcript content', async () => {
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch((u, init) => {
      assert.equal(u.pathname, `/v1/${notebookName}/sources`);
      assert.equal(u.searchParams.get('pageSize'), '10');
      assert.equal(u.searchParams.get('pageToken'), 'older');
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('x-goog-user-project'), null);
      return json({
        sources: [
          {
            name: sourceName,
            state: 'ACTIVE',
            originalUrl: 'https://www.youtube.com/watch?v=12345678901',
            textContent: { content: 'not returned' },
          },
        ],
        nextPageToken: 'next',
      });
    }),
  );
  const r = await c.listSources(notebookName, 10, 'older');
  assert.equal(r.sources[0].state, 'ACTIVE');
  assert.equal(r.nextPageToken, 'next');
  assert.ok(!JSON.stringify(r).includes('not returned'));
});
test('stops source creation after rate limit, preserving notebook and skipped entries', async () => {
  let calls = 0;
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch((u) => {
      calls++;
      return u.pathname === '/v1/notebooks' ? json({ name: notebookName }) : json({}, 429);
    }),
  );
  const r = await c.createNotebookWithSources('Test', ['12345678901', 'abcdefghijk']);
  assert.equal(calls, 2);
  assert.equal(r.notebookName, notebookName);
  assert.equal(r.sourceRequestsAccepted, 0);
  assert.equal(r.sources[1].state, 'NOT_ATTEMPTED');
});

test('reads every source page, skips failed sources and understands URLs held in the display name', async () => {
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch((u) =>
      u.searchParams.has('pageToken')
        ? json({
            sources: [
              {
                name: `${sourceName}`,
                originalUrl: 'https://www.youtube.com/embed/12345678901',
                state: 'ACTIVE',
                mimeType: 'video/vnd.youtube.yt',
              },
            ],
          })
        : json({
            sources: [
              {
                name: sourceName,
                displayName: 'https://www.youtube.com/watch?v=_2XsagxPhXA',
                mimeType: 'video/vnd.youtube.yt',
                state: 'FAILED',
                error: { code: 13 },
              },
              {
                name: sourceName,
                displayName: 'https://www.youtube.com/watch?v=abcdefghijk',
                mimeType: 'video/vnd.youtube.yt',
                state: 'PROCESSING',
              },
              {
                name: sourceName,
                displayName: 'notes.pdf',
                mimeType: 'application/pdf',
                state: 'PROCESSING',
              },
            ],
            nextPageToken: 'p2',
          }),
    ),
  );
  assert.deepEqual(Object.keys((await c.readSources(notebookName)).videos).sort(), [
    '12345678901',
    'abcdefghijk',
  ]);
});
test('fails closed on a processing video that cannot be identified', async () => {
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch(() =>
      json({
        sources: [{ name: sourceName, state: 'PROCESSING', mimeType: 'video/vnd.youtube.yt' }],
      }),
    ),
  );
  await assert.rejects(
    () => c.readSources(notebookName),
    (e: unknown) => e instanceof NotebookError && e.reason === 'notebook_scan_processing',
  );
});
test('explains a failed transcript', async () => {
  const c = notebookClient(
    'fake',
    undefined,
    mockFetch(() =>
      json({ sources: [{ name: sourceName, state: 'FAILED', error: { code: 13 } }] }),
    ),
  );
  assert.match((await c.listSources(notebookName, 50)).sources[0].hint ?? '', /transcript/);
});
