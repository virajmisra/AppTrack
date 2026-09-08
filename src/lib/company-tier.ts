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
/** The two reads are spelled out with literal paths instead of looping over a pair of filenames.
 * Turbopack can only trace a statically-known path, and a `path.join(process.cwd(), file)` with a
 * loop variable made it give up and trace the whole project — it warned that "Dynamic filesystem
 * access causes tracing of the whole project", which pulls every source file and the public folder
 * into the server bundle. The duplication is the price of a build that only ships what it needs.
 * `target-companies.ts` reads its own config the same way, with a literal, and is not flagged. */
async function readTiersConfig(): Promise<CompanyTiersConfig | null> {
  try {
    const raw = await readFile(path.join(process.cwd(), "company-tiers.json"), "utf-8");
    return JSON.parse(raw) as CompanyTiersConfig;
  } catch {
    // Missing or unparseable — fall through to the committed example.
  }

  try {
    const raw = await readFile(path.join(process.cwd(), "company-tiers.example.json"), "utf-8");
    return JSON.parse(raw) as CompanyTiersConfig;
  } catch {
    // Neither file is readable — nothing is rated, which reads as "unrated" everywhere.
    return null;
  }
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
