import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSources, importNotebooks } from '../src/services/notebook-import.ts';
import { notebookClient } from '../src/notebooks/client.ts';
import { cursorStore } from '../src/storage/cursors.ts';
import { notebookIndexStore } from '../src/storage/notebook-index.ts';
import { memoryKv } from './helpers/kv.ts';

const uuid = (n: number) => `660e8400-e29b-41d4-a716-${String(n).padStart(12, '0')}`;
const nb = (n: number) => `notebooks/${uuid(n)}`;
const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const A = 'aaaaaaaaaaa',
  B = 'bbbbbbbbbbb',
  C = 'ccccccccccc';
type Src = { id: string; state?: string };

/** In-memory Notebook service that counts reads and writes. */
function world(count: number, sources: Record<string, Src[]> = {}) {
  const w = {
    notebooks: Array.from({ length: count }, (_, i) => ({ name: nb(i), displayName: `N${i}` })),
    sources,
    reads: [] as string[],
    writes: 0,
    failAfter: Infinity,
  };
  const fetcher = (async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname.slice(4),
      json = (d: unknown, status = 200) => Response.json(d, { status });
    if (init?.method === 'POST') {
      w.writes++;
      const body = JSON.parse(String(init.body));
      if (path === 'notebooks') {
        const made = { name: nb(1000 + w.writes), displayName: body.display_name };
        w.notebooks.push(made);
        return json(made);
      }
      const parent = path.replace('/sources', '');
      (w.sources[parent] ??= []).push({ id: body.web_content.url.slice(-11), state: 'PROCESSING' });
      return json({ name: `${parent}/sources/${uuid(w.writes)}`, state: 'PROCESSING' });
    }
    if (path === 'notebooks') return json({ notebooks: w.notebooks });
    if (w.reads.length >= w.failAfter) return json({}, 429);
    const parent = path.replace('/sources', '');
    w.reads.push(parent);
    return json({
      sources: (w.sources[parent] ?? []).map((s, i) => ({
        name: `${parent}/sources/${uuid(i)}`,
        displayName: watch(s.id),
        mimeType: 'video/vnd.youtube.yt',
        state: s.state ?? 'ACTIVE',
      })),
    });
  }) as unknown as typeof fetch;
  const kv = memoryKv();
  const client = notebookClient('t', undefined, fetcher),
    cursors = cursorStore(kv, 'o'),
    store = notebookIndexStore(kv, 'o');
  const run = async (input: { title: string; videos: string[] }[], options = {}) =>
    (await importNotebooks(client, input, options, { cursors, index: store })) as any;
  const finish = async (input: { title: string; videos: string[] }[], options = {}) => {
    let r = await run(input, options);
    while (r.status === 'SCANNING')
      r = await run(input, { continuationToken: r.continuationToken });
    return r;
  };
  return { w, run, finish, client, store };
}

test('a failed source neither blocks other imports nor counts as a duplicate', async () => {
  const { finish, w } = world(1, { [nb(0)]: [{ id: A, state: 'FAILED' }] });
  const r = await finish([{ title: 'x', videos: [A, B] }]);
  assert.equal(r.notebooks[0].sourceRequestsAccepted, 2);
  assert.equal(w.writes, 3);
});

test('large accounts are scanned across calls, and later imports use the index', async () => {
  const { run, finish, w } = world(61, { [nb(60)]: [{ id: A }] });
  const first = await run([{ title: 'x', videos: [A, B] }]);
  assert.equal(first.status, 'SCANNING');
  assert.equal(w.writes, 0);
  assert.ok(w.reads.length <= 46);
  const second = await run([{ title: 'x', videos: [A, B] }], {
    continuationToken: first.continuationToken,
  });
  assert.equal(second.notebooks[0].skippedDuplicates[0].notebookTitle, 'N60');
  assert.equal(new Set(w.reads).size, w.reads.length);
  w.reads.length = 0;
  const later = await finish([{ title: 'y', videos: [A, C] }]);
  assert.equal(later.notebooks[0].skippedDuplicates.length, 1);
  assert.deepEqual(w.reads, [nb(60)], 'only the matching notebook is confirmed live');
});

test('several notebooks share one scan', async () => {
  const { finish, w } = world(30);
  const r = await finish([
    { title: 'x', videos: [A] },
    { title: 'y', videos: [B] },
    { title: 'z', videos: [C] },
  ]);
  assert.deepEqual(
    r.notebooks.map((n: any) => n.status),
    ['CREATED', 'CREATED', 'CREATED'],
  );
  assert.equal(w.reads.length, 30);
  assert.equal(w.writes, 6);
});

test('rate limiting pauses without writing and keeps progress', async () => {
  const { run, w } = world(20);
  w.failAfter = 12;
  const paused = await run([{ title: 'x', videos: [A] }]);
  assert.equal(paused.status, 'SCAN_PAUSED');
  assert.equal(paused.retryAfterSeconds, 60);
  assert.equal(w.writes, 0);
  w.failAfter = Infinity;
  const r = await run([{ title: 'x', videos: [A] }], {
    continuationToken: paused.continuationToken,
  });
  assert.equal(r.status, 'DONE');
  assert.equal(w.reads.length, 20);
});

test('stale index hits are confirmed live; deleted notebooks are forgotten', async () => {
  const { finish, w } = world(2, { [nb(0)]: [{ id: A }], [nb(1)]: [{ id: B }] });
  await finish([{ title: 'x', videos: [C] }]);
  w.sources[nb(0)] = [];
  w.notebooks = w.notebooks.filter((n) => n.name !== nb(1));
  const r = await finish([{ title: 'y', videos: [A, B] }]);
  assert.equal(r.notebooks[0].sourceRequestsAccepted, 2);
});

test('fullRescan sees sources added by hand', async () => {
  const { finish, w } = world(2);
  await finish([{ title: 'x', videos: [C] }]);
  w.sources[nb(0)] = [{ id: A }];
  assert.equal(
    (await finish([{ title: 'y', videos: [A] }], { fullRescan: true })).notebooks[0].status,
    'ALL_ALREADY_INCLUDED',
  );
});

test('continuation requires the same request', async () => {
  const { run } = world(61);
  const first = await run([{ title: 'x', videos: [A] }]);
  await assert.rejects(
    () => run([{ title: 'x', videos: [B] }], { continuationToken: first.continuationToken }),
    /original titles/,
  );
});

test('adding to a notebook retries failed videos and skips present ones', async () => {
  const { client, store, w } = world(1, { [nb(0)]: [{ id: A, state: 'FAILED' }, { id: B }] });
  const r = await addSources(client, nb(0), [A, B], store);
  assert.equal(r.status, 'ADDED');
  assert.deepEqual(r.alreadyPresent, [watch(B)]);
  assert.equal(w.writes, 1);
  assert.equal((await addSources(client, nb(0), [A, B], store)).status, 'ALL_ALREADY_INCLUDED');
});
