import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notebookClient } from '../src/notebooks/client.ts';
import { addVideosToTopic, isTooOld, notebookTitle, saveTopic } from '../src/services/topics.ts';
import { notebookIndexStore } from '../src/storage/notebook-index.ts';
import { topicStore, type Topic } from '../src/storage/topics.ts';
import { json, mockFetch } from './helpers/http.ts';
import { memoryKv } from './helpers/kv.ts';

const december = Date.parse('2026-12-28T10:00:00Z');
const january = Date.parse('2027-01-02T10:00:00Z');
const channel = (n: number) => ({ channelId: `UC${String(n).padStart(22, '0')}` });
const video = (n: number) => String(n).padStart(11, 'v');
const uuid = (n: number) => `660e8400-e29b-41d4-a716-${String(n).padStart(12, '0')}`;

/** An in-memory Notebook service. */
function service() {
  const notebooks: { name: string; displayName: string; videos: string[] }[] = [];
  const client = notebookClient(
    'token',
    undefined,
    mockFetch((url, init) => {
      const path = url.pathname.replace('/v1/', '');
      const notebook = notebooks.find(({ name }) => path === `${name}/sources`);
      if (init?.method !== 'POST') {
        if (!notebook) return json({ notebooks });
        return json({
          sources: notebook.videos.map((id, i) => ({
            name: `${notebook.name}/sources/${uuid(i)}`,
            originalUrl: `https://www.youtube.com/watch?v=${id}`,
            mimeType: 'video/vnd.youtube.yt',
            state: 'ACTIVE',
          })),
        });
      }
      const body = JSON.parse(String(init.body));
      if (!notebook) {
        const name = `notebooks/${uuid(notebooks.length)}`;
        const created = { name, displayName: body.display_name, videos: [] };
        notebooks.push(created);
        return json(created);
      }
      notebook.videos.push(body.web_content.url.slice(-11));
      return json({ name: `${notebook.name}/sources/${uuid(notebook.videos.length)}` });
    }),
  );
  const index = notebookIndexStore(memoryKv(), 'owner');
  const add = (topic: Topic, videos: string[], now = december) =>
    addVideosToTopic(client, topic, videos, index, now);
  return { notebooks, add };
}

const topic = (settings: Partial<Topic> = {}): Topic => ({
  name: 'Bitcoin',
  channels: [],
  maxAgeDays: 3,
  minDurationSeconds: 600,
  period: 'monthly',
  maxSources: 50,
  ...settings,
});

test('creates one notebook per month and reuses it', async () => {
  const { notebooks, add } = service();
  assert.equal((await add(topic(), [video(1)])).status, 'ADDED');
  await add(topic(), [video(1), video(2)]);
  await add(topic(), [video(3)], january);
  assert.deepEqual(
    notebooks.map(({ displayName, videos }) => [displayName, videos.length]),
    [
      ['Bitcoin 2026-12', 2],
      ['Bitcoin 2027-01', 1],
    ],
  );
});

test('a permanent topic keeps one notebook across months', async () => {
  const { notebooks, add } = service();
  await add(topic({ period: 'permanent' }), [video(1)]);
  await add(topic({ period: 'permanent' }), [video(2)], january);
  assert.deepEqual(
    notebooks.map(({ displayName }) => displayName),
    ['Bitcoin'],
  );
});

test('a full notebook continues in a new part, without repeating videos from the first', async () => {
  const { notebooks, add } = service();
  const small = topic({ maxSources: 2 });
  await add(small, [video(1), video(2)]);
  const second = await add(small, [video(1), video(3)]);
  assert.equal(second.alreadyPresent.length, 1);
  assert.deepEqual(
    notebooks.map(({ displayName }) => displayName),
    ['Bitcoin 2026-12', 'Bitcoin 2026-12 (2)'],
  );
  assert.equal((await add(small, [video(2)])).status, 'ALL_ALREADY_INCLUDED');
});

test('notebooks with similar titles are left alone', async () => {
  const { notebooks, add } = service();
  for (const displayName of ['Bitcoin', 'Bitcoin 2026-12 notes', 'My Bitcoin 2026-12']) {
    notebooks.push({ name: `notebooks/${uuid(notebooks.length)}`, displayName, videos: [] });
  }
  await add(topic(), [video(1)]);
  assert.equal(notebooks.length, 4);
  assert.equal(notebooks[3].displayName, 'Bitcoin 2026-12');
});

test('saving changes only the given settings, and matches names loosely', async () => {
  const store = topicStore(memoryKv(), 'owner');
  await saveTopic(store, { name: 'Café', channels: [channel(1)], maxAgeDays: 3 });
  const changed = await saveTopic(store, { name: 'cafe', maxAgeDays: null });
  assert.equal(changed.maxAgeDays, null);
  assert.deepEqual(changed.channels, [channel(1)]);
  assert.equal(changed.minDurationSeconds, 600);
  assert.equal((await store.list()).length, 1);
  await store.remove('CAFÉ');
  assert.equal((await store.list()).length, 0);
});

test('a channel belongs to one topic only', async () => {
  const store = topicStore(memoryKv(), 'owner');
  await saveTopic(store, { name: 'One', channels: [channel(1)] });
  await assert.rejects(
    () => saveTopic(store, { name: 'Two', channels: [channel(1)] }),
    /already belongs to the topic "One"/,
  );
  await assert.rejects(() => saveTopic(store, { name: '!!' }), /letter or digit/);
});

test('titles and age limits follow the topic rules', () => {
  assert.equal(notebookTitle(topic(), 2, january), 'Bitcoin 2027-01 (2)');
  assert.equal(isTooOld(topic(), '2026-12-26T10:00:00Z', december), false);
  assert.equal(isTooOld(topic(), '2026-12-24T10:00:00Z', december), true);
  assert.equal(isTooOld(topic({ maxAgeDays: null }), '2020-01-01T00:00:00Z', december), false);
});
