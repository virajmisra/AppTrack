/** The reconcile watermark is a bookmark into a mailbox, so it may only ever move forward.
 *
 * A run that posts older mail — a catch-up pass over status updates the confirmation-subject
 * query never matched, say — used to overwrite the stored bookmark with that batch's newest
 * date, walking it backwards by days. Re-runs are idempotent, so nothing was lost, but the next
 * run then re-scanned a window it had already covered.
 *
 * Kept free of `server-only` so `node --test` can reach it. */
export function laterTimestamp(stored: string | null, candidate: string): string {
  if (!stored) return candidate;
  const storedMs = Date.parse(stored);
  const candidateMs = Date.parse(candidate);
  // An unparseable value is never allowed to displace a readable one.
  if (Number.isNaN(candidateMs)) return stored;
  if (Number.isNaN(storedMs)) return candidate;
  return candidateMs > storedMs ? candidate : stored;
}
