import { NextResponse } from "next/server";
import { loadCompanyResearch, saveResearch, type ResearchUpsert } from "@/lib/company-tier";
import { getApiViewer } from "@/lib/api-auth";
import { GENERAL_ROLE_FAMILY, isTierKey } from "@/lib/company-research";
import { loadRoleFamilies } from "@/lib/load-role-families";

/**
 * The research behind one company's Opportunity rating, and the way new research is recorded.
 *
 * `GET /api/research?company=Genentech` -> `{ research: CompanyResearch | null }`, where null
 * means nothing is known about the company for this reader — not researched yet, which is not a
 * negative signal. `?family=mechanical` overrides which discipline's record to prefer; without it
 * the reader's own profile decides. `GET` with no company returns the write contract instead.
 *
 * Fetched on demand by the badge popover rather than shipped with the page. The rationale prose is
 * tens of kilobytes across the whole record and would roughly double the Postings RSC payload for
 * text the user reads one row at a time, so this endpoint keeps it server-side for the same reason
 * `PostingRowData` keeps `company-tier.ts` out of the client bundle.
 *
 * `PUT` records a reading. The write-up lands in the shared pool so one person's research improves
 * everybody's view; the optional tier is stored against the caller alone, because readiness is a
 * judgement about one person's preparation. This is what the `hourly-check` skill's research pass
 * writes to now that `company-tiers.json` is no longer read at runtime.
 */

const MAX_RECORDS = 100;

export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const company = params.get("company");

  // No company asked about means the caller wants to know what to send, not what is known — so
  // the contract is readable without first posting something wrong to find out.
  if (!company) return NextResponse.json({ contract: await buildContract() });

  const requestedFamily = params.get("family")?.trim();
  const familyIds = requestedFamily ? [requestedFamily] : viewer.profile.roleFamilyIds;

  try {
    const research = await loadCompanyResearch(company, viewer.userId, familyIds);
    return NextResponse.json({ research });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to read company research";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface ResearchContract {
  summary: string;
  roleFamilies: { id: string; label: string }[];
  generalRoleFamily: string;
  fields: Record<string, string>;
  example: unknown;
}

/** Published with the endpoint rather than written down in a skill, so the two cannot drift — the
 * same reason `/api/applications/reconcile` publishes its classification contract. */
async function buildContract(): Promise<ResearchContract> {
  const families = await loadRoleFamilies();
  return {
    summary:
      "Record what a company's interview loop actually consists of. The write-up is shared with every AppTrack user; the optional tier is your own readiness for that loop and is stored against you alone.",
    roleFamilies: families.map((family) => ({ id: family.id, label: family.label })),
    generalRoleFamily: GENERAL_ROLE_FAMILY,
    fields: {
      company: "The employer's name as the postings spell it. Matched after normalization, so punctuation and Inc./LLC do not matter.",
      roleFamily: `Which discipline's loop this describes: a role-family id above, or "${GENERAL_ROLE_FAMILY}" for facts that hold across disciplines — the assessment vendor, the applicant tracking system, end-to-end timelines, recruiter behaviour, how offers are made.`,
      summary: "The write-up: what the rounds are and what they test, in a sentence or three. Say plainly when something is not reported rather than guessing it.",
      evidence: "Optional {difficulty, positivePct, medianDays}. Record only what you actually found — a missing field means not reported, never zero.",
      sources: "Optional list of where you read it, e.g. [\"Glassdoor\", \"LeetCode Discuss\"].",
      researchedAt: "Optional ISO date of the reading.",
      tier: 'Optional "ready_now" | "target" | "reach" — your readiness for this loop, not the company\'s prestige. Leave it out rather than guessing from brand reputation.',
      tierRationale: "Optional: why you sit at that tier for this loop.",
    },
    example: {
      records: [
        {
          company: "Genentech",
          roleFamily: "software",
          summary:
            "Recruiter screen, hiring-manager call, a light coding exam in Python or R, then a panel.",
          evidence: { difficulty: 2.7, positivePct: 78, medianDays: 10 },
          sources: ["Glassdoor"],
          researchedAt: "2026-09-13",
          tier: "ready_now",
        },
      ],
    },
  };
}

function parseRecords(body: unknown): ResearchUpsert[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error('Expected a JSON object with a "records" array.');
  }
  const raw = (body as Record<string, unknown>).records;
  if (!Array.isArray(raw)) throw new Error('Missing a "records" array.');
  if (raw.length === 0) throw new Error('"records" is empty.');
  if (raw.length > MAX_RECORDS) {
    throw new Error(`Too many records: ${raw.length}, the maximum is ${MAX_RECORDS}.`);
  }

  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Record ${index + 1} is not an object.`);
    }
    const row = entry as Record<string, unknown>;

    const company = typeof row.company === "string" ? row.company.trim() : "";
    const roleFamily = typeof row.roleFamily === "string" ? row.roleFamily.trim() : "";
    const summary = typeof row.summary === "string" ? row.summary.trim() : "";
    if (!company) throw new Error(`Record ${index + 1} needs a "company".`);
    if (!roleFamily) throw new Error(`Record ${index + 1} needs a "roleFamily".`);
    if (!summary) throw new Error(`Record ${index + 1} needs a "summary".`);

    const tier = row.tier;
    if (tier != null && !isTierKey(tier)) {
      throw new Error(`Record ${index + 1} has an unknown "tier": ${String(tier)}.`);
    }

    const sources = Array.isArray(row.sources)
      ? row.sources.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
      : null;

    return {
      company,
      roleFamily,
      summary,
      evidence: row.evidence && typeof row.evidence === "object" ? (row.evidence as ResearchUpsert["evidence"]) : null,
      sources,
      researchedAt: typeof row.researchedAt === "string" ? row.researchedAt : null,
      tier: tier ?? null,
      tierRationale: typeof row.tierRationale === "string" ? row.tierRationale.trim() : null,
    };
  });
}

export async function PUT(request: Request) {
  const viewer = await getApiViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  let records: ResearchUpsert[];
  try {
    records = parseRecords(await request.json());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not read the request body.";
    return NextResponse.json({ error: message, contract: await buildContract() }, { status: 400 });
  }

  try {
    for (const record of records) {
      await saveResearch(record, viewer.userId);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save research";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({
    saved: records.length,
    tiersRecorded: records.filter((record) => record.tier).length,
  });
}
