import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCompanyPostedAt } from "./posted-date.ts";

// Fixtures are trimmed from real `description_text` values: the three shapes `datePosted` takes
// across the boards the GitHub feeds link to.

const NOW = new Date("2026-11-03T20:00:00Z");

test("Workday's spaced JSON-LD with a bare date", () => {
  assert.equal(
    extractCompanyPostedAt(
      '"value" : "JR103639" }, "datePosted" : "2026-09-14", "validThrough" : "2026-11-13", "',
      NOW
    ),
    "2026-09-14T00:00:00.000Z"
  );
});

test("compact JSON-LD with a space-separated time", () => {
  assert.equal(
    extractCompanyPostedAt('"sameAs":"1894652"},"datePosted":"2026-10-29 00:00:00","validThrough":"2031-10-29"', NOW),
    "2026-10-29T00:00:00.000Z"
  );
});

test("an ISO time with no zone keeps only the date", () => {
  assert.equal(
    extractCompanyPostedAt('{"@context": "http://schema.org", "@type": "JobPosting", "datePosted": "2026-09-11T18:38:27"', NOW),
    "2026-09-11T00:00:00.000Z"
  );
});

test("no structured data means no company date", () => {
  assert.equal(extractCompanyPostedAt("We are hiring a Software Engineer Intern posted last week.", NOW), null);
  assert.equal(extractCompanyPostedAt(null, NOW), null);
});

test("a future date is ignored rather than trusted", () => {
  assert.equal(extractCompanyPostedAt('"datePosted" : "2026-12-25"', NOW), null);
});

test("today's date is accepted even from a page a few hours ahead", () => {
  assert.equal(extractCompanyPostedAt('"datePosted" : "2026-11-04"', NOW), "2026-11-04T00:00:00.000Z");
});

test("an impossible calendar date is ignored", () => {
  assert.equal(extractCompanyPostedAt('"datePosted" : "2026-02-31"', NOW), null);
});
