import { logError } from '../lib/log.ts';

export type FeedCheckpoint = {
  /** End of the last completed check. */
  at: string;
  /**
   * Videos published in the final hour of that check. The next one reads that hour again, to catch
   * uploads that reach the API late, and skips these.
   */
  seen: string[];
};
export type FeedCheckpointStore = ReturnType<typeof feedCheckpointStore>;

export function feedCheckpointStore(kv: KVNamespace, owner: string) {
  const key = `personal-mcp:feed-checkpoint:v1:${owner}`;
  return {
    load: () => kv.get<FeedCheckpoint>(key, 'json'),
    /** Best effort: returns whether the checkpoint was saved. */
    async save(checkpoint: FeedCheckpoint): Promise<boolean> {
      try {
        await kv.put(key, JSON.stringify(checkpoint));
        return true;
      } catch {
        logError('checkpoint_save_failed');
        return false;
      }
    },
  };
}
