import { NotebookError, httpError, invalidResponseError, networkError } from './errors.ts';
import {
  toNotebookSource,
  videoIdOfSource,
  type ApiSource,
  type NotebookSource,
} from './sources.ts';
import { canonicalYouTubeUrl } from './video-urls.ts';

const API = 'https://notebook.googleapis.com/v1/';
const APP_URL = 'https://notebook.google.com/';
const MAX_PAGE_SIZE = 100;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
export const NOTEBOOK_NAME = new RegExp(`^notebooks/${UUID}$`);
const SOURCE_NAME = new RegExp(`^notebooks/${UUID}/sources/${UUID}$`);

export type Notebook = { name: string; displayName?: string; createTime?: string };
/** Video ID to source name. */
export type NotebookVideos = Record<string, string>;
/** count includes sources that are not videos or that failed: they use up the limit too. */
export type NotebookSources = { videos: NotebookVideos; count: number };
export type AddedSource = {
  url: string;
  state?: string;
  error?: string;
  source?: NotebookSource;
};
export type NotebookClient = ReturnType<typeof notebookClient>;

type Query = Record<string, string | undefined>;
type NotebooksPage = { notebooks?: Notebook[]; nextPageToken?: string };
type SourcesPage = { sources?: ApiSource[]; nextPageToken?: string };

/** Client for the Gemini Notebook API. It never retries: a repeated write could create duplicates. */
export function notebookClient(
  accessToken: string,
  projectId: string | undefined,
  fetcher: typeof fetch = fetch,
) {
  async function request<T>(method: 'GET' | 'POST', path: string, init: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    };
    if (projectId) headers['x-goog-user-project'] = projectId;
    if (init.body) headers['Content-Type'] = 'application/json';

    let response: Response;
    try {
      const url = new URL(path, API).toString();
      response = await fetcher(url, { method, headers, body: init.body, redirect: 'error' });
    } catch {
      throw networkError(method);
    }
    if (!response.ok) throw httpError(method, response.status);
    try {
      return (await response.json()) as T;
    } catch {
      throw invalidResponseError(method);
    }
  }

  function get<T>(path: string, query: Query): Promise<T> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
    return request<T>('GET', `${path}?${params}`, {});
  }

  function post<T>(path: string, body: object): Promise<T> {
    return request<T>('POST', path, { body: JSON.stringify(body) });
  }

  function getSources(notebookName: string, pageSize: number, pageToken?: string) {
    return get<SourcesPage>(`${requireNotebookName(notebookName)}/sources`, {
      pageSize: String(pageSize),
      pageToken,
    });
  }

  async function addVideo(notebookName: string, url: string): Promise<NotebookSource> {
    const source = await post<ApiSource>(`${notebookName}/sources`, { web_content: { url } });
    if (SOURCE_NAME.test(source.name) && source.name.startsWith(`${notebookName}/sources/`)) {
      return toNotebookSource(source);
    }
    throw new NotebookError(
      'Source creation outcome is unknown. Check the notebook before retrying.',
      'notebook_invalid_response',
      502,
    );
  }

  /** Adds videos one by one and stops at the first failure that would repeat or is uncertain. */
  async function addVideos(notebookName: string, urls: string[]): Promise<AddedSource[]> {
    requireNotebookName(notebookName);
    const results: AddedSource[] = [];
    let stopped = false;
    for (const url of urls) {
      if (stopped) {
        results.push({
          url,
          state: 'NOT_ATTEMPTED',
          error:
            'Not attempted after a previous authorization, quota or uncertain service failure. Check the notebook before retrying.',
        });
        continue;
      }
      try {
        results.push({ url, source: await addVideo(notebookName, url) });
      } catch (error) {
        const known = error instanceof NotebookError;
        const message = 'Source creation outcome is unknown. Check Notebook before retrying.';
        results.push({ url, error: known ? error.message : message });
        stopped = !known || [401, 403, 429].includes(error.status) || error.status >= 500;
      }
    }
    return results;
  }

  return {
    addVideos,

    async listNotebooks(limit: number, pageToken?: string) {
      const data = await get<NotebooksPage>('notebooks', { pageSize: String(limit), pageToken });
      const notebooks = data.notebooks ?? [];
      if (!Array.isArray(notebooks)) {
        throw new NotebookError(
          'Notebook list could not be verified. No notebook was created.',
          'notebook_scan_invalid',
          502,
        );
      }
      return {
        notebooks: notebooks.map(({ name, displayName, createTime }) => ({
          name: requireNotebookName(name),
          displayName,
          createTime,
        })),
        nextPageToken: data.nextPageToken ?? null,
      };
    },

    async listSources(notebookName: string, limit: number, pageToken?: string) {
      const data = await getSources(notebookName, limit, pageToken);
      return {
        notebookName,
        sources: (data.sources ?? []).map(toNotebookSource),
        nextPageToken: data.nextPageToken ?? null,
      };
    },

    /** Reads every page. onRequest is called before each API request, so callers can count them. */
    async readSources(notebookName: string, onRequest?: () => void): Promise<NotebookSources> {
      const videos: NotebookVideos = {};
      let count = 0;
      let pageToken: string | undefined;
      do {
        onRequest?.();
        const data = await getSources(notebookName, MAX_PAGE_SIZE, pageToken);
        const sources = data.sources ?? [];
        if (!Array.isArray(sources)) {
          throw new NotebookError(
            'Notebook sources could not be verified. Nothing was imported.',
            'notebook_scan_invalid',
            502,
          );
        }
        count += sources.length;
        for (const source of sources) {
          const videoId = videoIdOfSource(source);
          if (videoId) videos[videoId] = source.name;
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
      return { videos, count };
    },

    async createNotebookWithSources(title: string, videos: string[]) {
      const urls = [...new Set(videos.map(canonicalYouTubeUrl))];
      if (!title.trim() || title.length > 500 || !urls.length || urls.length > 10) {
        throw new NotebookError(
          'Use a title of 1–500 characters and 1–10 YouTube videos.',
          'invalid_input',
          400,
        );
      }
      const notebook = await post<Notebook>('notebooks', { display_name: title.trim() });
      if (!NOTEBOOK_NAME.test(notebook.name)) {
        throw new NotebookError(
          'Notebook creation returned an unexpected resource name. Check Notebook before retrying.',
          'notebook_invalid_response',
          502,
        );
      }
      const sources = await addVideos(notebook.name, urls);
      return {
        notebookName: notebook.name,
        title: notebook.displayName ?? title.trim(),
        notebookAppUrl: APP_URL,
        sources,
        ...countResults(sources),
      };
    },
  };
}

export function countResults(sources: AddedSource[]) {
  const accepted = sources.filter((result) => result.source).length;
  return {
    sourceRequestsAccepted: accepted,
    sourceRequestsFailedOrSkipped: sources.length - accepted,
  };
}

function requireNotebookName(name: string): string {
  if (NOTEBOOK_NAME.test(name)) return name;
  throw new NotebookError('Invalid notebook resource name.', 'invalid_notebook', 400);
}
