import { NotebookError } from './errors.ts';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SHORT_LINK_PATH = /^\/([A-Za-z0-9_-]{11})\/?$/;
const SHORTS_OR_LIVE_PATH = /^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})\/?$/;
const EMBED_PATH = /^\/(?:embed|v)\/([A-Za-z0-9_-]{11})\/?$/;
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com'];
const EMBED_HOSTS = [
  ...YOUTUBE_HOSTS,
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
];

const hasCredentialsOrPort = (url: URL) => Boolean(url.username || url.password || url.port);

/** Canonical URLs always end with the 11-character video ID. */
export const videoIdOf = (canonicalUrl: string) => canonicalUrl.slice(-11);

/** Strict parsing for user input: a bare video ID or an https YouTube link. */
export function canonicalYouTubeUrl(input: string): string {
  const value = input.trim();
  const id = VIDEO_ID.test(value) ? value : videoIdFromLink(value);
  if (id && VIDEO_ID.test(id)) return `https://www.youtube.com/watch?v=${id}`;
  throw new NotebookError(
    'Provide a YouTube video ID or a valid YouTube watch, short, live, or youtu.be URL.',
    'invalid_video',
    400,
  );
}

function videoIdFromLink(value: string): string | null | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || hasCredentialsOrPort(url)) return undefined;
  if (url.hostname === 'youtu.be') return url.pathname.match(SHORT_LINK_PATH)?.[1];
  if (!YOUTUBE_HOSTS.includes(url.hostname)) return undefined;
  if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1) {
    return url.searchParams.get('v');
  }
  return url.pathname.match(SHORTS_OR_LIVE_PATH)?.[1];
}

/** Lenient parsing for sources already in a notebook: also http, embed and YouTube Music links. */
export function canonicalSourceUrl(input: string): string {
  if (isCanonicalizable(input)) return canonicalYouTubeUrl(input);
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || hasCredentialsOrPort(url)) {
    throw new Error('Unsupported source URL');
  }
  if (EMBED_HOSTS.includes(url.hostname)) {
    const embedded = url.pathname.match(EMBED_PATH);
    if (embedded) return canonicalYouTubeUrl(embedded[1]);
    if (url.hostname === 'music.youtube.com') url.hostname = 'www.youtube.com';
  }
  url.protocol = 'https:';
  return canonicalYouTubeUrl(url.toString());
}

export function isCanonicalizable(input: string): boolean {
  try {
    canonicalYouTubeUrl(input);
    return true;
  } catch {
    return false;
  }
}
