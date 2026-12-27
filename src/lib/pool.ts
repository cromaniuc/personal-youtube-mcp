/**
 * Runs the worker over all items with limited concurrency. Workers allow six simultaneous
 * outgoing connections, so the default stays below that.
 *
 * After a failure no new item starts. The error is thrown once the items in flight have settled,
 * so callers can still save the progress those made.
 */
export async function pool<T>(
  items: T[],
  worker: (item: T) => Promise<void>,
  size = 5,
): Promise<void> {
  const queue = [...items];
  const failures: unknown[] = [];

  async function drain(): Promise<void> {
    while (queue.length && !failures.length) {
      try {
        await worker(queue.shift()!);
      } catch (error) {
        failures.push(error);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, drain));
  if (failures.length) throw failures[0];
}
