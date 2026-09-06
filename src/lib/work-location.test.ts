import { test } from "node:test";
import assert from "node:assert/strict";
import { isCanadaOnlyLocation } from "./work-location.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Every fixture below is a real `postings.location` value. The multi-site ones are the whole
// reason this is segment-based: at the time this was written 252 active postings named a Canadian
// site and exactly 7 of them also named a US one, so a rule that drops on any mention of Canada
// would have taken those 7 workable postings with it.

test("a plain Canadian city drops", () => {
  assert.equal(isCanadaOnlyLocation("Toronto, ON, Canada"), true);
  assert.equal(isCanadaOnlyLocation("Montreal, QC, Canada"), true);
  assert.equal(isCanadaOnlyLocation("Halifax Regional Municipality, NS, Canada"), true);
});

test("a province code alone is enough — some feeds omit the country", () => {
  assert.equal(isCanadaOnlyLocation("Toronto, ON"), true);
});

test("a list of only Canadian sites drops", () => {
  assert.equal(
    isCanadaOnlyLocation("Calgary, AB, Canada, St. John's, NL, Canada, Fort McMurray, AB, Canada"),
    true
  );
  assert.equal(isCanadaOnlyLocation("Toronto, ON, Canada, Remote in Canada"), true);
});

test("a Canadian posting that also names a US site stays", () => {
  assert.equal(isCanadaOnlyLocation("Toronto, ON, Canada, SF"), false);
  assert.equal(isCanadaOnlyLocation("Toronto, ON, Canada, SF, NYC"), false);
  assert.equal(isCanadaOnlyLocation("Montreal, QC, Canada, Paris, France, NYC"), false);
  assert.equal(isCanadaOnlyLocation("Canada, United Kingdom, United States"), false);
  assert.equal(isCanadaOnlyLocation("Remote in USA, Remote in Canada"), false);
  assert.equal(isCanadaOnlyLocation("London, UK, SF, Remote in USA, Remote in Canada"), false);
});

test("only a US site rescues a Canadian posting, not any foreign one", () => {
  // Unworkable for the same reason Toronto is, so it drops rather than being treated as "mixed".
  assert.equal(isCanadaOnlyLocation("Toronto, ON, Canada, London, UK"), true);
});

test("a hyphenated UK town is not read as the province code ON", () => {
  // The bug this guards: a word-boundary regex for /\bON\b/ matches inside "Stoke-on-Trent" and
  // sends an entirely British posting to the Canadian branch.
  assert.equal(
    isCanadaOnlyLocation(
      "London, UK, Bristol, UK, Livingston, UK, Belfast, UK, Stoke-on-Trent, UK, Sheffield, UK"
    ),
    false
  );
});

test("a bare Canadian city with no country marker still drops", () => {
  // Stripe posts exactly this, and it was the one row the province-code/country rules missed.
  assert.equal(isCanadaOnlyLocation("Toronto"), true);
  assert.equal(isCanadaOnlyLocation("Montreal"), true);
});

test("a bare city shared with a US one is left alone without a country marker", () => {
  // All real values in the feed, and all of them non-Canadian.
  assert.equal(isCanadaOnlyLocation("London, UK"), false);
  assert.equal(isCanadaOnlyLocation("London"), false);
  assert.equal(isCanadaOnlyLocation("Waterloo, IA"), false);
  assert.equal(
    isCanadaOnlyLocation("Washington, DC, Newark, DE, Hamilton, NJ, Baltimore, MD"),
    false
  );
  // ...but the same city drops once the posting says where it is.
  assert.equal(isCanadaOnlyLocation("London, ON, Canada"), true);
  assert.equal(isCanadaOnlyLocation("Waterloo, ON, Canada"), true);
});

test("US locations are untouched, including bare metro shorthands", () => {
  for (const location of ["NYC", "SF", "South SF", "Washington, D.C.", "Minnesota", "Austin, TX"]) {
    assert.equal(isCanadaOnlyLocation(location), false, location);
  }
});

test("a missing location is never treated as disqualifying", () => {
  assert.equal(isCanadaOnlyLocation(null), false);
  assert.equal(isCanadaOnlyLocation(undefined), false);
  assert.equal(isCanadaOnlyLocation(""), false);
  assert.equal(isCanadaOnlyLocation("Remote"), false);
});
