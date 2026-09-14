/** The "top picks" record: which postings a session judged worth applying to next, and why.
 *
 * Pure and unit-tested, like `company-research.ts` and `posting-filters.ts` — the `server-only`
 * file read sits on top of it in `load-top-picks.ts`, so these can run under `node --test`. The
 * explicit `.ts` extension on sibling imports is required for the same reason.
 *
 * The file this parses is written by the `top-picks` skill, never by the app: judging whether
 * someone would land a role means reading a description against a resume, which is a reading and
 * not a score. The app's job is only to look the answer back up and colour the row.
 */
import { normalizeCompanyName } from "./company-name.ts";

/** One pick, as the skill writes it. `postingId` is the reliable key; `url` is the fallback for a
 * posting that was deactivated and re-ingested under a new row id between runs. Everything past
 * `why` is optional because a pick is worth recording even when only the headline reason is. */
export interface TopPick {
  rank: number;
  company: string;
  title: string;
  postingId?: string;
  url?: string;
  /** One or two sentences: the reason this posting is worth an evening. Shown under the title. */
  why: string;
  /** Named resume item / posting requirement pairs — the evidence behind `why`. */
  matches?: string[];
  /** The one real gap, stated plainly. Recorded so a pick can't quietly overstate the fit. */
  gap?: string;
  /** What this company's interview loop actually consists of — the rounds, their content, and how
   * long they take. Sourced from the company's `why` write-up in `company-tiers.json` when it has
   * one; says the loop is undocumented when it does not, rather than passing the tier's generic
   * note off as research into this company. Optional only because a company can genuinely have no
   * public reports, never as licence to skip it when the research exists. */
  interview?: string;
  /** Why it can't wait — a stated deadline, or how close it is to leaving the 30-day window. */
  urgency?: string;
}

export interface TopPicksFile {
  /** ISO date of the run that produced these. Stale picks are still shown — the feed moving on is
   * what removes them, since a posting that leaves the feed can't be matched any more. */
  generatedAt?: string;
  /** What the pool looked like that run, e.g. "480 postings, short on ready_now AI roles". */
  note?: string;
  picks: TopPick[];
}

/** What a row needs to render the accent *and* the popover behind it: the whole judgement, minus
 * the keys used to match the posting.
 *
 * Carried inline on `PostingRowData` rather than fetched on open like the company research is.
 * That popover fetches because the tier file's prose is ~46KB across 400 companies and would
 * roughly double the Postings RSC payload; this is at most five picks, a couple of kilobytes, so
 * an endpoint and a cache would be more moving parts than the thing they'd save. */
export interface TopPickMark {
  rank: number;
  why: string;
  matches?: string[];
  gap?: string;
  interview?: string;
  urgency?: string;
}

export interface TopPickIndex {
  byPostingId: Map<string, TopPickMark>;
  byUrl: Map<string, TopPickMark>;
  /** Company+title, both normalized — the last resort, for a pick recorded by hand without ids. */
  byCompanyTitle: Map<string, TopPickMark>;
}

const EMPTY_INDEX = (): TopPickIndex => ({
  byPostingId: new Map(),
  byUrl: new Map(),
  byCompanyTitle: new Map(),
});

/** Trailing slashes and query strings differ between the feed's URL and one pasted out of a
 * browser; neither difference means a different posting. */
function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function companyTitleKey(company: string, title: string): string {
  return `${normalizeCompanyName(company)} ${title.trim().toLowerCase()}`;
}

/**
 * Build the lookup a posting row uses. Picks are keyed three ways because the skill writes ids,
 * but a human editing the file by hand — the way `target-companies.json` and `company-tiers.json`
 * are meant to be edited — will not have one.
 *
 * A lower rank wins a collision, so re-running the skill without clearing the file can't let a
 * stale rank 4 shadow a fresh rank 1 for the same posting.
 */
export function buildTopPickIndex(file: Partial<TopPicksFile> | null | undefined): TopPickIndex {
  const index = EMPTY_INDEX();
  if (!file?.picks) return index;

  for (const pick of file.picks) {
    if (!pick || typeof pick.rank !== "number" || !pick.company || !pick.title) continue;
    const mark: TopPickMark = {
      rank: pick.rank,
      why: pick.why ?? "",
      // Dropped when absent rather than kept as an empty array/string, so the popover can render
      // each section on presence alone instead of re-checking for emptiness.
      ...(pick.matches?.length ? { matches: pick.matches } : {}),
      ...(pick.gap ? { gap: pick.gap } : {}),
      ...(pick.interview ? { interview: pick.interview } : {}),
      ...(pick.urgency ? { urgency: pick.urgency } : {}),
    };

    const claim = (map: Map<string, TopPickMark>, key: string) => {
      const existing = map.get(key);
      if (!existing || mark.rank < existing.rank) map.set(key, mark);
    };

    if (pick.postingId) claim(index.byPostingId, pick.postingId);
    if (pick.url) claim(index.byUrl, normalizeUrl(pick.url));
    claim(index.byCompanyTitle, companyTitleKey(pick.company, pick.title));
  }
  return index;
}

/** Enough headroom for a run that judged more than five postings worth the evening, and low
 * enough that a malformed post cannot fill the column with a feed dump. */
export const MAX_TOP_PICKS = 25;

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(trimmedString)
    .filter((entry) => entry.length > 0)
    .slice(0, limit);
}

/**
 * Validates a picks payload posted to `PUT /api/top-picks`.
 *
 * Hand-written rather than schema-library-based, matching `parseResumeAssessment` and the
 * reconcile route's `toRawEmail` — the project has no validation dependency and this is not the
 * place to add one. Strict about the shape and forgiving about everything else, and it throws with
 * a message the caller can act on, because the caller is a Claude session reading the error.
 *
 * A pick missing `rank`, `company`, `title` or `why` is rejected rather than dropped: the file
 * used to be written by hand and a silently swallowed pick would read as the skill having chosen
 * not to include it.
 */
export function parseTopPicksPayload(value: unknown): TopPicksFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object with a \"picks\" array.");
  }
  const record = value as Record<string, unknown>;

  if (!Array.isArray(record.picks)) throw new Error('Missing a "picks" array.');
  if (record.picks.length > MAX_TOP_PICKS) {
    throw new Error(`Too many picks: ${record.picks.length}, the maximum is ${MAX_TOP_PICKS}.`);
  }

  const picks: TopPick[] = record.picks.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Pick ${index + 1} is not an object.`);
    }
    const row = entry as Record<string, unknown>;

    const rank = typeof row.rank === "number" && Number.isFinite(row.rank) ? Math.round(row.rank) : null;
    if (rank === null || rank < 1) throw new Error(`Pick ${index + 1} needs a "rank" of 1 or more.`);

    const company = trimmedString(row.company);
    const title = trimmedString(row.title);
    const why = trimmedString(row.why);
    if (!company) throw new Error(`Pick ${index + 1} needs a "company".`);
    if (!title) throw new Error(`Pick ${index + 1} needs a "title".`);
    if (!why) throw new Error(`Pick ${index + 1} needs a "why" — it is the line printed under the title.`);

    const postingId = trimmedString(row.postingId);
    const url = trimmedString(row.url);
    const gap = trimmedString(row.gap);
    const interview = trimmedString(row.interview);
    const urgency = trimmedString(row.urgency);
    const matches = stringList(row.matches, 12);

    return {
      rank,
      company,
      title,
      why,
      ...(postingId ? { postingId } : {}),
      ...(url ? { url } : {}),
      ...(matches.length ? { matches } : {}),
      ...(gap ? { gap } : {}),
      ...(interview ? { interview } : {}),
      ...(urgency ? { urgency } : {}),
    };
  });

  const generatedAt = trimmedString(record.generatedAt);
  const note = trimmedString(record.note);

  return {
    ...(generatedAt ? { generatedAt } : {}),
    ...(note ? { note } : {}),
    picks,
  };
}

/** Most specific key first: a posting id is unambiguous, a URL nearly so, and company+title is a
 * guess that two sibling reqs at one company could both answer. */
export function getTopPick(
  posting: { id: string; url: string; company: string; title: string },
  index: TopPickIndex
): TopPickMark | null {
  return (
    index.byPostingId.get(posting.id) ??
    index.byUrl.get(normalizeUrl(posting.url)) ??
    index.byCompanyTitle.get(companyTitleKey(posting.company, posting.title)) ??
    null
  );
}
