/** Which part of an application's `notes` a person actually wrote.
 *
 * Most rows carry provenance boilerplate in `notes` ("Auto-detected from a confirmation email
 * (…)", "Imported from Gmail", "Reconciled from Gmail confirmation (…); was missing from
 * tracker."). Shown as a column, ~90% of the cells repeated that string and pushed the table past
 * the page width. Provenance already has its own column (`source`), so the table shows only the
 * human remainder — e.g. "Product track, not SWE" from "Imported from Gmail — Product track, not
 * SWE" — and nothing when there isn't one.
 *
 * Pure and free of `server-only`, so `node --test` can reach it. */
const BOILERPLATE_PREFIXES = [
  /^auto-detected from a confirmation email\b/i,
  /^imported from gmail\b/i,
  /^reconciled from gmail confirmation\b/i,
];

export function humanNote(notes: string | null | undefined): string | null {
  const text = notes?.trim();
  if (!text) return null;
  if (!BOILERPLATE_PREFIXES.some((re) => re.test(text))) return text;
  // Boilerplate may still carry a hand-written tail after an em dash.
  const dash = text.indexOf(" — ");
  if (dash === -1) return null;
  const tail = text.slice(dash + 3).trim();
  return tail.length > 0 ? tail : null;
}
