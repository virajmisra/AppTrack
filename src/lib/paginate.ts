/** Reading a table that has outgrown one PostgREST response.
 *
 * PostgREST answers an unranged request with at most 1,000 rows and **reports no error** — the
 * response looks exactly like a complete one. `scripts/db.sh` has paged past this from the
 * beginning (see AGENTS.md); the application code did not, and by the time the Workday boards
 * landed there were 3,315 active postings, so every unranged read was quietly seeing the first
 * 1,000 of them and the display filters were narrowing a third of the corpus.
 *
 * Kept free of `server-only` so `node --test` can reach it, the same split as `company-name.ts`
 * out of `target-companies.ts`. It never touches Supabase itself: the caller hands over a
 * function that fetches one range, which is also what makes it testable with a plain fake.
 */

/** PostgREST's default ceiling on an unranged response. */
export const POSTGREST_MAX_ROWS = 1000;

/** 200 pages is 200,000 rows at the default size — far past any table this app reads, and here
 * only so a misbehaving endpoint that keeps returning full pages cannot spin forever. */
const MAX_PAGES = 200;

/** How many pages to ask for at once, once a table is known to be bigger than one page.
 *
 * The pages are independent ranges, so nothing but the old `for` loop required them to be serial —
 * and serial is what made them expensive. The postings walk is ten pages, and every one of them
 * was a full round trip to a database in another region before the next could start.
 *
 * Four rather than ten-at-once, because the cost of guessing wrong is asymmetric. The last wave
 * over-fetches: a walk that ends mid-wave has already issued the remaining requests of that wave,
 * so a wider wave means more wasted queries against a table whose size nobody knows in advance.
 * Four cuts the postings walk from ten round trips to four while wasting at most three. */
const PAGE_CONCURRENCY = 4;

export interface PageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

/** Fetches one inclusive `[from, to]` range, the way `.range()` does. */
export type PageFetcher<T> = (from: number, to: number) => PromiseLike<PageResult<T>>;

/**
 * Walks every page and returns the rows as one array.
 *
 * The result deliberately mirrors a supabase-js response — `{ data, error }` — so a call site
 * keeps the error handling it already had. An error stops the walk and is returned with whatever
 * had been read so far, rather than thrown, for the same reason.
 *
 * **The query must impose a total order.** Paging relies on the server returning rows in a
 * deterministic sequence across separate requests, and Postgres promises nothing about how it
 * breaks ties. A sort on a column with duplicates (`posted_at`, which many postings share and
 * others leave null) can place the same row on two pages, or on neither. Every caller therefore
 * orders by a unique column — the primary key — after whatever it really wants to sort by.
 *
 * **The first page is fetched alone, and only then does it fan out.** Most callers here read small
 * tables — applications, hidden postings, tier notes — where one page is the whole answer, and
 * speculatively firing four requests at a thirty-row table would spend three of them to learn
 * nothing. A table that fills its first page is the only one worth fanning out over.
 *
 * Results are assembled strictly in page order however they arrive, so a short page still ends the
 * walk and the *first* error in page order is the one returned — not whichever request happened to
 * fail soonest. Concurrency changes how fast the walk runs, never what it returns.
 */
export async function fetchAllRows<T>(
  fetchPage: PageFetcher<T>,
  pageSize: number = POSTGREST_MAX_ROWS,
  concurrency: number = PAGE_CONCURRENCY
): Promise<PageResult<T>> {
  const rows: T[] = [];

  const first = await fetchPage(0, pageSize - 1);
  if (first.error) return { data: rows, error: first.error };

  const firstBatch = first.data ?? [];
  rows.push(...firstBatch);
  // A short page is the last page, so a table that fits in one response costs exactly one request.
  if (firstBatch.length < pageSize) return { data: rows, error: null };

  const width = Math.max(1, Math.trunc(concurrency));

  for (let page = 1; page < MAX_PAGES; ) {
    const wave = Math.min(width, MAX_PAGES - page);
    const results = await Promise.all(
      Array.from({ length: wave }, (_, offset) => {
        const from = (page + offset) * pageSize;
        return fetchPage(from, from + pageSize - 1);
      })
    );

    // Scanned in page order, not completion order: that is what keeps the answer identical to the
    // serial walk's. Anything after a short page or an error in the same wave is discarded, which
    // it must be — those requests were speculative.
    for (const { data, error } of results) {
      if (error) return { data: rows, error };

      const batch = data ?? [];
      rows.push(...batch);
      if (batch.length < pageSize) return { data: rows, error: null };
    }

    page += wave;
  }

  // Never reached in practice. Said out loud rather than returned silently, because a truncated
  // read that reports success is the exact failure this module exists to remove.
  console.warn(
    `[paginate] stopped at ${MAX_PAGES} pages (${rows.length} rows); the result may be incomplete.`
  );
  return { data: rows, error: null };
}
