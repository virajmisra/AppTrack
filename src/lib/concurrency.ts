/** A bounded-concurrency `map`, kept pure and free of `server-only` so `node --test` can reach it,
 * the same split as `paginate.ts`.
 *
 * `sync.ts` walked its boards one after another, which was fine at 48 sources and stops being fine
 * as the config grows: a sync has a hard 300-second ceiling (`maxDuration` on the sync route), and
 * the boards are pure I/O, so the wall-clock cost of the sequential loop was almost all waiting.
 *
 * This is a worker pool rather than `chunk` + `Promise.all` because board sizes vary by more than
 * an order of magnitude — one Workday board walks 40 pages while most walk one — and a batch waits
 * for its slowest member. A pool lets a short board's worker pick up the next board immediately.
 *
 * Results come back in input order however they finish, so a caller can still report its sources
 * in the order they were configured. A rejected `run` rejects the whole call: callers that want a
 * failure recorded rather than propagated catch inside `run`, which is what `syncBoard` does. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;

  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await run(items[index], index);
    }
  }

  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}
