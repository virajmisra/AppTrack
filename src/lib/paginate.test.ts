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
  assert.equal(table.calls.length, 4);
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

  assert.deepEqual(table.calls, [
    [0, 99],
    [100, 199],
    [200, 299],
  ]);
});

test("a total that is an exact multiple of the page size terminates", async () => {
  // The case a `while (batch.length === pageSize)` loop gets wrong in the other direction: the
  // last full page looks like there is more, so one extra request is needed to learn there isn't.
  const table = fakeTable(200, 100);
  const { data } = await fetchAllRows(table.fetchPage, 100);

  assert.equal(data?.length, 200);
  assert.equal(table.calls.length, 3);
  assert.deepEqual(table.calls[2], [200, 299]);
});

test("an empty table yields no rows rather than an error", async () => {
  const table = fakeTable(0, 100);
  const { data, error } = await fetchAllRows(table.fetchPage, 100);

  assert.deepEqual(data, []);
  assert.equal(error, null);
  assert.equal(table.calls.length, 1);
});

test("an error stops the walk and is returned rather than thrown", async () => {
  let calls = 0;
  const { data, error } = await fetchAllRows(async (from) => {
    calls++;
    if (from === 0) return { data: [{ id: 1 }, { id: 2 }], error: null };
    return { data: null, error: { message: "connection reset" } };
  }, 2);

  assert.equal(error?.message, "connection reset");
  // The partial read comes back with the error, so a caller that reports the error can still say
  // how far it got.
  assert.equal(data?.length, 2);
  assert.equal(calls, 2);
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
