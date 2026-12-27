/** The parts of the YouTube Data API v3 responses that this server reads. */
export type ApiPage<T> = {
  items?: T[];
  nextPageToken?: string;
  pageInfo?: { totalResults?: number };
};

export type ApiPlaylist = {
  id: string;
  snippet?: { title?: string; description?: string; channelId?: string };
  contentDetails?: { itemCount?: number };
  status?: { privacyStatus?: string };
};

export type ApiPlaylistItem = {
  snippet?: {
    title?: string;
    description?: string;
    videoOwnerChannelTitle?: string;
    publishedAt?: string;
    position?: number;
  };
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
  status?: { privacyStatus?: string };
};

export type ApiChannel = {
  id: string;
  snippet?: { title?: string; description?: string; customUrl?: string; publishedAt?: string };
  contentDetails?: { relatedPlaylists?: { likes?: string; uploads?: string } };
  statistics?: {
    subscriberCount?: string;
    hiddenSubscriberCount?: boolean;
    videoCount?: string;
    viewCount?: string;
  };
};

export type ApiVideo = {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    channelTitle?: string;
    publishedAt?: string;
    liveBroadcastContent?: string;
  };
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  status?: { privacyStatus?: string; embeddable?: boolean };
};

export type ApiSubscription = {
  snippet?: { title?: string; resourceId?: { channelId?: string }; publishedAt?: string };
};
