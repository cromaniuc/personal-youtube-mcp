import type { UploadsChannel, YouTubeClient } from '../youtube/client.ts';

/** Resumable position in the list of subscribed channels. Saved between calls. */
export type SubscriptionQueue = {
  queue: (UploadsChannel & { pageToken?: string })[];
  subscriptionPageToken?: string;
  subscriptionsExhausted: boolean;
};

export type ChannelFailure = { channelId: string; channel?: string; reason: string };

/** Loads the next page of subscribed channels. Returns those whose uploads cannot be read. */
export async function loadNextChannels(
  client: YouTubeClient,
  state: SubscriptionQueue,
): Promise<ChannelFailure[]> {
  const page = await client.subscribedChannels(state.subscriptionPageToken);
  state.subscriptionPageToken = page.nextPageToken ?? undefined;
  state.subscriptionsExhausted = !page.nextPageToken;
  state.queue = page.channels;
  return page.unavailable.map((channelId) => ({ channelId, reason: 'uploads_unavailable' }));
}

export const isQueueFinished = (state: SubscriptionQueue) =>
  state.subscriptionsExhausted && !state.queue.length;
