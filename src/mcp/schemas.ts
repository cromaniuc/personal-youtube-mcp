import { z } from 'zod';
import { NOTEBOOK_NAME } from '../notebooks/client.ts';
import { isCanonicalizable } from '../notebooks/video-urls.ts';

const pageToken = z.string().max(512).optional();
export const pageInput = { limit: z.number().int().min(1).max(50).default(50), pageToken };
export const uploadPageInput = { limit: z.number().int().min(1).max(50).default(10), pageToken };
export const continuationToken = z.string().uuid().optional();

export const videoId = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
export const playlistId = z.string().regex(/^[A-Za-z0-9_-]{2,100}$/);
export const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/);
export const channelReference = z.union([
  channelId,
  z
    .string()
    .min(2)
    .max(100)
    .regex(/^@[^\s/?#]+$/),
]);
export const atLeast = (minimum: number) => z.number().int().min(minimum);

export const topicName = z.string().trim().min(1).max(40);
export const notebookName = z.string().regex(NOTEBOOK_NAME);
export const notebookTitle = z.string().trim().min(1).max(500);
export const sourceVideos = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(isCanonicalizable, 'Only YouTube video IDs and valid YouTube URLs are accepted.'),
  )
  .min(1)
  .max(10);
