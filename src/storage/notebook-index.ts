import { logError } from '../lib/log.ts';
import type { NotebookVideos } from '../notebooks/client.ts';

/** Which videos each notebook holds, by notebook name. `at` is when the notebook was last read. */
export type NotebookIndex = Record<string, { title?: string; at: number; videos: NotebookVideos }>;
export type NotebookIndexStore = ReturnType<typeof notebookIndexStore>;

export function notebookIndexStore(kv: KVNamespace, owner: string) {
  const key = `personal-mcp:notebook-index:v1:${owner}`;
  return {
    async load(): Promise<NotebookIndex> {
      return (await kv.get<NotebookIndex>(key, 'json')) ?? {};
    },
    /** Best effort: the index is a cache, so a KV failure must not fail a finished import. */
    async save(index: NotebookIndex): Promise<void> {
      try {
        await kv.put(key, JSON.stringify(index));
      } catch {
        logError('index_save_failed');
      }
    },
  };
}
