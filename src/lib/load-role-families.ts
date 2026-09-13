import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseRoleFamilies, type RoleFamily } from "./role-families";

/** Reads `role-families.json` from the repo root — the same hand-editable-config pattern as
 * `sources.json`, `target-companies.json` and `company-tiers.json`. Split from the pure
 * `role-families.ts` because `server-only` throws under `node --test`.
 *
 * Unlike `company-tiers.json` and `top-picks.json` there is no `.example` fallback, because this
 * file is committed rather than gitignored: the taxonomy describes job markets, not one candidate,
 * so it is shared config in the same class as `sources.json` and `target-companies.json`.
 *
 * An unreadable or malformed file yields no families rather than throwing, which renders an empty
 * feed instead of taking the Postings tab down with it. */
export async function loadRoleFamilies(): Promise<RoleFamily[]> {
  try {
    const raw = await readFile(path.join(process.cwd(), "role-families.json"), "utf-8");
    return parseRoleFamilies(JSON.parse(raw));
  } catch {
    return [];
  }
}
