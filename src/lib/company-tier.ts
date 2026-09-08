import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildResearchIndex,
  buildResearchSections,
  getCompanyResearch,
  getInterviewFitFromIndex,
  type CompanyResearch,
  type CompanyResearchIndex,
  type CompanyTiersConfig,
  type ResearchSection,
} from "./company-research";
import type { InterviewFit } from "@/types/database";

export type { InterviewFit };
export type { CompanyResearch, CompanyResearchIndex };
export { getCompanyResearch };

/** Kept as the name the page components already import. */
export type InterviewFitIndex = CompanyResearchIndex;

/** The real judgements live in a gitignored file, because they are personal, unflattering-if-
 * misread assessments of named companies' interview processes and this repository is public.
 * `company-tiers.example.json` is the committed stand-in so a fresh clone builds and runs — it
 * just rates almost nothing, which `getInterviewFit` reports honestly as "unrated". */
const TIERS_FILE = "company-tiers.json";
const TIERS_EXAMPLE_FILE = "company-tiers.example.json";

async function readTiersConfig(): Promise<CompanyTiersConfig | null> {
  for (const file of [TIERS_FILE, TIERS_EXAMPLE_FILE]) {
    try {
      const raw = await readFile(path.join(process.cwd(), file), "utf-8");
      return JSON.parse(raw) as CompanyTiersConfig;
    } catch {
      // Missing or unparseable — fall through to the example, then to "nothing is rated".
    }
  }
  return null;
}

/** Loads the tier file and resolves it into the per-company research index. Named
 * `loadInterviewFits` still because every caller treats it as "the thing you pass to
 * `getInterviewFit`"; it now carries the rationale alongside the tier so the same single read
 * serves both the badge and the explanation behind it. */
export async function loadInterviewFits(): Promise<CompanyResearchIndex> {
  return buildResearchIndex(await readTiersConfig());
}

/** The whole body of research in the shape the `/research` page renders — tiers, the batches each
 * was built from, and the companies in them. */
export async function loadResearchSections(): Promise<ResearchSection[]> {
  return buildResearchSections(await readTiersConfig());
}

/** Companies in none of the tiers have no research behind them yet — returning a guessed tier for
 * them would repeat the exact mistake this file was rewritten to fix. "Unrated" isn't a negative
 * signal, just an honest "not researched yet." Extend coverage by researching a company's real
 * interview process (Glassdoor/LeetCode Discuss/Blind/levels.fyi) and adding it to
 * company-tiers.json — OpenAI, Anthropic, Anduril and Neuralink were previously guessed into
 * Reach on reputation alone and were deliberately moved back to unrated for exactly this reason. */
export function getInterviewFit(company: string, index: CompanyResearchIndex): InterviewFit {
  return getInterviewFitFromIndex(company, index);
}
