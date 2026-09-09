/** Seed `applications.stage_*` (migration 0007) for rows that pre-date it.
 *
 * Two sources, and deliberately no third:
 *
 * 1. `status`. A row already sitting in 'oa' has demonstrably had an assessment issued, and one
 *    in 'interview' or 'offer' has demonstrably got further still. That is a lossless re-reading
 *    of data already in the table, not a guess.
 *
 * 2. A short hand-checked list of rows whose mail was actually read when this was built, where
 *    the email says something `status` cannot. <COMPANY_9> is the whole reason the feature exists: its
 *    row reads 'applied' while five separate emails record a real progression through a resume
 *    review, a <ASSESSMENT_NAME> Profile request, that profile's submission, and a "still interested"
 *    follow-up. <COMPANY_7>'s mail opens "you have made it to the next step in the application
 *    process" and also reads 'applied'.
 *
 * Rows in 'applied' with no email evidence are left NULL rather than seeded to rank 0. "Nobody
 * has read the mail for this row" and "we read the mail and it had not moved" are different
 * statements, and only the second one is a stage. Rejected rows are likewise left alone: we do
 * not know where they died, and inventing a rung would defeat the point of keeping a high-water
 * mark at all.
 *
 * Idempotent — it only fills rows whose `stage_rank` is still null, so re-running it never
 * overwrites a stage the reconcile pass has since learned from real mail.
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-stage.ts           # dry run
 *   node --experimental-strip-types scripts/backfill-stage.ts --apply   # writes
 */
import { readFileSync } from "node:fs";
import { stageName } from "../src/lib/application-stage.ts";

const APPLY = process.argv.includes("--apply");

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    })
);

const URL_BASE = env.SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_BASE || !KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local");
  process.exit(1);
}

const headers = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
};

/** `status` -> the furthest rung that status alone proves. Deliberately conservative: 'oa' proves
 * an assessment was issued (rank 2) and nothing about interviews beyond it. */
const STATUS_FLOOR: Record<string, number> = {
  oa: 2,
  interview: 3,
  offer: 6,
};

/** Rows whose Gmail thread was read by hand on 2026-09-08/09. `sourceRef` is the message id that
 * evidences the stage, so a later reconcile pass can recognise it rather than double-counting. */
const EMAIL_EVIDENCE: {
  match: { company: string; roleTitleIncludes?: string };
  rank: number;
  label: string;
  reachedAt: string;
  sourceRef: string;
}[] = [
  {
    match: { company: "<COMPANY_9>" },
    rank: 2,
    label: "<ASSESSMENT_NAME> Profile submitted, under review",
    reachedAt: "2026-09-04T01:11:18Z",
    sourceRef: "1fdbbd98935937f0",
  },
  {
    match: { company: "<COMPANY_7>" },
    rank: 1,
    label: "Advanced to next step; clearance acknowledgement requested",
    reachedAt: "2026-09-08T18:07:59Z",
    sourceRef: "1033ef30668d139e",
  },
  {
    match: { company: "<COMPANY_22>", roleTitleIncludes: "Summer 2027" },
    rank: 1,
    label: "Recruiter screening questions sent",
    reachedAt: "2026-09-08T14:18:01Z",
    sourceRef: "1576fb28886d616e",
  },
  {
    match: { company: "<COMPANY_22>", roleTitleIncludes: "Co-Op" },
    rank: 0,
    label: "Application received",
    reachedAt: "2026-07-20T22:37:38Z",
    sourceRef: "1fe9f410954f7e41",
  },
];

type Row = {
  id: string;
  company: string;
  role_title: string;
  status: string;
  stage_rank: number | null;
  last_status_change_at: string;
  date_applied: string;
};

const res = await fetch(
  `${URL_BASE}/rest/v1/applications?select=id,company,role_title,status,stage_rank,last_status_change_at,date_applied`,
  { headers }
);
if (!res.ok) {
  console.error(`Read failed: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const rows = (await res.json()) as Row[];

const planned: { row: Row; patch: Record<string, unknown>; why: string }[] = [];

for (const row of rows) {
  if (row.stage_rank !== null) continue; // never overwrite a real, learned stage

  const evidence = EMAIL_EVIDENCE.find(
    (e) =>
      e.match.company.toLowerCase() === row.company.toLowerCase() &&
      (!e.match.roleTitleIncludes ||
        row.role_title.toLowerCase().includes(e.match.roleTitleIncludes.toLowerCase()))
  );
  if (evidence) {
    planned.push({
      row,
      patch: {
        stage_rank: evidence.rank,
        stage_label: evidence.label,
        stage_reached_at: evidence.reachedAt,
        stage_source_ref: evidence.sourceRef,
      },
      why: "email",
    });
    continue;
  }

  const floor = STATUS_FLOOR[row.status];
  if (floor === undefined) continue;
  planned.push({
    row,
    patch: {
      stage_rank: floor,
      stage_label: floor === 2 ? "Online assessment" : stageName(floor),
      stage_reached_at: row.last_status_change_at ?? `${row.date_applied}T12:00:00Z`,
    },
    why: `status=${row.status}`,
  });
}

console.log(`${rows.length} applications, ${planned.length} to seed\n`);
for (const p of planned) {
  console.log(
    `  [${p.why.padEnd(12)}] rank ${p.patch.stage_rank}  ${p.row.company} — ${p.row.role_title.slice(0, 52)}`
  );
}

if (!APPLY) {
  console.log("\nDry run. Re-run with --apply to write.");
  process.exit(0);
}

let written = 0;
for (const p of planned) {
  const patch = await fetch(`${URL_BASE}/rest/v1/applications?id=eq.${p.row.id}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify(p.patch),
  });
  if (!patch.ok) {
    console.error(`  failed ${p.row.company}: ${patch.status} ${await patch.text()}`);
    continue;
  }
  written += 1;
}
console.log(`\nWrote ${written} of ${planned.length}.`);
