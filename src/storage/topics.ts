import { AppError } from '../lib/errors.ts';
import { normalizeText } from '../lib/text.ts';

/** The owner's rule for sorting videos into notebooks. */
export type Topic = {
  name: string;
  /** Every video of these channels belongs to the topic. */
  channels: { channelId: string; title?: string }[];
  /** Older videos are not suggested. Null means no limit. */
  maxAgeDays: number | null;
  /** Replaces the default duration filter for these channels. */
  minDurationSeconds: number;
  /** A new notebook every month, or a single one. */
  period: 'monthly' | 'permanent';
  /** When a notebook would exceed this, the topic continues in a new one. */
  maxSources: number;
};
export type TopicStore = ReturnType<typeof topicStore>;

/** Each topic has its own key, so that saving several in a row cannot overwrite one another. */
export function topicStore(kv: KVNamespace, owner: string) {
  const prefix = `personal-mcp:topic:v1:${owner}:`;
  const keyOf = (name: string) => prefix + topicSlug(name);
  return {
    async list(): Promise<Topic[]> {
      const { keys } = await kv.list({ prefix });
      const topics = await Promise.all(keys.map(({ name }) => kv.get<Topic>(name, 'json')));
      return topics.filter((topic) => topic !== null).sort((a, b) => a.name.localeCompare(b.name));
    },
    find: (name: string) => kv.get<Topic>(keyOf(name), 'json'),
    save: (topic: Topic) => kv.put(keyOf(topic.name), JSON.stringify(topic)),
    remove: (name: string) => kv.delete(keyOf(name)),
  };
}

/** Names that differ only in case, diacritics or punctuation are the same topic. */
export function topicSlug(name: string): string {
  const slug = normalizeText(name)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  if (slug) return slug;
  throw new AppError('A topic name needs at least one letter or digit.', 'invalid_topic', 400);
}
