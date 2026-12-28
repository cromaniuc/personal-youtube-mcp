import {
  countResults,
  type AddedSource,
  type NotebookClient,
  type NotebookVideos,
} from '../notebooks/client.ts';
import { NotebookError } from '../notebooks/errors.ts';
import { canonicalYouTubeUrl, videoIdOf } from '../notebooks/video-urls.ts';
import type { CursorStore } from '../storage/cursors.ts';
import type { NotebookIndex, NotebookIndexStore } from '../storage/notebook-index.ts';
import {
  scanBatch,
  startScan,
  type Duplicate,
  type RequestedNotebook,
  type ScanState,
} from './duplicate-scan.ts';

/** 50 external subrequests per call on Workers Free, minus the OAuth exchange and a small margin. */
const CALLS_PER_REQUEST = 47;
const SCAN_BUDGET = CALLS_PER_REQUEST - 5;
const PAUSABLE_REASONS = [
  'notebook_quota',
  'network_error',
  'notebook_unavailable',
  'notebook_scan_processing',
];
const NOT_ATTEMPTED = 'Not attempted after a previous failure. Check Notebook before retrying.';

export type NotebookRequest = { title: string; videos: string[] };
export type ImportOptions = { continuationToken?: string; fullRescan?: boolean };
export type ImportStores = { cursors: CursorStore; index: NotebookIndexStore };

type PlannedNotebook = RequestedNotebook & {
  remaining: string[];
  skippedDuplicates: ({ url: string } & Duplicate)[];
};

/**
 * Creates the requested notebooks without the videos that another notebook already holds.
 * The check can take several calls; nothing is created before it completes.
 */
export async function importNotebooks(
  client: NotebookClient,
  requests: NotebookRequest[],
  options: ImportOptions,
  { cursors, index }: ImportStores,
) {
  const state = await resumeOrStart(requests, options, { cursors, index });

  let scan: Awaited<ReturnType<typeof scanBatch>>;
  try {
    scan = await scanBatch(client, state, SCAN_BUDGET);
  } catch (error) {
    if (!(error instanceof NotebookError) || !PAUSABLE_REASONS.includes(error.reason)) throw error;
    await index.save(state.index);
    return {
      status: 'SCAN_PAUSED',
      continuationToken: await cursors.save('import', state),
      retryAfterSeconds: error.status === 429 ? 60 : 10,
      message: error.message,
    };
  }

  const plan = state.groups.map((group) => planNotebook(group, scan.duplicates));
  // Never start writing unless every write fits in this request.
  if (!scan.done || scan.calls + countWrites(plan) > CALLS_PER_REQUEST) {
    return {
      status: 'SCANNING',
      continuationToken: await cursors.save('import', state),
      checkedNotebooks: scan.checkedNotebooks,
      totalNotebooks: scan.totalNotebooks,
    };
  }

  const notebooks = await createNotebooks(client, plan, state.index);
  await index.save(state.index);
  return { status: 'DONE', notebooks, checkedNotebooks: scan.checkedNotebooks };
}

async function resumeOrStart(
  requests: NotebookRequest[],
  { continuationToken, fullRescan }: ImportOptions,
  { cursors, index }: ImportStores,
): Promise<ScanState> {
  const groups = requests.map(({ title, videos }) => ({
    title: title.trim(),
    urls: uniqueUrls(videos),
  }));
  if (!continuationToken) return startScan(groups, await index.load(), fullRescan);
  const state = await cursors.take<ScanState>('import', continuationToken);
  if (JSON.stringify(state.groups) === JSON.stringify(groups)) return state;
  throw new NotebookError('Continue with the original titles and videos.', 'import_mismatch', 400);
}

function planNotebook(
  group: RequestedNotebook,
  duplicates: Map<string, Duplicate>,
): PlannedNotebook {
  const remaining: string[] = [];
  const skippedDuplicates: PlannedNotebook['skippedDuplicates'] = [];
  for (const url of group.urls) {
    const duplicate = duplicates.get(videoIdOf(url));
    if (duplicate) skippedDuplicates.push({ url, ...duplicate });
    else remaining.push(url);
  }
  return { ...group, remaining, skippedDuplicates };
}

/** One request per notebook and one per source. */
function countWrites(plan: PlannedNotebook[]): number {
  return plan.reduce((sum, { remaining }) => sum + (remaining.length && remaining.length + 1), 0);
}

/** Creates the planned notebooks in order, recording them in the index, and stops after a failure. */
async function createNotebooks(
  client: NotebookClient,
  plan: PlannedNotebook[],
  index: NotebookIndex,
) {
  const results = [];
  let stopped = false;
  for (const { title, remaining, skippedDuplicates } of plan) {
    const summary = { title, skippedDuplicates };
    if (!remaining.length) {
      results.push({ ...summary, status: 'ALL_ALREADY_INCLUDED', created: false });
      continue;
    }
    if (stopped) {
      results.push({ ...summary, status: 'NOT_ATTEMPTED', created: false, error: NOT_ATTEMPTED });
      continue;
    }
    try {
      const notebook = await client.createNotebookWithSources(title, remaining);
      index[notebook.notebookName] = {
        title: notebook.title,
        at: Date.now(),
        videos: acceptedVideos(notebook.sources),
      };
      results.push({ ...summary, status: 'CREATED', created: true, ...notebook });
      stopped = notebook.sources.some(({ state }) => state === 'NOT_ATTEMPTED');
    } catch (error) {
      if (!(error instanceof NotebookError)) throw error;
      results.push({ ...summary, status: 'FAILED', created: false, error: error.message });
      stopped = true;
    }
  }
  return results;
}

/** Adds videos to a notebook the caller chose. Only that notebook is checked, live. */
export async function addSources(
  client: NotebookClient,
  notebookName: string,
  videos: string[],
  indexStore: NotebookIndexStore,
) {
  const urls = uniqueUrls(videos);
  const { videos: present } = await client.readSources(notebookName);
  const remaining = urls.filter((url) => !present[videoIdOf(url)]);
  const alreadyPresent = urls.filter((url) => present[videoIdOf(url)]);
  if (!remaining.length) return { status: 'ALL_ALREADY_INCLUDED', notebookName, alreadyPresent };

  const sources = await client.addVideos(notebookName, remaining);
  const index = await indexStore.load();
  if (index[notebookName]) {
    index[notebookName].videos = { ...present, ...acceptedVideos(sources) };
    await indexStore.save(index);
  }
  const counts = countResults(sources);
  return {
    status: counts.sourceRequestsAccepted ? 'ADDED' : 'FAILED',
    notebookName,
    sources,
    ...counts,
    alreadyPresent,
  };
}

export const uniqueUrls = (videos: string[]) => [...new Set(videos.map(canonicalYouTubeUrl))];

export function acceptedVideos(sources: AddedSource[]): NotebookVideos {
  return Object.fromEntries(
    sources.flatMap(({ url, source }) => (source ? [[videoIdOf(url), source.name]] : [])),
  );
}
