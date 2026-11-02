/** Shared date/time formatting. Pure — no `server-only` / `"use client"`, so both the RSC and
 * client trees import the same copy. (Previously duplicated across page.tsx,
 * applications/page.tsx, detected-applications.tsx and last-synced.tsx.) */

const ABSOLUTE_FALLBACK_MS = 14 * 24 * 60 * 60 * 1000; // past ~2 weeks, show the date instead

/** "Aug 28, 2026". `null`/unparseable → "—". */
export function formatDate(value: string | null): string {
  if (!value) return "—";
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "just now" / "5m ago" / "3h ago" / "2d ago", then falls back to an absolute date once the
 * value is more than ~2 weeks old (relative distances stop being useful past that). `null` →
 * "never"; unparseable → "—". */
export function formatRelativeTime(value: string | null): string {
  if (!value) return "never";
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "—";

  const diffMs = Date.now() - then;
  if (diffMs >= ABSOLUTE_FALLBACK_MS) return formatDate(value);

  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

const PAY_NUMBER = String.raw`\$?\s*([\d,]+(?:\.\d+)?)(k?)`;
const PAY_RANGE = new RegExp(
  String.raw`^${PAY_NUMBER}\s*(/hr|/yr)?\s*[-–—]\s*${PAY_NUMBER}\s*(/hr|/yr)?(.*)$`,
  "i"
);

function trimCents(amount: string): string {
  return amount.replace(/\.00$/, "");
}

/** Pay text as boards write it, tidied at display time: "$45- $45" → "$45", "$22 - $33 USD" →
 * "$22–33", "$23.00/hour" → "$23/hr".
 *
 * Deliberately a display-time pass rather than a change to `pay.ts`: enriched rows are never
 * revisited (AGENTS.md invariant 1), so fixing extraction would leave every stored row as it is.
 * Conservative — anything it doesn't recognise comes back only lightly normalised. */
export function formatPayDisplay(text: string | null | undefined): string | null {
  if (!text) return null;
  let s = text
    .replace(/\s*\bUSD\b/gi, "")
    .replace(/\s*(?:\/|per)\s*(?:hour|hr|h)\b/gi, "/hr")
    .replace(/\s*(?:\/|per)\s*(?:year|yr|annum)\b/gi, "/yr")
    .replace(/\s+/g, " ")
    .trim();

  const m = s.match(PAY_RANGE);
  if (m) {
    const [, a, ak, au, b, bk, bu, rest] = m;
    const low = trimCents(a) + ak;
    const high = trimCents(b) + bk;
    const unit = au || bu || "";
    const body = low === high ? `$${low}` : `$${low}–${high}`;
    return `${body}${unit}${rest}`.trim();
  }
  s = s.replace(/\$([\d,]+)\.00\b/g, "$$$1");
  return s;
}

/** A sync inside this window is on schedule. The job runs every four hours, so five allows one
 * run's worth of slack before the header pill turns from "moving" to "owed". */
export const SYNC_ON_SCHEDULE_MS = 5 * 60 * 60 * 1000;

/** Whether the last sync is recent enough to call on schedule. Never synced, unparseable or
 * older than the window is late. Takes the clock as an argument so a caller can keep it out of
 * render, and so it can be tested. */
export function isSyncOnSchedule(lastSyncedAt: string | null, nowMs: number): boolean {
  if (!lastSyncedAt) return false;
  const then = new Date(lastSyncedAt).getTime();
  if (Number.isNaN(then)) return false;
  return nowMs - then <= SYNC_ON_SCHEDULE_MS;
}
