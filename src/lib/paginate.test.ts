import test from "node:test";
import assert from "node:assert/strict";
import { fetchAllRows, POSTGREST_MAX_ROWS } from "./paginate.ts";

/** A fake PostgREST: holds `total` rows and honours an inclusive range, capping each response at
 * `pageSize` the way the real one does. Records the ranges it was asked for, because "did it stop
 * asking?" is half of what these tests are checking. */
function fakeTable(total: number, pageSize: number) {
  const calls: [number, number][] = [];
  const rows = Array.from({ length: total }, (_, i) => ({ id: i }));

  return {
    calls,
    fetchPage: async (from: number, to: number) => {
      calls.push([from, to]);
      const end = Math.min(to, from + pageSize - 1);
      return { data: rows.slice(from, end + 1), error: null };
    },
  };
}

test("the default page size is PostgREST's own ceiling", () => {
  assert.equal(POSTGREST_MAX_ROWS, 1000);
});

test("a table smaller than one page is read in a single request", async () => {
  // The first page is deliberately fetched alone: most callers here read small tables, and firing
  // a speculative wave at a thirty-row table would spend three requests to learn nothing.
  const table = fakeTable(30, 100);
  const { data, error } = await fetchAllRows(table.fetchPage, 100);

  assert.equal(error, null);
  assert.equal(data?.length, 30);
  assert.equal(table.calls.length, 1);
});

test("rows past the first page are no longer lost", async () => {
  // The real shape of the bug: 3,315 active postings read through a 1,000-row cap returned 1,000.
  const table = fakeTable(3315, 1000);
  const { data } = await fetchAllRows(table.fetchPage, 1000);

  assert.equal(data?.length, 3315);
});

test("pages are concatenated in order, with no row repeated or skipped", async () => {
  const table = fakeTable(250, 100);
  const { data } = await fetchAllRows(table.fetchPage, 100);

  assert.deepEqual(
    data?.map((row) => row.id),
    Array.from({ length: 250 }, (_, i) => i)
  );
});

test("the requested ranges are contiguous and inclusive", async () => {
  const table = fakeTable(250, 100);
  await fetchAllRows(table.fetchPage, 100);

  // Sorted, because after the first page they are issued concurrently and may be recorded in any
  // order. What matters is that they tile the table from zero with no gap and no overlap.
  const sorted = [...table.calls].sort((a, b) => a[0] - b[0]);
  sorted.forEach(([from, to], index) => {
    assert.equal(from, index * 100);
    assert.equal(to, index * 100 + 99);
  });
});

test("a total that is an exact multiple of the page size terminates", async () => {
  // The case a `while (batch.length === pageSize)` loop gets wrong in the other direction: the
  // last full page looks like there is more, so a further request is needed to learn there isn't.
  const table = fakeTable(200, 100);
  const { data } = await fetchAllRows(table.fetchPage, 100);

  assert.equal(data?.length, 200);
  assert.ok(table.calls.some(([from]) => from === 200), "asked past the end to learn it had ended");
});

test("an empty table yields no rows rather than an error", async () => {
  const table = fakeTable(0, 100);
  const { data, error } = await fetchAllRows(table.fetchPage, 100);

  assert.deepEqual(data, []);
  assert.equal(error, null);
  assert.equal(table.calls.length, 1);
});

test("an error stops the walk and is returned rather than thrown", async () => {
  const { data, error } = await fetchAllRows(async (from) => {
    if (from === 0) return { data: [{ id: 1 }, { id: 2 }], error: null };
    return { data: null, error: { message: "connection reset" } };
  }, 2);

  assert.equal(error?.message, "connection reset");
  // The partial read comes back with the error, so a caller that reports the error can still say
  // how far it got.
  assert.equal(data?.length, 2);
});

test("a null data page is treated as empty rather than crashing", async () => {
  const { data, error } = await fetchAllRows(async () => ({ data: null, error: null }), 100);

  assert.deepEqual(data, []);
  assert.equal(error, null);
});

test("the walk is bounded when a table never returns a short page", async () => {
  // A misbehaving endpoint that always answers with a full page must not spin forever.
  let calls = 0;
  const { data } = await fetchAllRows(async () => {
    calls++;
    return { data: [{ id: calls }], error: null };
  }, 1);

  assert.equal(calls, 200);
  assert.equal(data?.length, 200);
});

// ---------------------------------------------------------------------------
// Fanning out past the first page
// ---------------------------------------------------------------------------

test("pages past the first are requested concurrently, not one after another", async () => {
  // The point of the change: ten serial round trips to a database in another region was most of
  // what made the Postings tab slow to open. This pins that they overlap, which a call count
  // cannot — a serial walk issues the same ranges, just never at the same time.
  let inFlight = 0;
  let peak = 0;

  const { data } = await fetchAllRows(
    async (from) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight--;
      return { data: from < 20 ? [{ id: from }] : [], error: null };
    },
    1,
    4
  );

  assert.equal(peak, 4, "four pages were in flight at once");
  assert.equal(data?.length, 20);
});

test("the first page is never part of a wave", async () => {
  // It is fetched alone on purpose, so a small table costs one request rather than four.
  let peak = 0;
  let inFlight = 0;

  await fetchAllRows(
    async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight--;
      return { data: [], error: null };
    },
    100,
    4
  );

  assert.equal(peak, 1);
});

test("a short page ends the walk even when later pages of its wave came back full", async () => {
  // The speculative requests of the last wave are exactly that: if page 2 is short, page 3 is past
  // the end and anything it returned is not part of the answer, however it was produced.
  const { data } = await fetchAllRows(
    async (from) => {
      if (from === 0) return { data: [{ id: 0 }, { id: 1 }], error: null };
      if (from === 2) return { data: [{ id: 2 }], error: null }; // short
      return { data: [{ id: 99 }, { id: 100 }], error: null }; // must be discarded
    },
    2,
    4
  );

  assert.deepEqual(data?.map((row) => row.id), [0, 1, 2]);
});

test("the first error in page order wins, not the request that failed soonest", async () => {
  // Concurrency must not change which error a caller sees. The later page fails immediately and
  // the earlier one takes a tick; page order still decides.
  const { data, error } = await fetchAllRows(
    async (from) => {
      if (from === 0) return { data: [{ id: 0 }], error: null };
      if (from === 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { data: null, error: { message: "page one" } };
      }
      return { data: null, error: { message: "page two" } };
    },
    1,
    4
  );

  assert.equal(error?.message, "page one");
  assert.equal(data?.length, 1);
});

test("over-fetching at the end is bounded by the wave width", async () => {
  // The cost of not knowing a table's size in advance: the wave that finds the end has already
  // issued its remaining requests. Bounded, and the reason the width is four rather than ten.
  const table = fakeTable(250, 100);
  await fetchAllRows(table.fetchPage, 100, 4);

  const past = table.calls.filter(([from]) => from >= 250);
  assert.ok(past.length <= 3, `wasted at most three requests, wasted ${past.length}`);
});

test("a concurrency of one still reads the whole table", async () => {
  // The serial walk is still reachable, and still correct — worth pinning, because it is what a
  // caller would fall back to if the fan-out ever had to be turned off.
  const table = fakeTable(250, 100);
  const { data } = await fetchAllRows(table.fetchPage, 100, 1);

  assert.equal(data?.length, 250);
  assert.deepEqual(table.calls, [
    [0, 99],
    [100, 199],
    [200, 299],
  ]);
});
