import type {
  ApiChannel,
  ApiPage,
  ApiPlaylist,
  ApiPlaylistItem,
  ApiSubscription,
  ApiVideo,
} from './api-types.ts';

export const watchUrl = (videoId: string) =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;

export const toCount = (value: string | undefined) =>
  value === undefined ? undefined : Number(value);

export function toPage<T, R>(data: ApiPage<T>, map: (item: T) => R) {
  return {
    items: (data.items ?? []).map(map),
    nextPageToken: data.nextPageToken ?? null,
    reportedTotal: data.pageInfo?.totalResults ?? null,
  };
}

export const toPlaylist = (playlist: ApiPlaylist) => ({
  id: playlist.id,
  title: playlist.snippet?.title,
  description: playlist.snippet?.description,
  count: playlist.contentDetails?.itemCount,
  privacy: playlist.status?.privacyStatus,
  url: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlist.id)}`,
});

export const toPlaylistEntry = ({ snippet, contentDetails, status }: ApiPlaylistItem) => ({
  videoId: contentDetails?.videoId,
  title: snippet?.title,
  channel: snippet?.videoOwnerChannelTitle,
  addedAt: snippet?.publishedAt,
  publishedAt: contentDetails?.videoPublishedAt,
  position: snippet?.position,
  privacy: status?.privacyStatus,
  url: contentDetails?.videoId ? watchUrl(contentDetails.videoId) : null,
});

export const toUpload = (channel: ApiChannel, { snippet, contentDetails }: ApiPlaylistItem) => ({
  videoId: contentDetails?.videoId,
  title: snippet?.title,
  channel: snippet?.videoOwnerChannelTitle ?? channel.snippet?.title,
  channelId: channel.id,
  publishedAt: contentDetails?.videoPublishedAt,
  url: contentDetails?.videoId ? watchUrl(contentDetails.videoId) : null,
});

export const toChannel = (channel: ApiChannel) => ({
  channelId: channel.id,
  title: channel.snippet?.title,
  description: channel.snippet?.description,
  handle: channel.snippet?.customUrl,
  publishedAt: channel.snippet?.publishedAt,
  statistics: channel.statistics,
  url: `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`,
});

export const toSubscription = ({ snippet }: ApiSubscription) => ({
  title: snippet?.title,
  channelId: snippet?.resourceId?.channelId,
  subscribedAt: snippet?.publishedAt,
});

export const toVideo = (video: ApiVideo) => ({
  id: video.id,
  title: video.snippet?.title,
  description: video.snippet?.description,
  channel: video.snippet?.channelTitle,
  publishedAt: video.snippet?.publishedAt,
  duration: video.contentDetails?.duration,
  statistics: video.statistics,
  privacy: video.status?.privacyStatus,
  url: watchUrl(video.id),
});
