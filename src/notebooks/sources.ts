import { NotebookError } from './errors.ts';
import { canonicalSourceUrl, videoIdOf } from './video-urls.ts';

const YOUTUBE_MIME_TYPE = 'video/vnd.youtube.yt';

export type ApiSource = {
  name: string;
  displayName?: string;
  mimeType?: string;
  state?: string;
  createTime?: string;
  originalUrl?: string;
  webContent?: { url?: string };
  error?: { code?: number };
};

const DEFAULT_FAILURE_HINT =
  'Processing failed. It can be tried again with add_sources_to_notebook.';
const FAILURE_HINTS: Record<number, string> = {
  3: 'Rejected: the video may exceed the length limit or be blocked.',
  8: 'The notebook has reached its source limit.',
  13: 'The video probably has no transcript yet, which is common for recent uploads. Try again later with add_sources_to_notebook.',
};

export type NotebookSource = ReturnType<typeof toNotebookSource>;

export const toNotebookSource = (source: ApiSource) => ({
  name: source.name,
  title: source.displayName,
  mimeType: source.mimeType,
  state: source.state,
  createdAt: source.createTime,
  originalUrl: source.originalUrl,
  errorCode: source.error?.code,
  hint:
    source.state === 'FAILED'
      ? (FAILURE_HINTS[source.error?.code ?? 0] ?? DEFAULT_FAILURE_HINT)
      : undefined,
});

/**
 * Returns the video behind a source, or undefined when the source is not a usable YouTube video.
 * Failed sources do not count, so their videos can be imported again. Throws when a source may be
 * a YouTube video but cannot be identified, because a duplicate could then go unnoticed.
 */
export function videoIdOfSource(source: ApiSource): string | undefined {
  if (source.state === 'FAILED' || source.state === 'DELETING') return undefined;
  const isVideo = source.mimeType === YOUTUBE_MIME_TYPE;
  const url = submittedUrl(source);
  if (!url) {
    const mayBecomeVideo = !source.mimeType && source.state === 'PROCESSING';
    if (!isVideo && !mayBecomeVideo) return undefined;
    throw new NotebookError(
      'An existing source is still being processed and has no identifiable URL yet. Nothing was imported.',
      'notebook_scan_processing',
      409,
    );
  }
  try {
    return videoIdOf(canonicalSourceUrl(url));
  } catch {
    if (!isVideo) return undefined;
    throw new NotebookError(
      'An existing YouTube source has an unrecognized URL. Nothing was imported.',
      'notebook_scan_unverified',
      409,
    );
  }
}

/** While processing, the API may omit originalUrl and carry the submitted URL as the display name. */
function submittedUrl(source: ApiSource): string | undefined {
  const displayName = source.displayName ?? '';
  return (
    source.originalUrl ??
    source.webContent?.url ??
    (/^https?:\/\//.test(displayName) ? displayName : undefined)
  );
}
