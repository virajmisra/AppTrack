import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RESEARCH_RECORDS,
  buildResearchPrompt,
  dedupeResearchRecords,
  parseResearchPaste,
  parseResearchRecords,
} from "./research-contribution.ts";
import type { ResearchGap } from "./research-gaps.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Two things are pinned here. The paste fixtures are the shapes a real reply actually arrives in —
// a bare object, a fenced block, and a fence with a sentence of preamble — because making somebody
// re-run a Claude conversation because it said "Here you go:" first would be a poor trade. And
// every rule the prompt carries is a settled decision rather than phrasing, so each one has a test
// that fails if the rule quietly leaves the prompt.

const FAMILIES = [
  { id: "mechanical", label: "Mechanical Engineering & Manufacturing" },
  { id: "supply-chain", label: "Supply Chain & Operations" },
];

const GAPS: ResearchGap[] = [
  {
    companyKey: "deere company",
    company: "Deere & Company",
    roleFamily: "mechanical",
    roleFamilyLabel: "Mechanical Engineering & Manufacturing",
    postingCount: 4,
    // Three titles, to pin the cap at two.
    exampleTitles: ["Mechanical Engineering Intern", "Product Design Co-op", "Welding Engineering Intern"],
  },
  {
    companyKey: "graybar",
    company: "Graybar",
    roleFamily: "supply-chain",
    roleFamilyLabel: "Supply Chain & Operations",
    postingCount: 2,
    exampleTitles: ["Supply Chain Intern"],
  },
  {
    companyKey: "cummins",
    company: "Cummins",
    roleFamily: "mechanical",
    // Null is what `buildResearchGaps` reports when a stored profile names a family a later edit
    // to `role-families.json` removed.
    roleFamilyLabel: null,
    postingCount: 1,
    exampleTitles: [],
  },
];

const GOOD = {
  records: [
    {
      company: "Deere & Company",
      roleFamily: "mechanical",
      summary:
        "A recruiter screen, then a technical panel on statics and GD&T, then a behavioural round. No take-home is reported.",
      evidence: { difficulty: 2.9, positivePct: 71, medianDays: 18 },
      sources: ["Glassdoor interview reports"],
      researchedAt: "2026-09-13",
    },
  ],
};

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

test("the prompt names each company, the discipline to research, and up to two real titles", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });

  assert.ok(prompt.includes("1. Deere & Company"));
  assert.ok(prompt.includes('Discipline: "mechanical" (Mechanical Engineering & Manufacturing)'));
  assert.ok(prompt.includes('Hiring for: "Mechanical Engineering Intern", "Product Design Co-op"'));

  assert.ok(prompt.includes("2. Graybar"));
  assert.ok(prompt.includes('Discipline: "supply-chain" (Supply Chain & Operations)'));
  assert.ok(prompt.includes('Hiring for: "Supply Chain Intern"'));

  // The third title is dropped: two is enough to say which loop the postings belong to.
  assert.ok(!prompt.includes("Welding Engineering Intern"));
});

test("a gap with no example titles says so rather than printing an empty list", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });
  assert.ok(prompt.includes("3. Cummins"));
  assert.ok(prompt.includes("Hiring for: not listed"));
});

test("a family the taxonomy no longer labels still prints its id", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: [] });
  // No labels anywhere: the gap's own label is null and the reader selected no families. The id
  // is still worth printing, because it is what the reply must file the record under.
  assert.ok(prompt.includes('3. Cummins'));
  assert.ok(prompt.includes('Discipline: "mechanical"\n'));
});

test("the prompt refuses guesses: not reported beats brand reputation", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });
  assert.match(prompt, /not reported/);
  assert.match(prompt, /brand reputation/);
  // The reason matters as much as the rule: a guess is unrecoverable once it is in the record.
  assert.match(prompt, /indistinguishable from research/);
});

test("the prompt reserves general, and states the trap with its example", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });

  assert.match(prompt, /assessment vendor/);
  assert.match(prompt, /applicant tracking system/);
  assert.match(prompt, /end-to-end timelines/);
  assert.match(prompt, /recruiter behaviour/);
  assert.match(prompt, /how offers are made/);

  // The trap, spelled out: filing a software finding as general misinforms a mechanical candidate.
  assert.ok(prompt.includes('"there is no\ncoding round" is a software-track observation'));
  assert.match(prompt, /mechanical\ncandidate their loop has no technical gate/);
});

test("the prompt says the tier is the reader's own readiness, and to leave it out", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });
  assert.match(prompt, /The tier is optional/);
  assert.match(prompt, /my own readiness/);
  assert.match(prompt, /not the employer's prestige/);
  assert.ok(prompt.includes('leave "tier" out'));
});

test("the prompt asks for the shape PUT /api/research takes, and only that", () => {
  const prompt = buildResearchPrompt({ gaps: GAPS, families: FAMILIES });

  assert.ok(prompt.includes('"records"'));
  for (const field of ["company", "roleFamily", "summary", "evidence", "sources", "researchedAt", "tier", "tierRationale"]) {
    assert.ok(prompt.includes(`"${field}"`), `the prompt should name the "${field}" field`);
  }

  // The ids a reply may use, so a record cannot be filed under a family nobody reads.
  assert.ok(prompt.includes('"mechanical" | "supply-chain" | "general"'));

  // The worked example is keyed to a family this reader has, never to a fixed "software" — an
  // example the paste would refuse teaches the one mistake it cannot recover from.
  assert.match(prompt, /Genentech/);
  assert.match(prompt, /"difficulty": 2\.7/);
  assert.ok(prompt.includes('"roleFamily": "mechanical"'));
  assert.ok(!prompt.includes('"roleFamily": "software"'));
  // A general record alongside it, showing the split and showing an omitted optional field.
  assert.ok(prompt.includes('"roleFamily": "general"'));

  assert.match(prompt, /Reply with ONLY a JSON object/);
});

test("a reader with no families at all still gets a usable example", () => {
  // Nothing but the company level is valid for them, so that is the only record shown.
  const prompt = buildResearchPrompt({ gaps: [], families: [] });
  assert.ok(prompt.includes('"roleFamily": "general"'));
  assert.ok(!prompt.includes('"difficulty": 2.7'));
});

test("an empty gap list still produces a usable prompt", () => {
  const prompt = buildResearchPrompt({ gaps: [], families: FAMILIES });
  assert.match(prompt, /Nothing is missing/);
});

test("the prompt lists no more companies than the parser will accept back", () => {
  // A prompt that asked for 150 records would produce a reply that bounces off
  // `parseResearchRecords`, which is a retry the person pays for and cannot diagnose.
  const many: ResearchGap[] = Array.from({ length: MAX_RESEARCH_RECORDS + 5 }, (_, i) => ({
    companyKey: `company ${i + 1}`,
    company: `Company ${i + 1}`,
    roleFamily: "mechanical",
    roleFamilyLabel: "Mechanical Engineering & Manufacturing",
    postingCount: 1,
    exampleTitles: [],
  }));
  const prompt = buildResearchPrompt({ gaps: many, families: FAMILIES });

  assert.ok(prompt.includes(`${MAX_RESEARCH_RECORDS}. Company ${MAX_RESEARCH_RECORDS}`));
  assert.ok(!prompt.includes(`Company ${MAX_RESEARCH_RECORDS + 1}\n`));
  assert.ok(prompt.includes(`That is the first ${MAX_RESEARCH_RECORDS} of ${many.length}.`));
});

// ---------------------------------------------------------------------------
// The paste
// ---------------------------------------------------------------------------

test("a bare JSON object parses", () => {
  const records = parseResearchPaste(JSON.stringify(GOOD), ["mechanical", "supply-chain"]);
  assert.equal(records.length, 1);
  assert.equal(records[0].company, "Deere & Company");
  assert.equal(records[0].roleFamily, "mechanical");
  assert.deepEqual(records[0].sources, ["Glassdoor interview reports"]);
  assert.equal(records[0].tier, null);
});

test("a fenced reply parses", () => {
  const pasted = "```json\n" + JSON.stringify(GOOD, null, 2) + "\n```";
  const records = parseResearchPaste(pasted, ["mechanical"]);
  assert.equal(records[0].summary, GOOD.records[0].summary);
});

test("a fenced reply with preamble parses", () => {
  const pasted =
    "Here's what I found on those three:\n\n```json\n" +
    JSON.stringify(GOOD, null, 2) +
    "\n```\n\nLet me know if you want more detail.";
  const records = parseResearchPaste(pasted, ["mechanical"]);
  assert.equal(records[0].summary, GOOD.records[0].summary);
});

test("the general family is always accepted, whatever the reader's own fields are", () => {
  const body = {
    records: [{ company: "Cummins", roleFamily: "general", summary: "Workday, and HireVue on the first round." }],
  };
  const records = parseResearchPaste(JSON.stringify(body), ["mechanical"]);
  assert.equal(records[0].roleFamily, "general");

  // Even with no families selected at all, the company level still has somewhere to land.
  assert.equal(parseResearchPaste(JSON.stringify(body), [])[0].roleFamily, "general");
});

test("a family nobody reads is rejected, naming the record and the valid ids", () => {
  // Deliberately unlike `parseResumeAssessment`, which drops an unknown familyId: there the stray
  // row is one line of an otherwise good assessment, here it is a whole write-up that would be
  // saved, reported as success, and never shown to anybody.
  const body = {
    records: [
      { company: "Deere & Company", roleFamily: "mechanical", summary: "Panel on statics." },
      { company: "Graybar", roleFamily: "aerospace", summary: "Two rounds." },
    ],
  };
  assert.throws(
    () => parseResearchPaste(JSON.stringify(body), ["mechanical", "supply-chain"]),
    (err: Error) => {
      assert.match(err.message, /Record 2 \(Graybar\)/);
      assert.match(err.message, /"aerospace"/);
      assert.match(err.message, /mechanical, supply-chain, general/);
      return true;
    }
  );
});

test("paste failures say what to do about them", () => {
  assert.throws(() => parseResearchPaste("", ["mechanical"]), /Nothing was pasted/);
  assert.throws(() => parseResearchPaste("no json here", ["mechanical"]), /does not look like JSON/);
  assert.throws(
    () => parseResearchPaste('{ "records": [ ', ["mechanical"]),
    /does not look like JSON|could not be parsed/
  );
});

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

test("a repeated company and family collapses to the last, and the collapse is counted", () => {
  // `saveResearch` upserts on (company_key, role_family), so writing both and writing only the
  // last leave the database identical. Rejecting the paste would cost the other companies in it.
  const records = parseResearchRecords({
    records: [
      { company: "Deere & Company", roleFamily: "mechanical", summary: "First pass." },
      { company: "Deere Company", roleFamily: "mechanical", summary: "Second pass, more detail." },
      { company: "Graybar", roleFamily: "supply-chain", summary: "One round." },
    ],
  });

  const { records: deduped, collapsed } = dedupeResearchRecords(records);
  assert.equal(collapsed, 1);
  assert.deepEqual(
    deduped.map((record) => record.summary),
    ["Second pass, more detail.", "One round."]
  );
});

test("the same company in two disciplines is two records, not a duplicate", () => {
  const { records, collapsed } = dedupeResearchRecords([
    { company: "Cummins", roleFamily: "mechanical", summary: "Technical panel." },
    { company: "Cummins", roleFamily: "general", summary: "Workday, HireVue first round." },
  ]);
  assert.equal(collapsed, 0);
  assert.equal(records.length, 2);
});

test("a paste that is nothing but duplicates still saves the one record it describes", () => {
  const body = {
    records: [
      { company: "Cummins", roleFamily: "mechanical", summary: "Draft." },
      { company: "Cummins", roleFamily: "mechanical", summary: "Final." },
    ],
  };
  const records = parseResearchPaste(JSON.stringify(body), ["mechanical"]);
  assert.deepEqual(records.map((record) => record.summary), ["Final."]);
});

// ---------------------------------------------------------------------------
// The wire contract, shared with PUT /api/research
// ---------------------------------------------------------------------------

test("the 400 messages are the contract a caller reads, so they are pinned verbatim", () => {
  assert.throws(() => parseResearchRecords([]), /^Error: Expected a JSON object with a "records" array\.$/);
  assert.throws(() => parseResearchRecords(null), /^Error: Expected a JSON object with a "records" array\.$/);
  assert.throws(() => parseResearchRecords({}), /^Error: Missing a "records" array\.$/);
  assert.throws(() => parseResearchRecords({ records: [] }), /^Error: "records" is empty\.$/);

  const tooMany = { records: Array.from({ length: MAX_RESEARCH_RECORDS + 1 }, () => ({})) };
  assert.throws(
    () => parseResearchRecords(tooMany),
    new RegExp(`^Error: Too many records: ${MAX_RESEARCH_RECORDS + 1}, the maximum is ${MAX_RESEARCH_RECORDS}\\.$`)
  );

  assert.throws(() => parseResearchRecords({ records: ["nope"] }), /^Error: Record 1 is not an object\.$/);
  assert.throws(() => parseResearchRecords({ records: [{}] }), /^Error: Record 1 needs a "company"\.$/);
  assert.throws(
    () => parseResearchRecords({ records: [{ company: "Deere" }] }),
    /^Error: Record 1 needs a "roleFamily"\.$/
  );
  assert.throws(
    () => parseResearchRecords({ records: [{ company: "Deere", roleFamily: "mechanical" }] }),
    /^Error: Record 1 needs a "summary"\.$/
  );
  assert.throws(
    () =>
      parseResearchRecords({
        records: [{ company: "Deere", roleFamily: "mechanical", summary: "x", tier: "gold" }],
      }),
    /^Error: Record 1 has an unknown "tier": gold\.$/
  );
});

test("optional fields tolerate absence and junk, and a tier is carried through", () => {
  const [sparse] = parseResearchRecords({
    records: [{ company: "  Graybar  ", roleFamily: " supply-chain ", summary: " One round. " }],
  });
  assert.equal(sparse.company, "Graybar");
  assert.equal(sparse.roleFamily, "supply-chain");
  assert.equal(sparse.summary, "One round.");
  assert.equal(sparse.evidence, null);
  assert.equal(sparse.sources, null);
  assert.equal(sparse.researchedAt, null);
  assert.equal(sparse.tier, null);

  const [rated] = parseResearchRecords({
    records: [
      {
        company: "Deere",
        roleFamily: "mechanical",
        summary: "Panel.",
        sources: ["Glassdoor", "", 42, "  Reddit  "],
        tier: "target",
        tierRationale: "  Statics is solid, GD&T is not.  ",
      },
    ],
  });
  assert.deepEqual(rated.sources, ["Glassdoor", "Reddit"]);
  assert.equal(rated.tier, "target");
  assert.equal(rated.tierRationale, "Statics is solid, GD&T is not.");
});
