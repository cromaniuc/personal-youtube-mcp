import { requireOwner } from '../auth/access.ts';
import { pool } from '../lib/pool.ts';
import type {
  ApiChannel,
  ApiPage,
  ApiPlaylist,
  ApiPlaylistItem,
  ApiSubscription,
  ApiVideo,
} from './api-types.ts';
import { YouTubeError } from './errors.ts';
import {
  toChannel,
  toCount,
  toPage,
  toPlaylist,
  toPlaylistEntry,
  toSubscription,
  toUpload,
  toVideo,
} from './mappers.ts';

const API = 'https://www.googleapis.com/youtube/v3/';
const MAX_PAGE_SIZE = 50;

export type YouTubeClient = ReturnType<typeof youtubeClient>;
export type UploadsChannel = { id: string; title?: string; uploads: string };

/** Read-only client for the YouTube Data API v3. */
export function youtubeClient(accessToken: string, fetcher: typeof fetch = fetch) {
  async function get<T>(resource: string, params: Record<string, string>): Promise<T> {
    const url = new URL(resource, API);
    for (const [key, value] of Object.entries(params)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await fetcher(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    const data = (await response.json()) as T & { error?: { errors?: { reason?: string }[] } };
    if (response.ok) return data;
    throw apiError(response.status, data.error?.errors?.[0]?.reason ?? 'api_error');
  }

  const paging = (limit: number, pageToken = '') => ({ maxResults: String(limit), pageToken });

  const getPlaylistItems = (
    playlistId: string,
    limit: number,
    pageToken?: string,
    selection: Record<string, string> = { part: 'snippet,contentDetails,status', playlistId },
  ) =>
    get<ApiPage<ApiPlaylistItem>>('playlistItems', { ...selection, ...paging(limit, pageToken) });

  async function playlistEntries(playlistId: string, limit: number, pageToken?: string) {
    return toPage(await getPlaylistItems(playlistId, limit, pageToken), toPlaylistEntry);
  }

  async function ownChannel(): Promise<ApiChannel | undefined> {
    const data = await get<ApiPage<ApiChannel>>('channels', {
      part: 'snippet,contentDetails',
      mine: 'true',
      maxResults: '1',
    });
    return data.items?.[0];
  }

  /** Accepts a UC channel ID or an @handle. */
  async function findChannel(reference: string, part: string): Promise<ApiChannel> {
    const byHandle = reference.startsWith('@');
    const data = await get<ApiPage<ApiChannel>>('channels', {
      part,
      [byHandle ? 'forHandle' : 'id']: reference,
    });
    const channel = data.items?.[0];
    if (channel && (byHandle || channel.id === reference)) return channel;
    throw new YouTubeError(
      'The requested YouTube channel was not found or is unavailable.',
      'channel_not_found',
      404,
    );
  }

  async function channelsById(ids: string[]): Promise<ApiChannel[]> {
    const data = await get<ApiPage<ApiChannel>>('channels', {
      part: 'snippet,contentDetails',
      id: ids.join(','),
    });
    return data.items ?? [];
  }

  async function channelUploads(channel: ApiChannel, limit: number, pageToken?: string) {
    const playlistId = channel.contentDetails?.relatedPlaylists?.uploads;
    if (!playlistId) {
      throw new YouTubeError(
        'The channel has no accessible uploads playlist.',
        'uploads_unavailable',
        404,
      );
    }
    const page = toPage(await getPlaylistItems(playlistId, limit, pageToken), (item) =>
      toUpload(channel, item),
    );
    return { ...page, items: page.items.filter((upload) => upload.videoId) };
  }

  return {
    ownChannel,

    async playlists(limit: number, pageToken?: string) {
      const data = await get<ApiPage<ApiPlaylist>>('playlists', {
        part: 'snippet,status,contentDetails',
        mine: 'true',
        ...paging(limit, pageToken),
      });
      return toPage(data, toPlaylist);
    },

    /** Reads a playlist only after confirming that it belongs to the owner. */
    async playlistVideos(playlistId: string, owner: string, limit: number, pageToken?: string) {
      const data = await get<ApiPage<ApiPlaylist>>('playlists', {
        part: 'snippet',
        id: playlistId,
      });
      requireOwner(data.items?.[0]?.snippet?.channelId, owner);
      return playlistEntries(playlistId, limit, pageToken);
    },

    async likedVideos(limit: number, pageToken?: string) {
      const likes = (await ownChannel())?.contentDetails?.relatedPlaylists?.likes;
      if (likes) return playlistEntries(likes, limit, pageToken);
      throw new YouTubeError(
        'Liked videos are not available for this channel.',
        'liked_unavailable',
        404,
      );
    },

    async videos(ids: string[]) {
      const data = await get<ApiPage<ApiVideo>>('videos', {
        part: 'snippet,contentDetails,statistics,status',
        id: [...new Set(ids)].join(','),
      });
      return (data.items ?? []).map(toVideo);
    },

    async subscriptions(limit: number, pageToken?: string) {
      const data = await get<ApiPage<ApiSubscription>>('subscriptions', {
        part: 'snippet',
        mine: 'true',
        ...paging(limit, pageToken),
      });
      return toPage(data, toSubscription);
    },

    async channelDetails(reference: string) {
      return toChannel(await findChannel(reference, 'snippet,statistics'));
    },

    async channelVideos(channelId: string, limit: number, pageToken?: string) {
      const channel = await findChannel(channelId, 'snippet,contentDetails');
      return {
        channelId: channel.id,
        channelTitle: channel.snippet?.title,
        ...(await channelUploads(channel, limit, pageToken)),
      };
    },

    /** One unavailable channel is reported next to the others instead of failing the request. */
    async recentChannelVideos(channelIds: string[], limitPerChannel: number) {
      const ids = [...new Set(channelIds)];
      const known = new Map((await channelsById(ids)).map((channel) => [channel.id, channel]));

      type Uploads = Awaited<ReturnType<typeof channelUploads>>;
      const uploads = new Map<string, Uploads>();
      const failures = new Map<string, string>();
      await pool(ids, async (id) => {
        const channel = known.get(id);
        if (!channel) return void failures.set(id, 'channel_not_found');
        try {
          uploads.set(id, await channelUploads(channel, limitPerChannel));
        } catch (error) {
          failures.set(id, error instanceof YouTubeError ? error.reason : 'api_error');
        }
      });

      return {
        items: ids
          .flatMap((id) => uploads.get(id)?.items ?? [])
          .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')),
        channels: ids.map((id) => {
          const channel = known.get(id);
          const identity = channel
            ? { channelId: id, channelTitle: channel.snippet?.title }
            : { channelId: id };
          const page = uploads.get(id);
          return page
            ? { ...identity, returned: page.items.length, nextPageToken: page.nextPageToken }
            : { ...identity, error: failures.get(id) };
        }),
      };
    },

    /** One page of subscribed channels, with the uploads playlist of each. */
    async subscribedChannels(pageToken?: string) {
      const data = await get<ApiPage<ApiSubscription>>('subscriptions', {
        part: 'snippet',
        mine: 'true',
        ...paging(MAX_PAGE_SIZE, pageToken),
      });
      const ids = [
        ...new Set(
          (data.items ?? [])
            .map((item) => item.snippet?.resourceId?.channelId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const found = ids.length ? await channelsById(ids) : [];
      const channels: UploadsChannel[] = found.flatMap((channel) => {
        const uploads = channel.contentDetails?.relatedPlaylists?.uploads;
        if (!uploads || !ids.includes(channel.id)) return [];
        return [{ id: channel.id, title: channel.snippet?.title, uploads }];
      });
      const available = new Set(channels.map((channel) => channel.id));
      return {
        channels,
        nextPageToken: data.nextPageToken ?? null,
        unavailable: ids.filter((id) => !available.has(id)),
      };
    },

    /** Titles and dates only: the feed reads many pages and has little CPU time to parse them. */
    async uploadTitles(playlistId: string, limit: number, pageToken?: string) {
      const data = await getPlaylistItems(playlistId, limit, pageToken, {
        part: 'snippet,contentDetails',
        playlistId,
        fields: 'nextPageToken,items(snippet/title,contentDetails(videoId,videoPublishedAt))',
      });
      return {
        nextPageToken: data.nextPageToken ?? null,
        items: (data.items ?? []).map(({ snippet, contentDetails }) => ({
          id: contentDetails?.videoId,
          title: snippet?.title,
          publishedAt: contentDetails?.videoPublishedAt,
        })),
      };
    },

    /** Titles and descriptions, for keyword search. */
    async uploadTexts(playlistId: string, pageToken?: string) {
      const data = await getPlaylistItems(playlistId, MAX_PAGE_SIZE, pageToken);
      return {
        nextPageToken: data.nextPageToken ?? null,
        items: (data.items ?? []).map(({ snippet, contentDetails, status }) => ({
          id: contentDetails?.videoId,
          title: snippet?.title,
          description: snippet?.description,
          publishedAt: contentDetails?.videoPublishedAt,
          privacy: status?.privacyStatus,
        })),
      };
    },

    async durationsAndViews(ids: string[]) {
      const data = await get<ApiPage<ApiVideo>>('videos', {
        part: 'snippet,contentDetails,statistics',
        id: ids.join(','),
        fields:
          'items(id,snippet/liveBroadcastContent,contentDetails/duration,statistics/viewCount)',
      });
      return (data.items ?? []).map((video) => ({
        id: video.id,
        duration: video.contentDetails?.duration,
        live: video.snippet?.liveBroadcastContent,
        views: toCount(video.statistics?.viewCount),
      }));
    },
  };
}

function apiError(status: number, reason: string): YouTubeError {
  const quotaExhausted = reason === 'quotaExceeded' || reason === 'dailyLimitExceeded';
  return new YouTubeError(
    quotaExhausted
      ? 'YouTube project quota is exhausted. Wait for the daily reset or request a quota increase in Google Cloud.'
      : `YouTube API request failed (${status}).`,
    reason,
    status,
  );
}
