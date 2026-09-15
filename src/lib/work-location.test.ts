import { test } from "node:test";
import assert from "node:assert/strict";
import { isNonUsOnlyLocation } from "./work-location.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Unless a comment says otherwise, every fixture below is a real `postings.location` value. The
// multi-site ones are the whole reason this is segment-based: at the time this was written 252
// active postings named a Canadian site and exactly 7 of them also named a US one, so a rule that
// drops on any mention of a foreign country would have taken those 7 workable postings with it.

test("a plain Canadian city drops", () => {
  assert.equal(isNonUsOnlyLocation("Toronto, ON, Canada"), true);
  assert.equal(isNonUsOnlyLocation("Montreal, QC, Canada"), true);
  assert.equal(isNonUsOnlyLocation("Halifax Regional Municipality, NS, Canada"), true);
});

test("a province code alone is enough — some feeds omit the country", () => {
  assert.equal(isNonUsOnlyLocation("Toronto, ON"), true);
});

test("a list of only Canadian sites drops", () => {
  assert.equal(
    isNonUsOnlyLocation("Calgary, AB, Canada, St. John's, NL, Canada, Fort McMurray, AB, Canada"),
    true
  );
  assert.equal(isNonUsOnlyLocation("Toronto, ON, Canada, Remote in Canada"), true);
});

test("a UK posting drops", () => {
  // The gap this closes: these all sat in the feed as apparent opportunities because the rule
  // only knew about Canada. Airbus, Blackstone, Marsh and AstraZeneca all post this way.
  for (const location of [
    "London, UK",
    "Bristol, UK",
    "Filton, Bristol, UK",
    "Portsmouth, UK",
    "Stevenage, UK",
    "Macclesfield, UK",
    "Newcastle upon Tyne, UK",
    "Greater Manchester, UK",
    "Grove, Wantage, UK",
    "London, United Kingdom",
    "London, UK, Bristol, UK, Livingston, UK, Belfast, UK, Stoke-on-Trent, UK, Sheffield, UK, Tottenham, London, UK, Glasgow, UK, Manchester, UK",
  ]) {
    assert.equal(isNonUsOnlyLocation(location), true, location);
  }
});

test("a numbered UK site code counts as a UK marker", () => {
  // "London - UK2" is a real row. `\bUK\b` does not match "UK2" — a word boundary needs a
  // non-word character after the K and a digit is a word character — so the pattern has to allow
  // the digits explicitly.
  assert.equal(isNonUsOnlyLocation("London - UK2"), true);
});

test("the rest of the world drops too", () => {
  for (const location of [
    "Paris, France",
    "Neukirchen-Vluyn, Germany",
    "Cambridge, UK, Berlin, Germany",
    "London, UK, Paris, France, Berlin, Germany, Sant Cugat del Vallès, Barcelona, Spain, Munich, Germany",
    "Seoul, South Korea",
    "Sydney, Australia",
    "Singapore",
    "Bengaluru",
    "Bucharest",
  ]) {
    assert.equal(isNonUsOnlyLocation(location), true, location);
  }
});

test("a foreign posting that also names a US site stays", () => {
  assert.equal(isNonUsOnlyLocation("Toronto, ON, Canada, SF"), false);
  assert.equal(isNonUsOnlyLocation("Toronto, ON, Canada, SF, NYC"), false);
  assert.equal(isNonUsOnlyLocation("Montreal, QC, Canada, Paris, France, NYC"), false);
  assert.equal(isNonUsOnlyLocation("Canada, United Kingdom, United States"), false);
  assert.equal(isNonUsOnlyLocation("Remote in USA, Remote in Canada"), false);
  assert.equal(isNonUsOnlyLocation("London, UK, SF, Remote in USA, Remote in Canada"), false);
  assert.equal(isNonUsOnlyLocation("London, UK, SF, NYC, Munich, Germany"), false);
});

test("only a US site rescues a posting, not another foreign one", () => {
  // Unworkable for the same reason Toronto is, so it drops rather than being treated as "mixed".
  assert.equal(isNonUsOnlyLocation("Toronto, ON, Canada, London, UK"), true);
});

test("a bare Canadian city with no country marker still drops", () => {
  // Stripe posts exactly this, and it was the one row the province-code/country rules missed.
  assert.equal(isNonUsOnlyLocation("Toronto"), true);
  assert.equal(isNonUsOnlyLocation("Montreal"), true);
});

test("a bare city shared with a US one is left alone without a country marker", () => {
  // All real values in the feed. London, Dublin and Cambridge name US places too — Dublin and
  // London are both Columbus, Ohio suburbs — so a bare one is not enough to drop a posting.
  assert.equal(isNonUsOnlyLocation("London"), false);
  assert.equal(isNonUsOnlyLocation("Dublin"), false);
  assert.equal(isNonUsOnlyLocation("Waterloo, IA"), false);
  assert.equal(
    isNonUsOnlyLocation("Washington, DC, Newark, DE, Hamilton, NJ, Baltimore, MD"),
    false
  );
  // ...but the same city drops once the posting says where it is.
  assert.equal(isNonUsOnlyLocation("London, ON, Canada"), true);
  assert.equal(isNonUsOnlyLocation("London, UK"), true);
  assert.equal(isNonUsOnlyLocation("Waterloo, ON, Canada"), true);
});

test("a US town that shares a country's name is rescued by its state", () => {
  // Constructed, not feed rows: these are the collisions the country-name list would otherwise
  // create, and they document why the US-signal rescue is what makes that list safe to keep broad.
  for (const location of [
    "Mexico, MO",
    "Peru, IN",
    "Malta, NY",
    "Wales, WI",
    "Panama City, FL",
    "China Grove, NC",
    "Lebanon, Indiana",
  ]) {
    assert.equal(isNonUsOnlyLocation(location), false, location);
  }
});

test("US territories are US soil and stay", () => {
  // Constructed. A candidate authorized to work in the US can work in Puerto Rico, so it is
  // deliberately absent from the country list.
  assert.equal(isNonUsOnlyLocation("San Juan, Puerto Rico"), false);
});

test("US locations are untouched, including bare metro shorthands", () => {
  for (const location of ["NYC", "SF", "South SF", "Washington, D.C.", "Minnesota", "Austin, TX"]) {
    assert.equal(isNonUsOnlyLocation(location), false, location);
  }
});

test("Korea and Panama drop — both real gaps the Workday boards exposed", () => {
  // Real `postings.location` values from General Motors and Procter & Gamble. "South Korea" and
  // "North Korea" were on the country list; the spelling these boards actually use was not.
  assert.equal(isNonUsOnlyLocation("Incheon, Korea, Republic of"), true);
  assert.equal(isNonUsOnlyLocation("Seoul, South Korea"), true);
  assert.equal(isNonUsOnlyLocation("PANAMA BUSINESS CENTER"), true);
});

test("Panama City, FL survives, because a US signal rescues the posting", () => {
  // Why adding a country name that a US place also carries is safe here, and the same reasoning
  // that already lets "Mexico" sit on the list alongside Mexico, MO.
  assert.equal(isNonUsOnlyLocation("Panama City, FL"), false);
  assert.equal(isNonUsOnlyLocation("Panama City, Florida"), false);
});

test("a missing location is never treated as disqualifying", () => {
  assert.equal(isNonUsOnlyLocation(null), false);
  assert.equal(isNonUsOnlyLocation(undefined), false);
  assert.equal(isNonUsOnlyLocation(""), false);
  assert.equal(isNonUsOnlyLocation("Remote"), false);
});

// --- ISO alpha-3 country prefixes -------------------------------------------------------------
//
// Every string below is a real `postings.location` from a Workday board added when ingestion was
// widened for the non-software fields. These boards advertise no country facet, so the adapter
// cannot narrow them at fetch time and this rule is the only thing between them and the feed.
// Between them they put 226 foreign postings in front of a candidate who cannot work there.

test("an ISO alpha-3 country prefix on a site code names a foreign country", () => {
  for (const location of [
    "IRL - Carlow - Carlow",
    "IRL - Dublin - Swords (Biotech)",
    "IDN - Jakarta - Jakarta (Menara Astra)",
    "NLD - North Brabant - Boxmeer",
    "HKG - Hong Kong Island - Hong Kong (Lee Garden Two)",
    "SGP - Singapore - Singapore (50 Tuas West Dr)",
    "MYS - Johor - Johor Bharu",
    "CHL - Region Metropolitana de Santiago - Santiago",
    "COL - Cundinamarca - Bogota",
    "PER - Lima - Lima",
    "POL - Malopolskie - Kraków",
    "PAN - Panamá - Panama City (MMG Tower)",
  ]) {
    assert.equal(isNonUsOnlyLocation(location), true, location);
  }
});

test("the glued site-code form carries the country too", () => {
  // GE Healthcare numbers its sites: three letters and digits for a country, two letters and
  // digits for a US state. The US rows must survive the same rule that drops the foreign ones.
  for (const location of [
    "COL01-01-Bogota-Av Cra. 72 No 80-94",
    "FIN03-01-Helsinki-Kuortaneenkatu 2",
    "HUN02-01-Budapest-Vaci Greens C",
    "RUS06-01-Moscow-Naberezhnaya Tower",
    "IND19-01-Bengaluru-EPIP 122 (Phase II)",
  ]) {
    assert.equal(isNonUsOnlyLocation(location), true, location);
  }
  assert.equal(isNonUsOnlyLocation("IL03-01-Chicago-500 W Monroe St"), false);
});

test("USA in the same slot is a US signal, not a country code", () => {
  for (const location of ["USA - NJ - Camden", "USA-NJ-Morristown", "USA - Remote", "USA - PA - Hanover"]) {
    assert.equal(isNonUsOnlyLocation(location), false, location);
  }
});

test("a company's own three-letter site code is not read as a country", () => {
  // The only non-country prefixes in the whole corpus, and every one of them is a US location.
  assert.equal(isNonUsOnlyLocation("NCD-0375 Brooklyn Park"), false);
  assert.equal(isNonUsOnlyLocation("MTI - WASHINGTON  DC - 25 Mass - Office"), false);
  assert.equal(isNonUsOnlyLocation("NJM - Trenton"), false);
});

test("a US site anywhere in the string still rescues a foreign-prefixed one", () => {
  assert.equal(isNonUsOnlyLocation("IRL - Dublin - Swords, USA - NJ - Rahway"), false);
  assert.equal(isNonUsOnlyLocation("MYS - Johor - Johor Bharu, Saint Paul, MN"), false);
});

test("the prefix rule needs a separator, so it cannot eat an ordinary city name", () => {
  // "Indianapolis" and "Panama City" begin with country codes and must not be touched.
  assert.equal(isNonUsOnlyLocation("Indianapolis"), false);
  assert.equal(isNonUsOnlyLocation("Panama City, FL"), false);
  assert.equal(isNonUsOnlyLocation("Perry, GA"), false);
  assert.equal(isNonUsOnlyLocation("Finley, ND"), false);
});

test("Workday's Canadian site codes are Canada, and CA on its own is still California", () => {
  // Real `postings.location` values from RTX, whose 41 active Quebec postings reached the business
  // feed before this rule existed. These are tilde-separated, so the whole address arrives as one
  // segment and no bare "QC" is ever seen.
  assert.equal(
    isNonUsOnlyLocation("CA-QC-LONGUEUIL-J01 ~ 1000 Blvd Marie-Victorin ~ J01 BLDG"),
    true
  );
  assert.equal(isNonUsOnlyLocation("CA-QC-MIRABEL-M01 ~ 11155 Julien-Audette ~ M01 BLDG"), true);
  assert.equal(isNonUsOnlyLocation("CA-ON-TORONTO-T01 ~ 100 King St"), true);

  // The collision this rule has to survive: `CA` means California everywhere else. A province code
  // in the second slot is the whole difference.
  assert.equal(isNonUsOnlyLocation("San Jose, CA"), false);
  assert.equal(isNonUsOnlyLocation("CA"), false);
  assert.equal(isNonUsOnlyLocation("CA03-01-San Francisco-500 Market St"), false);
  // "CA-" followed by something that is not a province is not evidence of Canada either.
  assert.equal(isNonUsOnlyLocation("CA-SAN DIEGO-Building 4"), false);

  // The asymmetry still holds: a US seat in the same string rescues it.
  assert.equal(
    isNonUsOnlyLocation("CA-QC-LONGUEUIL-J01 ~ 1000 Blvd Marie-Victorin, Tucson, AZ"),
    false
  );
});
