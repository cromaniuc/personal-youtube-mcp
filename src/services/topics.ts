import { AppError } from '../lib/errors.ts';
import {
  countResults,
  type NotebookClient,
  type NotebookSources,
  type NotebookVideos,
} from '../notebooks/client.ts';
import { videoIdOf } from '../notebooks/video-urls.ts';
import type { NotebookIndex, NotebookIndexStore } from '../storage/notebook-index.ts';
import { topicSlug, type Topic, type TopicStore } from '../storage/topics.ts';
import { acceptedVideos, uniqueUrls } from './notebook-import.ts';

const DAY = 86400000;
const DEFAULTS = {
  channels: [],
  maxAgeDays: null,
  minDurationSeconds: 600,
  period: 'monthly',
  maxSources: 50,
} satisfies Omit<Topic, 'name'>;

export type TopicChanges = { name: string } & Partial<Omit<Topic, 'name'>>;

/** Creates a topic, or changes only the given settings of an existing one. */
export async function saveTopic(store: TopicStore, changes: TopicChanges): Promise<Topic> {
  const given = Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  );
  const topic: Topic = { ...DEFAULTS, ...(await store.find(changes.name)), ...given } as Topic;
  const others = (await store.list()).filter(
    ({ name }) => topicSlug(name) !== topicSlug(topic.name),
  );
  for (const { channelId, title } of topic.channels) {
    const other = findTopic(others, channelId);
    if (!other) continue;
    throw new AppError(
      `Channel ${title ?? channelId} already belongs to the topic "${other.name}". Remove it there first.`,
      'channel_in_use',
      409,
    );
  }
  await store.save(topic);
  return topic;
}

export async function requireTopic(store: TopicStore, name: string): Promise<Topic> {
  const topic = await store.find(name);
  if (topic) return topic;
  throw new AppError('Topic not found. Use list_topics to see the names.', 'topic_not_found', 404);
}

export const findTopic = (topics: Topic[], channelId: string) =>
  topics.find(({ channels }) => channels.some((channel) => channel.channelId === channelId));

export function isTooOld({ maxAgeDays }: Topic, publishedAt: string, now = Date.now()): boolean {
  return maxAgeDays !== null && now - Date.parse(publishedAt) > maxAgeDays * DAY;
}

/** The notebook title is the only link between a topic and its notebooks. */
export function notebookTitle({ name, period }: Topic, part = 1, now = Date.now()): string {
  const month = period === 'monthly' ? ` ${new Date(now).toISOString().slice(0, 7)}` : '';
  return `${name}${month}${part > 1 ? ` (${part})` : ''}`;
}

type TopicNotebook = { name: string; title: string; part: number };

/**
 * Adds videos to the topic's current notebook, and creates that notebook when it is missing or
 * full. Notebooks are looked up live by title: a stored reference could be stale right after a
 * notebook is created, and a second one would appear.
 */
export async function addVideosToTopic(
  client: NotebookClient,
  topic: Topic,
  videos: string[],
  indexStore: NotebookIndexStore,
  now = Date.now(),
) {
  const urls = uniqueUrls(videos);
  const index = await indexStore.load();
  const existing = await findNotebooks(client, topic, now);
  const current = existing.at(-1);
  const content = current ? await client.readSources(current.name) : undefined;

  const known = { ...earlierVideos(index, existing.slice(0, -1)), ...content?.videos };
  const remaining = urls.filter((url) => !known[videoIdOf(url)]);
  const alreadyPresent = urls.filter((url) => known[videoIdOf(url)]);
  if (!remaining.length) {
    return { status: 'ALL_ALREADY_INCLUDED', topic: topic.name, alreadyPresent };
  }

  const fits = content && content.count + remaining.length <= topic.maxSources;
  const result =
    current && fits
      ? await addToNotebook(client, current, content, remaining, index)
      : await startNotebook(client, topic, (current?.part ?? 0) + 1, remaining, index, now);
  await indexStore.save(index);
  return {
    status: result.sourceRequestsAccepted ? 'ADDED' : 'FAILED',
    topic: topic.name,
    ...result,
    alreadyPresent,
  };
}

async function addToNotebook(
  client: NotebookClient,
  { name, title }: TopicNotebook,
  { videos }: NotebookSources,
  urls: string[],
  index: NotebookIndex,
) {
  const sources = await client.addVideos(name, urls);
  index[name] = { title, at: Date.now(), videos: { ...videos, ...acceptedVideos(sources) } };
  return {
    notebookName: name,
    notebookTitle: title,
    notebookCreated: false,
    sources,
    ...countResults(sources),
  };
}

async function startNotebook(
  client: NotebookClient,
  topic: Topic,
  part: number,
  urls: string[],
  index: NotebookIndex,
  now: number,
) {
  const { title, ...notebook } = await client.createNotebookWithSources(
    notebookTitle(topic, part, now),
    urls,
  );
  index[notebook.notebookName] = {
    title,
    at: Date.now(),
    videos: acceptedVideos(notebook.sources),
  };
  return { notebookTitle: title, notebookCreated: true, ...notebook };
}

/** The topic's notebooks for the current period, in order. */
async function findNotebooks(
  client: NotebookClient,
  topic: Topic,
  now: number,
): Promise<TopicNotebook[]> {
  const firstTitle = notebookTitle(topic, 1, now);
  const found: TopicNotebook[] = [];
  let pageToken: string | undefined;
  do {
    const page = await client.listNotebooks(100, pageToken);
    for (const { name, displayName: title = '' } of page.notebooks) {
      const part = partOf(title, firstTitle);
      if (part) found.push({ name, title, part });
    }
    pageToken = page.nextPageToken ?? undefined;
  } while (pageToken);
  return found.sort((a, b) => a.part - b.part);
}

function partOf(title: string, firstTitle: string): number | undefined {
  if (title === firstTitle) return 1;
  if (!title.startsWith(firstTitle)) return undefined;
  const part = title.slice(firstTitle.length).match(/^ \((\d{1,3})\)$/)?.[1];
  return part ? Number(part) : undefined;
}

function earlierVideos(index: NotebookIndex, notebooks: TopicNotebook[]): NotebookVideos {
  return Object.assign({}, ...notebooks.map(({ name }) => index[name]?.videos));
}
