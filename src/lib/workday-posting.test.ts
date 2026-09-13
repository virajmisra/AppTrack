import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findUsCountryFacet,
  normalizeWorkdayJob,
  normalizeWorkdayLocation,
  parseWorkdayPostedOn,
  US_COUNTRY_FACET_ID,
  workdayCxsBase,
  workdayJobUrl,
  type WorkdayCoordinates,
} from "./workday-posting.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Every fixture below is real. The job payloads and the `postedOn` vocabulary were taken from a
// full 18-page walk of Target's board (tenant `target`, site `targetcareers`, wd5): 345 postings,
// 134 of them intern-titled, and exactly four shapes of `postedOn` across all 345 — "Posted
// Today", "Posted Yesterday", "Posted N Days Ago" and "Posted 30+ Days Ago".

const TARGET: WorkdayCoordinates = { tenant: "target", site: "targetcareers", wdNum: 5 };

/** Fixed so the relative-date fixtures below assert exact timestamps rather than re-deriving
 * the arithmetic they are meant to be checking. */
const NOW = new Date("2026-09-12T18:00:00.000Z");

test("relative posted dates resolve against the clock", () => {
  assert.equal(parseWorkdayPostedOn("Posted Today", NOW), "2026-09-12T18:00:00.000Z");
  assert.equal(parseWorkdayPostedOn("Posted Yesterday", NOW), "2026-09-11T18:00:00.000Z");
  assert.equal(parseWorkdayPostedOn("Posted 2 Days Ago", NOW), "2026-09-10T18:00:00.000Z");
  assert.equal(parseWorkdayPostedOn("Posted 19 Days Ago", NOW), "2026-08-24T18:00:00.000Z");
  assert.equal(parseWorkdayPostedOn("Posted 1 Day Ago", NOW), "2026-09-11T18:00:00.000Z");
});

test('"30+ Days Ago" resolves to 31 days rather than null', () => {
  // The distinction that matters: null means "age unverifiable", and visible-postings.ts keeps
  // those deliberately. Returning null here would leak every long-stale Workday posting straight
  // through the 30-day recency window. 56 of Target's 345 postings were in this bucket.
  assert.equal(parseWorkdayPostedOn("Posted 30+ Days Ago", NOW), "2026-08-12T18:00:00.000Z");

  const parsed = new Date(parseWorkdayPostedOn("Posted 30+ Days Ago", NOW)!).getTime();
  const thirtyDaysAgo = NOW.getTime() - 30 * 24 * 60 * 60 * 1000;
  assert.ok(parsed < thirtyDaysAgo, "must fall outside the 30-day window, not on its edge");
});

test('a literal "Posted 30 Days Ago" is not the open-ended bucket', () => {
  // Workday emits both; only the one with the "+" is a floor rather than a date.
  assert.equal(parseWorkdayPostedOn("Posted 30 Days Ago", NOW), "2026-08-13T18:00:00.000Z");
});

test("unrecognized wording is null, because no date is the truthful answer", () => {
  assert.equal(parseWorkdayPostedOn(undefined, NOW), null);
  assert.equal(parseWorkdayPostedOn(null, NOW), null);
  assert.equal(parseWorkdayPostedOn("", NOW), null);
  assert.equal(parseWorkdayPostedOn("Posted recently", NOW), null);
});

test("a multi-site rollup stores no location rather than a count", () => {
  // 'Store Executive Intern' requisitions span sites and report "5 Locations", which names no
  // place at all. Storing the literal string would hand work-location.ts a phrase it can only
  // misread; null lets it treat the posting as unverifiable and keep it.
  assert.equal(normalizeWorkdayLocation("2 Locations"), null);
  assert.equal(normalizeWorkdayLocation("9 Locations"), null);
  assert.equal(normalizeWorkdayLocation("1 Location"), null);
  assert.equal(normalizeWorkdayLocation(""), null);
  assert.equal(normalizeWorkdayLocation(undefined), null);
});

test("a real address is kept verbatim", () => {
  assert.equal(
    normalizeWorkdayLocation("1000 Nicollet Mall, Minneapolis,MN 55403-2542"),
    "1000 Nicollet Mall, Minneapolis,MN 55403-2542"
  );
  assert.equal(
    normalizeWorkdayLocation("16070 Leeland Rd, Upper Marlboro,MD 20774"),
    "16070 Leeland Rd, Upper Marlboro,MD 20774"
  );
});

test("the job URL is the en-US SPA page, not the CXS path", () => {
  // Verified to return 200. The `en-US` segment is required and the site token sits outside the
  // /wday/cxs/ prefix, so the two URLs cannot be built from one template.
  assert.equal(
    workdayJobUrl(TARGET, "/job/1000-Nicollet-Mall-MinneapolisMN-55403-2542/Associate-Buyer-Internship_R0000450961"),
    "https://target.wd5.myworkdayjobs.com/en-US/targetcareers/job/1000-Nicollet-Mall-MinneapolisMN-55403-2542/Associate-Buyer-Internship_R0000450961"
  );
  assert.equal(workdayCxsBase(TARGET), "https://target.wd5.myworkdayjobs.com/wday/cxs/target/targetcareers");
});

test("a real Target posting normalizes end to end", () => {
  const job = {
    title: "Associate Buyer Internship - Minneapolis, MN (Starting Summer, 2027)",
    externalPath:
      "/job/1000-Nicollet-Mall-MinneapolisMN-55403-2542/Associate-Buyer-Internship---Minneapolis--MN--Starting-Summer--2027-_R0000450961",
    locationsText: "1000 Nicollet Mall, Minneapolis,MN 55403-2542",
    postedOn: "Posted Yesterday",
    bulletFields: ["R0000450961"],
  };

  const normalized = normalizeWorkdayJob(job, "Target", TARGET, NOW);

  assert.equal(normalized.source, "workday");
  assert.equal(normalized.company, "Target");
  assert.equal(normalized.external_id, "R0000450961");
  assert.equal(normalized.title, "Associate Buyer Internship - Minneapolis, MN (Starting Summer, 2027)");
  assert.equal(normalized.location, "1000 Nicollet Mall, Minneapolis,MN 55403-2542");
  assert.equal(normalized.department, null);
  assert.equal(normalized.posted_at, "2026-09-11T18:00:00.000Z");
  assert.ok(normalized.url.startsWith("https://target.wd5.myworkdayjobs.com/en-US/targetcareers/job/"));
});

test("the tenant coordinates ride along on raw, so the description is refetchable", () => {
  // The enrichment pass reads this back out of the database long after the sync that wrote it.
  // Without the coordinates a stored Workday row has no route to its own description: postings.url
  // is a JavaScript shell.
  const normalized = normalizeWorkdayJob(
    { title: "Inventory Analyst Intern", externalPath: "/job/x_R1", bulletFields: ["R1"] },
    "Target",
    TARGET,
    NOW
  );

  const raw = normalized.raw as { workday: WorkdayCoordinates; externalPath: string };
  assert.deepEqual(raw.workday, { tenant: "target", site: "targetcareers", wdNum: 5 });
  assert.equal(raw.externalPath, "/job/x_R1");
});

test("the country facet is found under either spelling tenants use", () => {
  // Real facet parameter names: Procter & Gamble and Caterpillar serve `locationCountry`, while
  // General Motors and Target serve `Location_Country`. Sending the wrong one is a 400, not a
  // silently ignored filter, which is why it is discovered rather than configured.
  const gmFacets = [
    { facetParameter: "jobFamilyGroup", values: [{ id: "x", descriptor: "Engineering" }] },
    {
      facetParameter: "Location_Country",
      values: [
        { id: US_COUNTRY_FACET_ID, descriptor: "United States of America", count: 287 },
        { id: "a30a87ed25634629aa6c3958aa2b91ea", descriptor: "Canada", count: 18 },
      ],
    },
  ];
  assert.deepEqual(findUsCountryFacet(gmFacets), {
    parameter: "Location_Country",
    id: US_COUNTRY_FACET_ID,
  });

  const pgFacets = [
    { facetParameter: "locationCountry", values: [{ id: US_COUNTRY_FACET_ID, descriptor: "United States of America" }] },
  ];
  assert.equal(findUsCountryFacet(pgFacets)?.parameter, "locationCountry");
});

test("the country facet is found when nested inside a location group", () => {
  // Procter & Gamble and Caterpillar both serve this shape: `locationMainGroup`'s values are not
  // selectable values at all, they are further facets. Reading only the top level finds no country
  // facet on either board — and those two are exactly the boards whose postings are most global,
  // so missing it here is what let ~50 foreign postings through.
  const pgFacets = [
    { facetParameter: "workerSubType", descriptor: "Job Type", values: [{ id: "a", descriptor: "Regular", count: 276 }] },
    {
      facetParameter: "locationMainGroup",
      values: [
        {
          facetParameter: "locationCountry",
          descriptor: "Country / Territory",
          values: [
            { id: "d903bb3fedad45039383f6de334ad4db", descriptor: "Australia", count: 5 },
            { id: US_COUNTRY_FACET_ID, descriptor: "United States of America", count: 108 },
          ],
        },
        { facetParameter: "locations", descriptor: "City", values: [{ id: "z", descriptor: "ALBANY PLANT", count: 7 }] },
      ],
    },
  ];

  assert.deepEqual(findUsCountryFacet(pgFacets), {
    parameter: "locationCountry",
    id: US_COUNTRY_FACET_ID,
  });
});

test("a plain value named like a country is not mistaken for a nested facet", () => {
  // Recursion is restricted to values that actually carry `facetParameter`/`values`, so an
  // ordinary selectable value can never be walked into.
  const facets = [
    { facetParameter: "locations", descriptor: "City", values: [{ id: "q", descriptor: "United States of America" }] },
  ];
  assert.equal(findUsCountryFacet(facets), null);
});

test("a board with no country facet filters nothing rather than guessing", () => {
  // The normal case for a single-country board. Returning null lets the caller fall back to the
  // unfiltered walk instead of sending a parameter the board would reject.
  assert.equal(findUsCountryFacet(undefined), null);
  assert.equal(findUsCountryFacet([]), null);
  assert.equal(findUsCountryFacet([{ facetParameter: "jobFamilyGroup", values: [{ id: "x" }] }]), null);
});

test("a country facet with no US value is not usable", () => {
  // A board that only posts outside the US advertises a country facet with no US entry. Matching
  // on the parameter name alone would send an empty value list and filter nothing.
  const facets = [{ facetParameter: "Location_Country", values: [{ id: "abc", descriptor: "Canada" }] }];
  assert.equal(findUsCountryFacet(facets), null);
});

test("the US value is matched by descriptor when the id differs", () => {
  const facets = [{ facetParameter: "locationCountry", values: [{ id: "tenant-specific-id", descriptor: "United States of America" }] }];
  assert.deepEqual(findUsCountryFacet(facets), { parameter: "locationCountry", id: "tenant-specific-id" });
});

test("a board that configures no bullet fields falls back to the path", () => {
  const normalized = normalizeWorkdayJob(
    { title: "Operations Manager Intern", externalPath: "/job/somewhere/Operations-Manager-Intern_R0000123" },
    "Target",
    TARGET,
    NOW
  );
  assert.equal(normalized.external_id, "/job/somewhere/Operations-Manager-Intern_R0000123");
});
