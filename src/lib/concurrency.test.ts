import { test } from "node:test";
import assert from "node:assert/strict";
import { mapWithConcurrency } from "./concurrency.ts";

// Run with: npm test   (node --test --experimental-strip-types)

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("results come back in input order, not completion order", async () => {
  const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
  const run = mapWithConcurrency([0, 1, 2], 3, async (item) => {
    await gates[item].promise;
    return item * 10;
  });
  // Finish them backwards.
  gates[2].resolve();
  gates[1].resolve();
  gates[0].resolve();
  assert.deepEqual(await run, [0, 10, 20]);
});

test("never runs more than `limit` at once", async () => {
  let running = 0;
  let peak = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);
  await mapWithConcurrency(items, 4, async (item) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, item % 3));
    running--;
    return item;
  });
  assert.equal(peak, 4);
});

test("a short task's worker picks up the next item rather than waiting for a long one", async () => {
  // The reason this is a pool and not chunk + Promise.all: with a batch of 2, the slow first item
  // would block the third from starting. Two workers must get through all four.
  const order: number[] = [];
  const slow = deferred<void>();
  const items = [0, 1, 2, 3];
  const run = mapWithConcurrency(items, 2, async (item) => {
    if (item === 0) await slow.promise;
    order.push(item);
    return item;
  });
  // Items 1, 2 and 3 all complete while item 0 is still held.
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(order, [1, 2, 3]);
  slow.resolve();
  assert.deepEqual(await run, [0, 1, 2, 3]);
});

test("an empty list does no work", async () => {
  let calls = 0;
  const result = await mapWithConcurrency([], 4, async () => {
    calls++;
    return 1;
  });
  assert.deepEqual(result, []);
  assert.equal(calls, 0);
});

test("a limit above the item count starts one worker per item", async () => {
  let running = 0;
  let peak = 0;
  await mapWithConcurrency([1, 2], 10, async (item) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    running--;
    return item;
  });
  assert.equal(peak, 2);
});

test("a rejection propagates rather than being swallowed", async () => {
  await assert.rejects(
    () =>
      mapWithConcurrency([1, 2, 3], 2, async (item) => {
        if (item === 2) throw new Error("board unreachable");
        return item;
      }),
    /board unreachable/
  );
});
