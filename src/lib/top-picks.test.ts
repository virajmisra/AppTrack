import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTopPickIndex,
  getTopPick,
  parseTopPicksPayload,
  MAX_TOP_PICKS,
  type TopPicksFile,
} from "./top-picks.ts";

/** Real picks from a real run, so a failure reads as a regression rather than a fixture quirk. */
const FILE: TopPicksFile = {
  generatedAt: "2026-09-08",
  picks: [
    {
      rank: 1,
      company: "HP IQ",
      title: "Software Engineer Intern - AML Platform",
      postingId: "11111111-1111-4111-8111-111111111111",
      url: "https://job-boards.greenhouse.io/hpiq/jobs/6114781004",
      why: "Its preferred-skills line names vLLM, the exact inference stack of your OSC pipeline.",
    },
    {
      rank: 2,
      company: "Adobe",
      title: "Machine Learning Engineer Intern",
      url: "https://adobe.wd5.myworkdayjobs.com/external_experienced/job/San-Jose/X_R171519?src=email",
      why: "Graduation window is December 2027 - June 2028; you land on day one of it.",
    },
    {
      rank: 3,
      company: "Procter & Gamble",
      title: "Data & AI Engineering Intern",
      why: "Cincinnati, ready_now tier, and the pay band tops out at $50/hour.",
    },
  ],
};

const posting = (over: Partial<Parameters<typeof getTopPick>[0]>) => ({
  id: "00000000-0000-4000-8000-000000000000",
  url: "https://example.com/none",
  company: "Nobody",
  title: "Nothing",
  ...over,
});

test("a posting id matches its pick", () => {
  const index = buildTopPickIndex(FILE);
  const mark = getTopPick(posting({ id: "11111111-1111-4111-8111-111111111111" }), index);
  assert.equal(mark?.rank, 1);
  assert.match(mark?.why ?? "", /vLLM/);
});

test("a URL matches even when the feed's copy carries a query string or trailing slash", () => {
  const index = buildTopPickIndex(FILE);
  const url = "https://adobe.wd5.myworkdayjobs.com/external_experienced/job/San-Jose/X_R171519/";
  assert.equal(getTopPick(posting({ url }), index)?.rank, 2);
});

// The last-resort key, for a pick a person added to the file by hand without looking up an id.
test("company and title match when the pick carries neither an id nor a URL", () => {
  const index = buildTopPickIndex(FILE);
  const mark = getTopPick(
    posting({ company: "PROCTER & GAMBLE, Inc.", title: "  Data & AI Engineering Intern  " }),
    index
  );
  assert.equal(mark?.rank, 3, "normalizeCompanyName should bridge case and corporate suffixes");
});

// The popover renders each section on presence alone, so absent fields must not arrive as empty
// strings or arrays that would print a heading over nothing.
test("the mark carries the full reasoning, and omits the parts a pick didn't record", () => {
  const index = buildTopPickIndex({
    picks: [
      {
        rank: 1,
        company: "Adobe",
        title: "Machine Learning Engineer Intern",
        postingId: "full",
        why: "Graduation window fits.",
        matches: ["Posting: LLM-powered applications / Resume: the vLLM classification pipeline."],
        gap: "They ask PyTorch first; the resume lists TensorFlow.",
        interview: "A recruiter screen, one CoderPad round of LeetCode mediums, then a system-design hour.",
        urgency: "$55/hour is the top of the ML intern range.",
      },
      { rank: 2, company: "Zip", title: "Software Engineer Intern", postingId: "bare", why: "Stack match.", matches: [] },
    ],
  });

  const full = index.byPostingId.get("full");
  assert.equal(full?.matches?.length, 1);
  assert.match(full?.gap ?? "", /PyTorch/);
  assert.match(full?.interview ?? "", /CoderPad/);
  assert.match(full?.urgency ?? "", /\$55/);

  const bare = index.byPostingId.get("bare");
  assert.equal(bare?.why, "Stack match.");
  assert.equal("matches" in (bare ?? {}), false, "an empty matches array should be dropped");
  assert.equal("gap" in (bare ?? {}), false);
  assert.equal("interview" in (bare ?? {}), false);
  assert.equal("urgency" in (bare ?? {}), false);
});

test("an unpicked posting gets nothing", () => {
  assert.equal(getTopPick(posting({}), buildTopPickIndex(FILE)), null);
});

// Re-running the skill appends rather than replacing, so the same posting can appear twice.
test("the better rank wins a collision", () => {
  const index = buildTopPickIndex({
    picks: [
      { rank: 4, company: "Zip", title: "Software Engineer Intern", postingId: "z", why: "stale" },
      { rank: 1, company: "Zip", title: "Software Engineer Intern", postingId: "z", why: "fresh" },
    ],
  });
  const mark = getTopPick(posting({ id: "z", company: "Zip", title: "Software Engineer Intern" }), index);
  assert.equal(mark?.rank, 1);
  assert.equal(mark?.why, "fresh");
});

test("a missing, empty or malformed file yields no picks rather than throwing", () => {
  for (const input of [null, undefined, {}, { picks: [] }]) {
    assert.equal(getTopPick(posting({}), buildTopPickIndex(input)), null);
  }
  // A pick missing the fields the row needs is skipped, not rendered half-blank.
  const partial = buildTopPickIndex({
    picks: [{ rank: 1, company: "", title: "", why: "no company" } as never],
  });
  assert.equal(partial.byCompanyTitle.size, 0);
});

// ---------------------------------------------------------------------------
// What `PUT /api/top-picks` accepts
// ---------------------------------------------------------------------------

/** The picks arrive over HTTP now that they are stored per user rather than written to a file, so
 * the shape has to be checked at the door. These pin the two halves of that: a real payload from a
 * run survives intact, and a malformed one fails with a message the caller can act on rather than
 * being quietly half-accepted. */
const POSTED = {
  generatedAt: "2026-09-11",
  note: "480 postings, short on ready_now AI roles.",
  picks: [
    {
      rank: 1,
      company: "HP IQ",
      title: "Software Engineer Intern - AML Platform",
      postingId: "11111111-1111-4111-8111-111111111111",
      url: "https://job-boards.greenhouse.io/hpiq/jobs/6114781004",
      why: "Its preferred-skills line names vLLM, the exact inference stack of your OSC pipeline.",
      matches: ['Posting: "vLLM" / Resume: OSC inference pipeline'],
      gap: "No production Kubernetes experience.",
      interview: "Recruiter screen, then a take-home, then two panels.",
      urgency: "22 days old; it leaves the window in eight.",
    },
  ],
};

test("a posted payload survives validation intact", () => {
  const parsed = parseTopPicksPayload(POSTED);
  assert.equal(parsed.picks.length, 1);
  assert.equal(parsed.generatedAt, "2026-09-11");
  assert.equal(parsed.picks[0].company, "HP IQ");
  assert.deepEqual(parsed.picks[0].matches, ['Posting: "vLLM" / Resume: OSC inference pipeline']);
  assert.equal(parsed.picks[0].gap, "No production Kubernetes experience.");
});

test("validation drops empty optional fields rather than storing blanks", () => {
  const parsed = parseTopPicksPayload({
    picks: [{ rank: 1, company: "Adobe", title: "ML Engineer Intern", why: "Reason.", gap: "   ", matches: [] }],
  });
  assert.equal("gap" in parsed.picks[0], false);
  assert.equal("matches" in parsed.picks[0], false);
});

test("a pick missing what the row prints is rejected, not silently dropped", () => {
  // Dropping it would read as the skill having chosen not to include that pick, which is exactly
  // the kind of quiet loss a whole-payload replacement cannot recover from.
  assert.throws(
    () => parseTopPicksPayload({ picks: [{ rank: 1, company: "Adobe", title: "ML Intern" }] }),
    /needs a "why"/
  );
  assert.throws(() => parseTopPicksPayload({ picks: [{ company: "Adobe", title: "X", why: "y" }] }), /"rank"/);
  assert.throws(() => parseTopPicksPayload({ picks: [{ rank: 0, company: "A", title: "X", why: "y" }] }), /"rank"/);
});

test("a body that is not a picks payload is rejected with a usable message", () => {
  assert.throws(() => parseTopPicksPayload(null), /picks/);
  assert.throws(() => parseTopPicksPayload([]), /picks/);
  assert.throws(() => parseTopPicksPayload({ picks: "five" }), /Missing a "picks" array/);
});

test("a feed dump cannot be posted as picks", () => {
  const tooMany = {
    picks: Array.from({ length: MAX_TOP_PICKS + 1 }, (_, i) => ({
      rank: i + 1,
      company: "Adobe",
      title: `Intern ${i}`,
      why: "Reason.",
    })),
  };
  assert.throws(() => parseTopPicksPayload(tooMany), /Too many picks/);
});

test("an empty picks array is accepted — it is how a run with nothing worth picking reports", () => {
  assert.deepEqual(parseTopPicksPayload({ picks: [] }).picks, []);
});
