import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildTopPickIndex, type TopPickIndex, type TopPicksFile } from "./top-picks";

/** Reads `top-picks.json` from the repo root — the same hand-editable-config pattern as
 * `target-companies.json` and `company-tiers.json`. Split from the pure `top-picks.ts` because
 * `server-only` throws under `node --test`, so the parsing and matching the tests cover can't sit
 * behind it: the same split as `company-research.ts` / `company-tier.ts`.
 *
 * A missing file is the normal state before the `top-picks` skill has ever run, so it yields an
 * empty index rather than an error — no picks simply means no purple rows. A malformed one does
 * the same, so a half-written file can't take the Postings tab down with it. */
export async function loadTopPicks(): Promise<TopPickIndex> {
  const filePath = path.join(process.cwd(), "top-picks.json");

  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch {
    return buildTopPickIndex(null);
  }

  try {
    return buildTopPickIndex(JSON.parse(raw) as Partial<TopPicksFile>);
  } catch {
    return buildTopPickIndex(null);
  }
}
