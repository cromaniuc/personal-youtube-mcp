import { AppError } from '../lib/errors.ts';

export class YouTubeError extends AppError {
  declare readonly status: number;
}

const QUOTA_REASONS = [
  'quotaExceeded',
  'dailyLimitExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
];

/** Errors that would hit every channel, as opposed to one unavailable channel. */
export function isFatal(error: YouTubeError): boolean {
  return (
    error.status === 401 ||
    error.status === 429 ||
    error.status >= 500 ||
    QUOTA_REASONS.includes(error.reason)
  );
}
