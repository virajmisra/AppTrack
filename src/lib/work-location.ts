/** Location strings arrive as a comma-joined list of every site a posting covers — Greenhouse and
 * Lever both do this ("Toronto, ON, Canada, SF"), and the segments are a mix of cities, region
 * codes and countries with no fixed order or arity. So everything here works segment by segment
 * rather than by matching substrings against the whole string: "Stoke-on-Trent, UK" contains the
 * letters of the province code ON, and a naive word-boundary regex reads that whole UK posting as
 * Canadian. */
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

/** Country markers for everywhere else the candidate can't work. Matched with word boundaries
 * inside a segment rather than by segment equality, because feeds write "Remote - India" and
 * "Sant Cugat del Vallès, Barcelona, Spain" alike.
 *
 * Country *codes* are deliberately absent apart from the UK: almost every two-letter code collides
 * with a US state (IN India/Indiana, DE Germany/Delaware, CA Canada/California, PA Panama/
 * Pennsylvania), and a collision here silently deletes a whole state's postings. Names that a US
 * place also carries are left out for the same reason — Georgia is a US state, and Lebanon,
 * Jordan, Berlin and Vienna all name US towns. The few countries that do share a name with a small
 * US town (Mexico, MO) are safe because a US signal in the same string rescues the posting. */
const FOREIGN_COUNTRY_NAMES = [
  "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland", "ireland",
  "germany", "france", "spain", "portugal", "italy", "netherlands", "belgium", "luxembourg",
  "switzerland", "austria", "sweden", "norway", "denmark", "finland", "iceland", "poland",
  "czechia", "czech republic", "slovakia", "slovenia", "croatia", "serbia", "romania", "bulgaria",
  "hungary", "greece", "ukraine", "lithuania", "latvia", "estonia", "malta", "cyprus",
  // "korea" bare rather than "south korea"/"north korea": General Motors writes "Incheon, Korea,
  // Republic of", which neither of those matched. No US place carries the name, and the broader
  // pattern still matches both of the older spellings.
  "india", "china", "japan", "korea", "taiwan", "hong kong", "singapore",
  "malaysia", "thailand", "vietnam", "philippines", "indonesia", "pakistan", "bangladesh",
  "sri lanka", "nepal", "australia", "new zealand", "israel", "turkey", "united arab emirates",
  "saudi arabia", "qatar", "kuwait", "bahrain", "oman", "egypt", "morocco", "tunisia", "kenya",
  "nigeria", "ghana", "south africa", "ethiopia", "mexico", "brazil", "argentina", "chile",
  "colombia", "peru", "uruguay", "paraguay", "bolivia", "ecuador", "venezuela", "costa rica",
  // Panama is safe for the same reason Mexico is: Panama City, FL carries a US signal in the same
  // string, and the rule is asymmetric — a US signal anywhere rescues the posting.
  "guatemala", "honduras", "nicaragua", "el salvador", "dominican republic", "panama",
  // Puerto Rico, Guam and the other US territories are deliberately absent: they are US soil and
  // a candidate authorized to work in the US can work there.
];

const FOREIGN_COUNTRY_PATTERN = new RegExp(`\\b(${FOREIGN_COUNTRY_NAMES.join("|")})\\b`, "i");

/** "UK" plus the site-code form these feeds use for a numbered office ("London - UK2"). The digits
 * have to be part of the pattern because `\bUK\b` does not match "UK2" — a word boundary needs a
 * non-word character after the K, and a digit is a word character. Anchoring on `UK` immediately
 * followed by digits or nothing keeps "Ukraine" and "Waukesha" out of it. */
const UK_MARKER_PATTERN = /\buk\d*\b/i;

/** Non-Canadian foreign cities distinctive enough to decide a country by themselves, for feed rows
 * that give a bare city ("Bengaluru", "Bucharest"). Held to the same bar as CANADIAN_CITIES: a name
 * is only here if no US city shares it, which is why nearly every European city is missing.
 * Berlin (NH), Vienna (VA), Madrid (IA), Warsaw (IN), Amsterdam (NY), Manchester (NH),
 * Birmingham (AL), Cambridge (MA), Bristol (CT), Glasgow (KY), Belfast (ME), Dublin (OH — a
 * Columbus suburb) and London (OH) all name real US places, so they still need a country marker.
 * In practice every UK posting in the feed carries one. */
const FOREIGN_CITIES = new Set([
  "bengaluru", "bangalore", "hyderabad", "gurugram", "gurgaon", "noida", "mumbai", "chennai",
  "kolkata", "pune", "ahmedabad", "bucharest", "istanbul", "tel aviv", "seoul", "tokyo", "osaka",
  "kyoto", "shanghai", "beijing", "shenzhen", "guangzhou", "taipei", "singapore", "kuala lumpur",
  "bangkok", "jakarta", "manila", "ho chi minh city", "hanoi", "sydney", "melbourne", "brisbane",
  "canberra", "auckland", "johannesburg", "cape town", "nairobi", "lagos", "são paulo",
  "sao paulo", "rio de janeiro", "buenos aires", "montevideo", "guadalajara", "monterrey",
  "mexico city", "copenhagen", "reykjavik", "helsinki", "budapest", "krakow", "kraków", "wrocław",
  "wroclaw", "gdansk", "gdańsk", "zurich", "zürich", "geneve", "genève", "munich", "münchen",
  "frankfurt", "hamburg", "düsseldorf", "dusseldorf", "stuttgart", "eindhoven", "rotterdam",
  "antwerp", "gothenburg", "trondheim", "tallinn", "vilnius", "riga", "sofia", "belgrade",
  "zagreb", "ljubljana", "bratislava", "thessaloniki", "porto", "seville", "sevilla", "valencia",
  "barcelona", "toulouse", "marseille", "lyon", "nantes", "bordeaux", "milan", "milano", "torino",
  "bologna", "napoli", "dubai", "abu dhabi", "doha", "riyadh", "jeddah", "cairo", "casablanca",
  "accra", "addis ababa",
  // Added when ingestion widened past software: these are the bare city names the Workday boards
  // of Barclays, Philips, GE Aerospace and GE Vernova actually write, none of which carries a
  // country marker. Each one clears the same bar as the rest of this list — no US city shares the
  // name. The ambiguous ones those same boards produce are still deliberately absent and still
  // need a country marker: Amsterdam (NY), Madrid (IA), Berlin (NH), Genoa (IL and NV),
  // Manchester (NH), Birmingham (AL), Northampton (MA), Stockholm (WI), Geneva (NY and IL),
  // Baden (PA), Glasgow (KY), Paris (TX and KY) and Dublin (OH) all name real US places.
  "canary wharf", "knutsford", "suresnes", "lodz", "łódź", "warszawa", "drachten", "batam island",
  "varginha", "barueri", "suzhou", "queretaro", "querétaro", "subang", "brindisi", "carrara",
  "pomigliano d'arco", "huixquilucan de degollado", "monaco",
]);

/** ISO 3166-1 alpha-3 country codes, matched only as a **prefix on a site-code segment**.
 *
 * Workday tenants that advertise no country facet write their locations this way, and
 * `splitSegments` does not break on " - ", so the country never becomes a segment of its own and
 * nothing else in this file ever sees it: Merck's "IRL - Carlow - Carlow", Ecolab's
 * "MYS - Johor - Johor Bharu", GE Healthcare's "HUN02-01-Budapest-Vaci Greens C". Five such boards
 * put 226 foreign postings into the feed.
 *
 * Three-letter codes are safe here in a way the two-letter codes above are not, for two reasons.
 * They are matched only at the head of a segment and only when a separator follows, and the real
 * corpus carries exactly three non-country prefixes in that position — Target's
 * "NCD-0375 Brooklyn Park", Micron's "MTI - WASHINGTON  DC" and NJM's "NJM - Trenton" — none of
 * which is an ISO code. The list is still held to this file's usual bar: it covers the countries
 * these boards actually post from rather than all 249 codes, and `PHL` is deliberately absent
 * because it is both the Philippines and Philadelphia's airport code, with Philadelphia much the
 * likelier to appear. `USA` is absent because it is the US signal, not a foreign one, and the US
 * territories are absent because they are US soil. */
const FOREIGN_COUNTRY_CODES = new Set([
  // Observed in the corpus.
  "IRL", "SGP", "CHL", "MYS", "HUN", "COL", "RUS", "POL", "PER", "FIN", "IND", "IDN", "NLD",
  "PAN", "HKG", "UAE",
  // The rest of the countries the same boards post from. Each one is the alpha-3 of a country
  // already named in FOREIGN_COUNTRY_NAMES above.
  "GBR", "DEU", "FRA", "ESP", "ITA", "BEL", "LUX", "CHE", "AUT", "SWE", "NOR", "DNK", "ISL",
  "CZE", "SVK", "SVN", "HRV", "SRB", "ROU", "BGR", "GRC", "UKR", "LTU", "LVA", "EST", "MLT",
  "PRT", "TUR", "ISR", "ARE", "SAU", "QAT", "KWT", "BHR", "OMN", "EGY", "MAR", "TUN", "KEN",
  "NGA", "GHA", "ZAF", "ETH", "CHN", "JPN", "KOR", "TWN", "THA", "VNM", "PAK", "BGD", "LKA",
  "NPL", "AUS", "NZL", "BRA", "ARG", "URY", "PRY", "BOL", "ECU", "VEN", "CRI", "GTM", "HND",
  "NIC", "SLV", "DOM", "MEX", "CAN",
]);

/** `^ABC` followed by a separator or a digit: "IRL - Carlow" and "HUN02-01-Budapest" both, but not
 * GE Healthcare's US rows, whose same slot holds a two-letter state ("IL03-01-Chicago-500 W Monroe
 * St") and so never matches three letters. */
const COUNTRY_CODE_PREFIX_PATTERN = /^([a-z]{3})(?=\s*[-\u2013\u2014]|\d)/i;

function hasForeignCountryCodePrefix(segment: string): boolean {
  const match = COUNTRY_CODE_PREFIX_PATTERN.exec(segment);
  return match !== null && FOREIGN_COUNTRY_CODES.has(match[1].toUpperCase());
}

/** Workday's Canadian site codes: `CA-<province>-<site>`, as in
 * "CA-QC-LONGUEUIL-J01 ~ 1000 Blvd Marie-Victorin ~ J01 BLDG".
 *
 * This is the one place `CA` is allowed to mean Canada rather than California, and the province
 * code immediately after it is what makes that safe. A bare "CA" segment is still California, and
 * so is the two-letter-plus-digits form GE Healthcare uses ("CA03-01-…"), because neither has a
 * province code in the second slot.
 *
 * It has to be its own rule because these strings are tilde-separated, not comma-separated, so
 * `splitSegments` leaves the whole address as a single segment and none of the checks below ever
 * see a bare "QC". 41 active RTX postings in Longueuil and Mirabel reached the feed this way —
 * RTX advertises no country facet, so `workday.ts` cannot narrow it at ingestion either and the
 * display rule is the only gate. Found by auditing what the business feed actually contained.
 *
 * The province list is reused rather than repeated, so adding a province cannot fix one check and
 * miss the other. */
const CANADIAN_SITE_CODE_PATTERN = /^ca-([a-z]{2})\b/i;

function hasCanadianSiteCode(segment: string): boolean {
  const match = CANADIAN_SITE_CODE_PATTERN.exec(segment);
  return match !== null && CANADIAN_PROVINCE_CODES.has(match[1].toUpperCase());
}

function isCanadianSegment(segment: string): boolean {
  if (CANADIAN_PROVINCE_CODES.has(segment.toUpperCase())) return true;
  if (CANADIAN_CITIES.has(segment.toLowerCase())) return true;
  if (hasCanadianSiteCode(segment)) return true;
  return /\bcanada\b/i.test(segment);
}

function isForeignSegment(segment: string): boolean {
  if (isCanadianSegment(segment)) return true;
  if (FOREIGN_CITIES.has(segment.toLowerCase())) return true;
  if (UK_MARKER_PATTERN.test(segment)) return true;
  if (hasForeignCountryCodePrefix(segment)) return true;
  return FOREIGN_COUNTRY_PATTERN.test(segment);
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

/** True when a posting names a site outside the United States and no site inside it, which is the
 * case the candidate cannot work: they hold US work authorization only.
 *
 * Deliberately asymmetric. A foreign signal is enough to flag a posting, but only a *US* signal
 * rescues it — a posting listing Toronto and London is still unworkable, so it drops the same way
 * a Toronto-only posting does. A posting listing London and SF stays, because there is a seat the
 * candidate can take. That asymmetry is also the safety net under the country list above: a name a
 * small US town happens to share costs nothing, because the state that town sits in rescues it.
 *
 * A posting with no location at all returns false and stays visible. That mirrors the eligibility
 * gate's rule that unverifiable is never treated as disqualified — a missing location is far more
 * often a thin feed entry than a hidden foreign office. */
export function isNonUsOnlyLocation(location: string | null | undefined): boolean {
  if (!location) return false;

  const segments = splitSegments(location);
  if (!segments.some(isForeignSegment)) return false;
  return !segments.some(isUnitedStatesSegment);
}
