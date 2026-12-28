import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { addVideosToTopic, notebookTitle, requireTopic, saveTopic } from '../services/topics.ts';
import type { NotebookIndexStore } from '../storage/notebook-index.ts';
import type { TopicStore } from '../storage/topics.ts';
import { DELETES, READ_ONLY, WRITES } from './annotations.ts';
import type { GoogleSession } from './google-session.ts';
import { atLeast, channelId, sourceVideos, topicName } from './schemas.ts';

type Stores = { topics: TopicStore; index: NotebookIndexStore };

/** Topics: the owner's own rules for sorting videos into notebooks. */
export function registerTopicTools(
  server: McpServer,
  session: GoogleSession,
  { topics, index }: Stores,
): void {
  server.registerTool(
    'list_topics',
    {
      description:
        'List the topics that sort videos into notebooks, with their channels, rules and the title of the current notebook. The notebook is created when the first video is added.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () =>
      session.local(async () => ({
        topics: (await topics.list()).map((topic) => ({
          ...topic,
          currentNotebook: notebookTitle(topic),
        })),
      })),
  );

  server.registerTool(
    'save_topic',
    {
      description:
        'Create a topic, or change an existing one with the same name. Omitted settings keep their value; channels replaces the whole list, so include the channels to keep. Assign only channels that always fit the topic: leave out channels with mixed subjects and sort their videos by title and description. A channel can belong to one topic. Changes can take up to a minute to appear everywhere.',
      inputSchema: {
        name: topicName,
        channels: z
          .array(z.object({ channelId, title: z.string().trim().min(1).max(200).optional() }))
          .max(100)
          .optional(),
        maxAgeDays: atLeast(1)
          .max(3650)
          .nullable()
          .optional()
          .describe('Suggest only videos published within this many days. Null removes the limit.'),
        minDurationSeconds: atLeast(0)
          .optional()
          .describe('Shortest video to show in the feed for these channels. Default 600.'),
        period: z
          .enum(['monthly', 'permanent'])
          .optional()
          .describe('A new notebook every month (default), or a single one.'),
        maxSources: atLeast(1)
          .max(600)
          .optional()
          .describe('Sources per notebook before the topic continues in a new one. Default 50.'),
      },
      annotations: WRITES,
    },
    async (changes) => session.local(() => saveTopic(topics, changes)),
  );

  server.registerTool(
    'delete_topic',
    {
      description: 'Delete a topic and its rules. Its notebooks and their sources stay.',
      inputSchema: { name: topicName },
      annotations: DELETES,
    },
    async ({ name }) =>
      session.local(async () => {
        const topic = await requireTopic(topics, name);
        await topics.remove(topic.name);
        return { deleted: topic.name };
      }),
  );

  server.registerTool(
    'add_videos_to_topic',
    {
      description:
        'Add 1-10 YouTube videos to the current notebook of a topic. Show the user the proposed videos per topic and get their approval first. The notebook is created when it is missing, and continues in a new part when it is full. Videos already in the topic for this period are skipped; other notebooks are not checked. Creates persistent resources: do not retry an uncertain write automatically. Sources start as PROCESSING; confirm with get_notebook_sources.',
      inputSchema: { topic: topicName, videos: sourceVideos },
      annotations: WRITES,
    },
    async ({ topic, videos }) =>
      session.notebooks(async (client) =>
        addVideosToTopic(client, await requireTopic(topics, topic), videos, index),
      ),
  );
}
