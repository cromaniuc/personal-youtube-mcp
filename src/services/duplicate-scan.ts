import { pool } from '../lib/pool.ts';
import type { Notebook, NotebookClient } from '../notebooks/client.ts';
import { videoIdOf } from '../notebooks/video-urls.ts';
import type { NotebookIndex } from '../storage/notebook-index.ts';

const HOUR = 3600000;
/** Older index entries must be read again. */
const MAX_AGE = 72 * HOUR;
/** Each scan also refreshes a few of the entries older than this. */
const REFRESH_AGE = 12 * HOUR;
const REFRESH_COUNT = 12;
const NOTEBOOKS_PER_ROUND = 10;

export type RequestedNotebook = { title: string; urls: string[] };

/** Resumable scan. Saved between calls. */
export type ScanState = {
  groups: RequestedNotebook[];
  startedAt: number;
  full: boolean;
  listed: boolean;
  nextPageToken?: string;
  live: Notebook[];
  pending: string[];
  index: NotebookIndex;
};

export type Duplicate = { notebookName: string; notebookTitle?: string; sourceName: string };

export function startScan(
  groups: RequestedNotebook[],
  index: NotebookIndex,
  full = false,
  now = Date.now(),
): ScanState {
  return { groups, startedAt: now, full, listed: false, live: [], pending: [], index };
}

/**
 * Finds notebooks that already hold the requested videos, using at most `budget` API requests
 * (slightly more when a notebook has several pages of sources).
 *
 * The index only decides what to read. The notebook list is always live, and a match counts only
 * once its notebook has been read during this scan.
 */
export async function scanBatch(client: NotebookClient, state: ScanState, budget: number) {
  const wanted = [...new Set(state.groups.flatMap(({ urls }) => urls.map(videoIdOf)))];
  let calls = 0;

  while (!state.listed && calls < budget) {
    const page = await client.listNotebooks(100, state.nextPageToken);
    calls++;
    state.live.push(...page.notebooks);
    state.nextPageToken = page.nextPageToken ?? undefined;
    if (state.nextPageToken) continue;
    state.listed = true;
    forgetDeleted(state);
    state.pending = notebooksToRead(state, wanted);
  }

  const allFound = () => confirmedDuplicates(state, wanted).size === wanted.length;
  while (state.listed && state.pending.length && calls < budget && !allFound()) {
    const round = state.pending.slice(0, Math.min(NOTEBOOKS_PER_ROUND, budget - calls));
    await pool(round, async (name) => {
      const { videos } = await client.readSources(name, () => calls++);
      state.index[name] = {
        title: state.live.find((notebook) => notebook.name === name)?.displayName,
        at: Math.max(Date.now(), state.startedAt),
        videos,
      };
      state.pending = state.pending.filter((pending) => pending !== name);
    });
  }

  return {
    calls,
    duplicates: confirmedDuplicates(state, wanted),
    done: state.listed && (!state.pending.length || allFound()),
    checkedNotebooks: state.live.length - state.pending.length,
    totalNotebooks: state.listed ? state.live.length : undefined,
  };
}

function forgetDeleted(state: ScanState): void {
  const live = new Set(state.live.map(({ name }) => name));
  for (const name of Object.keys(state.index)) if (!live.has(name)) delete state.index[name];
}

/** Likely matches first, then unknown and expired notebooks, then a few to refresh. */
function notebooksToRead({ index, live, full, startedAt }: ScanState, wanted: string[]): string[] {
  const age = (name: string) => startedAt - (index[name]?.at ?? 0);
  const oldestFirst = [...new Set(live.map(({ name }) => name))].sort((a, b) => age(b) - age(a));
  const likelyMatches = oldestFirst.filter((name) => wanted.some((id) => index[name]?.videos[id]));
  const required = oldestFirst.filter((name) => full || !index[name] || age(name) > MAX_AGE);
  const refresh = oldestFirst.filter((name) => age(name) > REFRESH_AGE).slice(0, REFRESH_COUNT);
  return [...new Set([...likelyMatches, ...required, ...refresh])];
}

function confirmedDuplicates(
  { index, startedAt }: ScanState,
  wanted: string[],
): Map<string, Duplicate> {
  const duplicates = new Map<string, Duplicate>();
  for (const [notebookName, { title, at, videos }] of Object.entries(index)) {
    if (at < startedAt) continue;
    for (const id of wanted) {
      if (!videos[id] || duplicates.has(id)) continue;
      duplicates.set(id, { notebookName, notebookTitle: title, sourceName: videos[id] });
    }
  }
  return duplicates;
}
