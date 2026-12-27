import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { READ_ONLY } from './annotations.ts';
import type { GoogleSession } from './google-session.ts';
import {
  channelId,
  channelReference,
  pageInput,
  playlistId,
  uploadPageInput,
  videoId,
} from './schemas.ts';

/** Direct lookups: playlists, videos and channels. */
export function registerYouTubeTools(
  server: McpServer,
  session: GoogleSession,
  owner: string,
): void {
  server.registerTool(
    'get_my_playlists',
    {
      description:
        'List playlists owned by the authenticated channel, including private playlists. Follow nextPageToken until null to enumerate all available results.',
      inputSchema: pageInput,
      annotations: READ_ONLY,
    },
    async ({ limit, pageToken }) => session.youtube((client) => client.playlists(limit, pageToken)),
  );

  server.registerTool(
    'get_playlist_videos',
    {
      description:
        'List saved videos in one of your own playlists. Returns titles, IDs, channels and dates; not the spoken content. Follow nextPageToken.',
      inputSchema: { playlistId, ...pageInput },
      annotations: READ_ONLY,
    },
    async ({ playlistId, limit, pageToken }) =>
      session.youtube((client) => client.playlistVideos(playlistId, owner, limit, pageToken)),
  );

  server.registerTool(
    'get_video_details',
    {
      description:
        'Retrieve metadata, duration, descriptions and public engagement statistics for up to 50 YouTube video IDs. Missing IDs may be deleted or inaccessible. No transcripts.',
      inputSchema: { videoIds: z.array(videoId).min(1).max(50) },
      annotations: READ_ONLY,
    },
    async ({ videoIds }) => session.youtube((client) => client.videos(videoIds)),
  );

  server.registerTool(
    'get_my_subscriptions',
    {
      description: 'List subscriptions of the authorized YouTube channel. Follow nextPageToken.',
      inputSchema: pageInput,
      annotations: READ_ONLY,
    },
    async ({ limit, pageToken }) =>
      session.youtube((client) => client.subscriptions(limit, pageToken)),
  );

  server.registerTool(
    'get_channel_details',
    {
      description:
        'Resolve a YouTube channel by its UC channel ID or @handle and return its description, channel URL and available statistics.',
      inputSchema: { channel: channelReference },
      annotations: READ_ONLY,
    },
    async ({ channel }) => session.youtube((client) => client.channelDetails(channel)),
  );

  server.registerTool(
    'get_channel_videos',
    {
      description:
        'List the latest accessible uploads of a YouTube channel, including channels returned by get_my_subscriptions. Supply its UC channel ID (not the uploads playlist ID). Returns video IDs, titles, publication dates and URLs in uploads playlist order. Follow nextPageToken to retrieve older uploads. Metadata only; use get_video_details for descriptions, duration and statistics.',
      inputSchema: { channelId, ...uploadPageInput },
      annotations: READ_ONLY,
    },
    async ({ channelId, limit, pageToken }) =>
      session.youtube((client) => client.channelVideos(channelId, limit, pageToken)),
  );

  server.registerTool(
    'get_recent_channel_videos',
    {
      description:
        'Compare latest accessible uploads across up to 10 selected channels (for example from get_my_subscriptions). Returns up to limitPerChannel uploads per channel, merged by publication date descending, with per-channel pagination and errors. For all subscriptions use get_subscription_feed. Use get_channel_videos for older pages.',
      inputSchema: {
        channelIds: z.array(channelId).min(1).max(10),
        limitPerChannel: z.number().int().min(1).max(10).default(5),
      },
      annotations: READ_ONLY,
    },
    async ({ channelIds, limitPerChannel }) =>
      session.youtube((client) => client.recentChannelVideos(channelIds, limitPerChannel)),
  );

  server.registerTool(
    'get_liked_videos',
    {
      description:
        'List liked videos using the authorized YouTube channel. Watch Later and watch history are not supported by the official API.',
      inputSchema: pageInput,
      annotations: READ_ONLY,
    },
    async ({ limit, pageToken }) =>
      session.youtube((client) => client.likedVideos(limit, pageToken)),
  );
}
