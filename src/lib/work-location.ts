/** Location strings arrive as a comma-joined list of every site a posting covers — Greenhouse and
 * Lever both do this ("Toronto, ON, Canada, SF, NYC"), and the segments are a mix of cities,
 * region codes and countries with no fixed order or arity. So everything here works segment by
 * segment rather than by matching substrings against the whole string: "Stoke-on-Trent, UK"
 * contains the letters of the province code ON, and a naive word-boundary regex reads that whole
 * UK posting as Canadian. */
function splitSegments(location: string): string[] {
  return location
    .split(/[,;/]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

const CANADIAN_PROVINCE_CODES = new Set([
  "ON", "QC", "BC", "AB", "MB", "SK", "NS", "NB", "NL", "PE", "YT", "NT", "NU",
]);

/** No overlap with the province codes above, which is what lets a bare two-letter segment decide
 * a country on its own. */
const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS",
  "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY",
  "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV",
  "WI", "WY", "DC",
]);

/** Metro shorthands these feeds use in place of a city/state pair. Without them "Toronto, ON,
 * Canada, SF" reads as Canada-only and a posting with a real San Francisco seat disappears. */
const US_METRO_SHORTHANDS = ["nyc", "sf", "south sf", "bay area", "dc"];

const US_STATE_NAMES = [
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware",
  "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky",
  "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota", "mississippi",
  "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico",
  "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania",
  "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont",
  "virginia", "washington", "west virginia", "wisconsin", "wyoming",
];

/** Cities that identify Canada on their own, for feeds that give a bare city and nothing else
 * (Stripe posts "Toronto", full stop). Deliberately short and deliberately conservative: a name is
 * only on this list if no US city of any size shares it. The ambiguous ones are left off on
 * purpose and still need a "Canada" or a province code to count — London (Ontario / UK), Vancouver
 * (BC / Washington), Waterloo (Ontario / Iowa), Hamilton (Ontario / New Jersey), Windsor, Kingston,
 * Victoria, Richmond, Cambridge and Surrey all name real places on both sides of the border, and
 * dropping a Waterloo, IA posting is a worse failure than keeping a Toronto one. */
const CANADIAN_CITIES = new Set([
  "toronto", "montreal", "montréal", "ottawa", "calgary", "edmonton", "winnipeg", "mississauga",
  "brampton", "markham", "oakville", "burnaby", "saskatoon", "regina", "gatineau", "sherbrooke",
  "longueuil", "oshawa", "vaughan", "brossard", "mirabel", "etobicoke", "halifax", "kitchener",
  "quebec city", "québec city", "richmond hill", "st. john's", "fort mcmurray",
]);

function isCanadianSegment(segment: string): boolean {
  if (CANADIAN_PROVINCE_CODES.has(segment.toUpperCase())) return true;
  if (CANADIAN_CITIES.has(segment.toLowerCase())) return true;
  return /\bcanada\b/i.test(segment);
}

function isUnitedStatesSegment(segment: string): boolean {
  const upper = segment.toUpperCase();
  if (US_STATE_CODES.has(upper)) return true;

  const lower = segment.toLowerCase();
  if (/\bunited states\b|\bu\.?s\.?a\b|\bu\.s\.\B/i.test(segment)) return true;
  if (US_METRO_SHORTHANDS.includes(lower)) return true;
  // "Washington, D.C." survives the split as a bare "D.C." segment.
  if (lower === "d.c." || lower === "d.c") return true;
  return US_STATE_NAMES.some((state) => lower === state || lower.endsWith(` ${state}`));
}

/** True when a posting names a Canadian site and no United States one, which is the case the
 * candidate cannot work: they hold US work authorization only.
 *
 * Deliberately asymmetric. A Canadian signal is enough to flag a posting, but only a *US* signal
 * rescues it — a posting listing Toronto and London is still unworkable, so it drops the same way
 * a Toronto-only posting does. A posting listing Toronto and SF stays, because there is a seat the
 * candidate can take.
 *
 * A posting with no location at all returns false and stays visible. That mirrors the eligibility
 * gate's rule that unverifiable is never treated as disqualified — a missing location is far more
 * often a thin feed entry than a hidden Canadian office. */
export function isCanadaOnlyLocation(location: string | null | undefined): boolean {
  if (!location) return false;

  const segments = splitSegments(location);
  if (!segments.some(isCanadianSegment)) return false;
  return !segments.some(isUnitedStatesSegment);
}
