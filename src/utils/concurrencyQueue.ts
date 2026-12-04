export type ConcurrentQueueResult<T, R> = {
  completed: Array<{ item: T; result: R }>;
  failed: Array<{ item: T; error: unknown }>;
  peakConcurrency: number;
  finalConcurrency: number;
};

export type QueueControl<T> = {
  enqueue: (...items: T[]) => void;
  reportSuccess: () => void;
  reportRateLimit: (cooldownMs?: number) => void;
  getCurrentConcurrency: () => number;
};

export type AdaptiveConcurrencyOptions = {
  minConcurrency?: number;
  maxConcurrency?: number;
  initialConcurrency?: number;
  increaseAfterSuccesses?: number;
};

/**
 * Processes items with adaptive AIMD (Additive Increase, Multiplicative Decrease) concurrency.
 * Starts at initialConcurrency, ramps up slowly on smooth successes, halves immediately on 429s,
 * and keeps individual item failures isolated.
 */
export async function runConcurrentQueue<T, R>(
  initialItems: T[],
  concurrencyOrOptions: number | AdaptiveConcurrencyOptions,
  worker: (item: T, control: QueueControl<T>, workerSlot: number) => Promise<R>,
): Promise<ConcurrentQueueResult<T, R>> {
  const opts: AdaptiveConcurrencyOptions =
    typeof concurrencyOrOptions === 'number'
      ? {
          minConcurrency: concurrencyOrOptions,
          maxConcurrency: concurrencyOrOptions,
          initialConcurrency: concurrencyOrOptions,
        }
      : concurrencyOrOptions;

  const minLimit = Math.max(1, Math.min(6, Math.floor(opts.minConcurrency ?? 1)));
  const maxLimit = Math.max(minLimit, Math.min(6, Math.floor(opts.maxConcurrency ?? 4)));
  let currentLimit = Math.max(
    minLimit,
    Math.min(maxLimit, Math.floor(opts.initialConcurrency ?? maxLimit)),
  );
  let peakConcurrency = currentLimit;
  let consecutiveSuccesses = 0;
  let sharedPauseUntil = 0;
  const increaseThreshold = Math.max(1, opts.increaseAfterSuccesses ?? 2);

  const queue: T[] = [...initialItems];
  const completed: Array<{ item: T; result: R }> = [];
  const failed: Array<{ item: T; error: unknown }> = [];
  let activeWorkers = 0;

  const control: QueueControl<T> = {
    enqueue: (...moreItems: T[]) => {
      if (moreItems.length > 0) {
        queue.unshift(...moreItems);
      }
    },
    reportSuccess: () => {
      consecutiveSuccesses += 1;
      if (consecutiveSuccesses >= increaseThreshold && currentLimit < maxLimit) {
        currentLimit += 1;
        consecutiveSuccesses = 0;
        peakConcurrency = Math.max(peakConcurrency, currentLimit);
      }
    },
    reportRateLimit: (cooldownMs = 1200) => {
      consecutiveSuccesses = 0;
      currentLimit = Math.max(minLimit, Math.floor(currentLimit / 2));
      if (cooldownMs > 0) {
        sharedPauseUntil = Math.max(sharedPauseUntil, Date.now() + Math.min(cooldownMs, 8000));
      }
    },
    getCurrentConcurrency: () => currentLimit,
  };

  async function runWorker(workerSlot: number) {
    while (queue.length > 0) {
      // If AIMD reduced target concurrency, park higher-numbered slots briefly until queue shrinks or limit grows
      if (workerSlot >= currentLimit) {
        if (activeWorkers === 0 && queue.length > 0 && workerSlot === 0) {
          // Slot 0 always remains active because minLimit >= 1
        } else {
          await new Promise((r) => setTimeout(r, 120));
          if (queue.length === 0) break;
          if (workerSlot >= currentLimit) continue;
        }
      }

      const pauseRemaining = sharedPauseUntil - Date.now();
      if (pauseRemaining > 0) {
        await new Promise((r) => setTimeout(r, Math.min(pauseRemaining, 1500)));
      }

      const next = queue.shift();
      if (next === undefined) break;

      activeWorkers += 1;
      try {
        const result = await worker(next, control, workerSlot);
        completed.push({ item: next, result });
      } catch (err: unknown) {
        failed.push({ item: next, error: err });
      } finally {
        activeWorkers -= 1;
      }
    }
  }

  const maxSlots = Math.min(maxLimit, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: maxSlots }, (_, slot) => runWorker(slot)));

  return {
    completed,
    failed,
    peakConcurrency,
    finalConcurrency: currentLimit,
  };
}
