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
 */
export async function fetchAllRows<T>(
  fetchPage: PageFetcher<T>,
  pageSize: number = POSTGREST_MAX_ROWS
): Promise<PageResult<T>> {
  const rows: T[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * pageSize;
    const { data, error } = await fetchPage(from, from + pageSize - 1);

    if (error) return { data: rows, error };

    const batch = data ?? [];
    rows.push(...batch);

    // A short page is the last page. An exactly-full final page costs one extra empty request,
    // which is the price of not guessing.
    if (batch.length < pageSize) return { data: rows, error: null };
  }

  // Never reached in practice. Said out loud rather than returned silently, because a truncated
  // read that reports success is the exact failure this module exists to remove.
  console.warn(
    `[paginate] stopped at ${MAX_PAGES} pages (${rows.length} rows); the result may be incomplete.`
  );
  return { data: rows, error: null };
}
