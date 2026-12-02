export type ConcurrentQueueResult<T, R> = {
  completed: Array<{ item: T; result: R }>;
  failed: Array<{ item: T; error: unknown }>;
};

export type QueueControl<T> = {
  enqueue: (...items: T[]) => void;
};

/**
 * Processes items with a bounded number of concurrent workers.
 * Individual item errors are isolated and reported without cancelling sibling workers.
 */
export async function runConcurrentQueue<T, R>(
  initialItems: T[],
  concurrency: number,
  worker: (item: T, control: QueueControl<T>) => Promise<R>,
): Promise<ConcurrentQueueResult<T, R>> {
  const limit = Math.max(1, Math.min(6, Math.floor(concurrency || 3)));
  const queue: T[] = [...initialItems];
  const completed: Array<{ item: T; result: R }> = [];
  const failed: Array<{ item: T; error: unknown }> = [];

  const control: QueueControl<T> = {
    enqueue: (...moreItems: T[]) => {
      if (moreItems.length > 0) {
        queue.unshift(...moreItems);
      }
    },
  };

  async function runWorker() {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === undefined) break;
      try {
        const result = await worker(next, control);
        completed.push({ item: next, result });
      } catch (err: unknown) {
        failed.push({ item: next, error: err });
      }
    }
  }

  const workerCount = Math.min(limit, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return { completed, failed };
}
