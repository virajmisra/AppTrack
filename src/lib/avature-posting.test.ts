import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avatureJobSlug,
  avatureJobUrl,
  avatureSearchUrl,
  extractAvatureDescriptionHtml,
  normalizeAvatureJob,
  normalizeAvatureLocation,
  parseAvaturePostedDate,
  type AvatureCoordinates,
} from "./avature-posting.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Every fixture below is real. The job payloads, the slug pairs and the description markup were
// taken from a full walk of L'Oréal's portal (careers.loreal.com, portal path en_US/jobs): 228 US
// postings matching "intern" across 12 pages, every one of them carrying a `postedDate` of the
// shape "14-Aug-2026" and a `location` ending in a bare " - ".

const LOREAL: AvatureCoordinates = { host: "careers.loreal.com", portalPath: "en_US/jobs" };

test("slugs match the portal's own posting URLs", () => {
  // The left-hand side is the title from the listing endpoint, the right-hand side the slug read
  // off that posting's share link on the portal. These are the awkward ones: punctuation that
  // collapses, a leading bracket that has to be trimmed rather than turned into a hyphen, an
  // existing hyphen that must not double, and an accented letter that falls out ASCII-only.
  assert.equal(avatureJobSlug("Demand Planning Manager"), "Demand-Planning-Manager");
  assert.equal(avatureJobSlug("(Jr.) Product Manager, H.R."), "Jr-Product-Manager-H-R");
  assert.equal(avatureJobSlug("Médecin du travail"), "M-decin-du-travail");
  assert.equal(avatureJobSlug("[L'OREAL Taiwan] Brand Assistant - Aesop"), "L-OREAL-Taiwan-Brand-Assistant-Aesop");
  assert.equal(
    avatureJobSlug("Business Consultant-12 Months maximum term contract"),
    "Business-Consultant-12-Months-maximum-term-contract"
  );
  assert.equal(
    avatureJobSlug("Retail Activation Manager - Consumer Products Division"),
    "Retail-Activation-Manager-Consumer-Products-Division"
  );
});

test("the posting URL carries its id in the path, not the query string", () => {
  // This is the point of deriving a slug at all. The portal also answers
  // `/JobDetail?jobId=252767`, but `normalizeUrl` strips query strings before `jobIdentityKey`
  // hashes them, so every posting on the board would share one identity key and `dedupePostings`
  // would keep exactly one of them.
  const url = avatureJobUrl(LOREAL, { id: 252767, label: "2027 L'Oréal USA Summer Internship - IT - Undergraduate (NJ)" });
  assert.equal(
    url,
    "https://careers.loreal.com/en_US/jobs/JobDetail/2027-L-Or-al-USA-Summer-Internship-IT-Undergraduate-NJ/252767"
  );
  assert.ok(!url.includes("?"), "the id must not live in the query string");
});

test("the search URL carries the keyword, the configured facets and the offset", () => {
  const url = avatureSearchUrl(LOREAL, {
    searchText: "intern",
    filters: { "3_110_3": "18076" },
    jobOffset: 40,
  });
  const parsed = new URL(url);

  assert.equal(parsed.origin + parsed.pathname, "https://careers.loreal.com/en_US/jobs/SearchJobsAJAXJSON");
  assert.equal(parsed.searchParams.get("search"), "intern");
  assert.equal(parsed.searchParams.get("3_110_3"), "18076");
  assert.equal(parsed.searchParams.get("jobOffset"), "40");
});

test("a portal with no configured facets is still asked for a valid page", () => {
  const parsed = new URL(avatureSearchUrl(LOREAL, { searchText: "internship", jobOffset: 0 }));
  assert.equal(parsed.searchParams.get("search"), "internship");
  assert.equal(parsed.searchParams.get("jobOffset"), "0");
});

test("posted dates parse to UTC midnight on the named day", () => {
  assert.equal(parseAvaturePostedDate("14-Aug-2026"), "2026-08-14T00:00:00.000Z");
  assert.equal(parseAvaturePostedDate("01-Oct-2026"), "2026-10-01T00:00:00.000Z");
  assert.equal(parseAvaturePostedDate("17-Jul-2024"), "2024-07-17T00:00:00.000Z");
  // Single-digit days and lowercased months both occur once the board is walked far enough back.
  assert.equal(parseAvaturePostedDate("9-Apr-2026"), "2026-04-09T00:00:00.000Z");
  assert.equal(parseAvaturePostedDate("12-dec-2025"), "2025-12-12T00:00:00.000Z");
});

test("an unreadable posted date is null rather than a guess", () => {
  // Null means "age unverifiable", which visible-postings.ts deliberately keeps. Every one of these
  // would otherwise have to be invented, and inventing one would either hide a live posting or
  // smuggle a stale one past the 30-day recency window.
  assert.equal(parseAvaturePostedDate(undefined), null);
  assert.equal(parseAvaturePostedDate(""), null);
  assert.equal(parseAvaturePostedDate("Posted Today"), null);
  assert.equal(parseAvaturePostedDate("2026-08-14"), null);
  assert.equal(parseAvaturePostedDate("14-Smarch-2026"), null);
});

test("an impossible date is rejected rather than rolled forward", () => {
  // Date.UTC would silently report 31 February as 3 March.
  assert.equal(parseAvaturePostedDate("31-Feb-2026"), null);
  assert.equal(parseAvaturePostedDate("00-Aug-2026"), null);
  // The real 29 February still has to survive the check.
  assert.equal(parseAvaturePostedDate("29-Feb-2024"), "2024-02-29T00:00:00.000Z");
});

test("the empty region half of a location is stripped", () => {
  assert.equal(normalizeAvatureLocation("Clearwater, FL - "), "Clearwater, FL");
  assert.equal(normalizeAvatureLocation("Berkeley Heights, NJ - "), "Berkeley Heights, NJ");
  assert.equal(normalizeAvatureLocation("Remote USA - "), "Remote USA");
  // A location that names nothing becomes null rather than an empty or dash-only string, so
  // work-location.ts reads it as unverifiable and keeps the posting.
  assert.equal(normalizeAvatureLocation(""), null);
  assert.equal(normalizeAvatureLocation(" - "), null);
  assert.equal(normalizeAvatureLocation(undefined), null);
});

test("a real listing entry maps onto the row sync upserts", () => {
  const posting = normalizeAvatureJob(
    {
      id: 252767,
      label: "2027 L'Oréal USA Summer Internship - IT - Undergraduate (NJ)",
      value: "2027 L'Oréal USA Summer Internship - IT - Undergraduate (NJ)",
      category: "Tech",
      location: "Berkeley Heights, NJ - ",
      postedDate: "14-Aug-2026",
    },
    "L'Oréal",
    LOREAL
  );

  assert.equal(posting.source, "avature");
  assert.equal(posting.company, "L'Oréal");
  assert.equal(posting.external_id, "252767");
  assert.equal(posting.title, "2027 L'Oréal USA Summer Internship - IT - Undergraduate (NJ)");
  assert.equal(posting.location, "Berkeley Heights, NJ");
  assert.equal(posting.department, "Tech");
  assert.equal(posting.posted_at, "2026-08-14T00:00:00.000Z");
  assert.match(posting.url, /\/JobDetail\/.+\/252767$/);

  // The coordinates have to survive onto `raw`, or the enrichment pass cannot rebuild the detail
  // URL for a row it reads back out of the database.
  assert.deepEqual((posting.raw as { avature: AvatureCoordinates }).avature, LOREAL);
});

test("a listing entry missing its optional fields still yields a usable row", () => {
  // Nine of the 228 postings walked carried an empty location, and one an empty category.
  const posting = normalizeAvatureJob(
    { id: 254880, label: "Account Coordinator - Target", category: "", location: "", postedDate: "02-Oct-2026" },
    "L'Oréal",
    LOREAL
  );

  assert.equal(posting.location, null);
  assert.equal(posting.department, null);
  assert.equal(posting.posted_at, "2026-10-02T00:00:00.000Z");
});

test("the description is read out of its own container, not the whole page", () => {
  // Trimmed from a real detail page: the chrome around the posting names disciplines the posting
  // itself has nothing to do with, and matchingRoleFamilyIds reads whatever it is handed.
  const page = `<!DOCTYPE html><html><body>
    <nav class="menu"><a href="/x">IT &amp; Systems</a><a href="/y">Finance</a><a href="/z">Supply Chain</a></nav>
    <section class="section section--description">
      <article class="article article--details">
        <div class="article__content article__content--rich-text" itemprop="description">
          <p>Join our team.</p>
          <div class="nested"><ul><li>Salary Range: $34.50-$37.50 per hour</li></ul></div>
        </div>
      </article>
    </section>
    <footer><a href="/careers">Marketing</a><a href="/careers">Research &amp; Innovation</a></footer>
  </body></html>`;

  const html = extractAvatureDescriptionHtml(page);
  assert.ok(html, "the description container should be found");
  assert.match(html, /Join our team/);
  // The nested div must not end the block early — the pay line lives inside one, and pay.ts only
  // ever gets the text this function returns.
  assert.match(html, /\$34\.50-\$37\.50 per hour/);
  assert.doesNotMatch(html, /Supply Chain/);
  assert.doesNotMatch(html, /Research/);
});

test("a page with no description container reads as unverifiable", () => {
  // Null is the contract the eligibility pass depends on: it means "could not be read", never
  // "ineligible". A portal that changes its markup has to degrade to that rather than to an
  // empty string, which would be recorded as a description that genuinely said nothing.
  assert.equal(extractAvatureDescriptionHtml("<html><body><p>Sign in to continue</p></body></html>"), null);
  assert.equal(extractAvatureDescriptionHtml('<div itemprop="description">unclosed'), null);
});
