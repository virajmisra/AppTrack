import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkEligibility,
  detectEligibilitySignals,
  isEligibleFor,
  DEFAULT_ELIGIBILITY_PREFERENCES,
} from "./eligibility.ts";
import { DEFAULT_CANDIDATE_PROFILE, profileFromRow } from "./candidate-profile.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Fixtures are real posting descriptions pulled from the `postings` table (trimmed to the
// sentences the rules actually key on). They exist because both rules here previously fired on
// phrasings that don't disqualify an undergraduate intern: "willingness to obtain a clearance"
// read as "clearance required", and a posting naming a graduate degree alongside an
// undergraduate one read as "graduate degree only". Between them those two false positives were
// hiding 64 of the 169 postings the gate had excluded.

test("clearance: 'or eligibility and willingness to obtain' is an invitation, not a bar", () => {
  const r = checkEligibility(
    "Active US Security clearance, or eligibility and willingness to obtain a US Security " +
      "clearance. Engineering background in fields such as Computer Science."
  );
  assert.equal(r.eligible, true);
});

test("clearance: 'Ability to obtain and maintain' is not a bar", () => {
  const r = checkEligibility(
    "Ability to obtain and maintain a U.S. Security Clearance. Must be legally authorized to " +
      "work in the United States without the need for employer sponsorship."
  );
  assert.equal(r.eligible, true);
});

const NOT_A_CITIZEN = { ...DEFAULT_ELIGIBILITY_PREFERENCES, canObtainClearance: false };

test("clearance: 'may be required to start' is sponsored, not active", () => {
  // Verbatim from a Northrop Grumman intern posting. The company runs the investigation; the
  // candidate needs citizenship, not a clearance in hand.
  const text =
    "Be able to obtain and maintain a U.S. Government security clearance (U.S. citizenship is " +
    "a pre-requisite) as well as Program Special access within a reasonable period of time, as " +
    "determined by the company to meet its business needs (U.S. citizenship is a pre-requisite). " +
    "Final approved U.S. Government security clearance (U.S. citizenship is a pre-requisite) as " +
    "well as Program Special Access may be required to start.";
  const signals = detectEligibilitySignals(text);
  assert.equal(signals.requiresClearance, true);
  assert.equal(signals.requiresActiveClearance, false);
  assert.equal(checkEligibility(text).eligible, true);
  assert.equal(checkEligibility(text, NOT_A_CITIZEN).eligible, false);
});

test("clearance: holding an active clearance up front still disqualifies", () => {
  const r = checkEligibility("Applicants must currently hold an active TS/SCI clearance with polygraph.");
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "active security clearance required");
});

test("clearance: Lockheed's 'will require a clearance' is sponsored", () => {
  // Verbatim, from the Mt Laurel Software Engineer Intern posting the old rule hid. "Active security
  // clearance" appears too, but under Desired Skills.
  const text =
    "## Basic Qualifications\n\n * Pursuing BS Degree in Computer Science or Computer Engineering\n" +
    " * Must be a US Citizen; this position will require a government security clearance. This " +
    "position is located at a facility that requires special access.\n\n## Desired Skills\n\n" +
    " * Demonstrated software experience through coursework or previous internship\n" +
    " * Active security clearance\n * Previous experience working in defense industry\n";
  const signals = detectEligibilitySignals(text);
  assert.equal(signals.requiresClearance, true);
  assert.equal(signals.requiresActiveClearance, false);
  assert.equal(checkEligibility(text).eligible, true);
});

test("clearance: RTX's 'Active and existing … after day 1' is sponsored", () => {
  const text =
    "U.S. Citizen, U.S. Person, or Immigration Status Requirements: The ability to obtain and " +
    "maintain a U.S. government issued security clearance is required. U.S. citizenship is " +
    "required, as only U.S. citizens are eligible for a security clearance Security Clearance " +
    "Type: DoD Clearance: Secret Security Clearance Status: Active and existing security clearance " +
    "required after day 1 Are you ready to explore the world of aerospace and defense?";
  assert.equal(detectEligibilitySignals(text).requiresActiveClearance, false);
});

test("clearance: RTX's 'Active and transferable … prior to start date' is active", () => {
  // The "U.S." abbreviations and the zero-width space after "date." are both in the source, and
  // each once split the requirement in two.
  const text =
    "Immigration Status Requirements: Active and transferable U.S. government issued security " +
    "clearance is required prior to start date.\u200b U.S. citizenship is required, as only U.S. " +
    "citizens are eligible for a security clearance\u200b";
  assert.equal(detectEligibilitySignals(text).requiresActiveClearance, true);
});

test("clearance: 'None/Not Required' is no clearance at all", () => {
  const text =
    "U.S. citizenship is required, as only U.S. citizens are authorized to access information " +
    "under this program/contract. Security Clearance Type: None/Not Required Security Clearance " +
    "Status: Not Required Are you ready to explore the world of aerospace and defense?";
  assert.equal(detectEligibilitySignals(text).requiresClearance, false);
});

test("clearance: a wish under a preferred heading is not a requirement", () => {
  for (const text of [
    "How You Can Stand Out It would be impressive if you have one or more of these: Active Security Clearance",
    "You'll go above and beyond our minimum requirements if you… Already possess a Secret level (or higher) security clearance.",
    "Qualifications We Prefer Active and transferable U.S. government issued security clearance",
    "Candidates with an active security clearance are encouraged to apply.",
    "Nice to Haves Previous internships. Active or current security clearance",
  ]) {
    assert.equal(detectEligibilitySignals(text).requiresActiveClearance, false, text);
  }
});

test("clearance: an application-form question is not a requirement", () => {
  assert.equal(detectEligibilitySignals("Do you have an active Security Clearance?").requiresClearance, false);
  assert.equal(detectEligibilitySignals("Active Security Clearance(s)").requiresClearance, false);
});

test("clearance: a requirement heading after a wish list ends the wish list", () => {
  const text =
    "What Desired Skills You'll Bring: Git experience. Scripting with Python. Security Clearance " +
    "Requirement: An active Top Secret SCI security clearance is required for this position.";
  assert.equal(detectEligibilitySignals(text).requiresActiveClearance, true);
});

test("clearance: holding one opens both kinds", () => {
  const active = detectEligibilitySignals("An active security clearance is required.");
  const sponsored = detectEligibilitySignals("This position will require a government security clearance.");
  const holder = { ...NOT_A_CITIZEN, hasClearance: true };
  assert.equal(isEligibleFor(active, holder).eligible, true);
  assert.equal(isEligibleFor(sponsored, holder).eligible, true);
  assert.equal(isEligibleFor(sponsored, NOT_A_CITIZEN).reason, "security clearance required (US citizens only)");
});

test("grad degree: 'undergrad or a PhD student' keeps undergraduates in scope", () => {
  const r = checkEligibility(
    "Whether you're an undergrad or a PhD student, your contributions matter. 2027 Undergrad " +
      "Data Analyst Intern/co-op."
  );
  assert.equal(r.eligible, true);
});

test("grad degree: 'An undergraduate or PhD student' keeps undergraduates in scope", () => {
  const r = checkEligibility(
    "You should be: An undergraduate or PhD student with practical experience training an ML model."
  );
  assert.equal(r.eligible, true);
});

test("grad degree: 'undergraduate and masters students' keeps undergraduates in scope", () => {
  const r = checkEligibility(
    "The Department of Statistics seeks to hire undergraduate and masters students as part-time " +
      "Research Assistants."
  );
  assert.equal(r.eligible, true);
});

test("grad degree: a second requirement that accepts a bachelor's keeps the posting", () => {
  const r = checkEligibility(
    "Currently pursuing a Master's degree. Enrolled in an accredited university pursuing a " +
      "bachelor's degree or higher in Computer Science."
  );
  assert.equal(r.eligible, true);
});

test("grad degree: PhD-only postings are still excluded", () => {
  const r = checkEligibility(
    "Qualifications. Must Have: Currently enrolled PhD student in Computer Science, Machine " +
      "Learning, Artificial Intelligence, Computer Engineering, Mathematics or a related field."
  );
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "graduate degree required");
});

test("grad degree: 'pursuing a graduate degree' without a named degree is excluded", () => {
  // Nationwide's Feature Engineer internship, verbatim. It never says "master's" or "PhD", so the
  // pattern that only looked for a named degree let it through and it sat in the feed for weeks.
  const r = checkEligibility(
    "Your role will be to transform raw data into reliable, well-documented datasets optimized " +
      "for analysis and modeling. Candidates should be pursuing a graduate degree in any of the " +
      "following areas: Computer Science, Computer Information Systems, Computer Engineering, " +
      "Software Engineering, Web Development, Information Technology, or related fields."
  );
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "graduate degree required");
});

test("grad degree: 'enrolled in a PhD program' and 'an advanced degree' are excluded", () => {
  // Snap's Research Scientist internship and Goldman Sachs' Quantitative Strategist internship.
  for (const text of [
    "You are currently enrolled in a PhD program in Computer Science or a related field.",
    "Currently pursuing an advanced degree in a quantitative discipline such as mathematics, " +
      "physics, statistics or computer science.",
  ]) {
    const r = checkEligibility(text);
    assert.equal(r.eligible, false, text);
    assert.equal(r.reason, "graduate degree required");
  }
});

test("grad degree: a curly apostrophe in Master’s is still caught", () => {
  // Cigna's Analytics Leadership Development internship. Postings pasted out of Word carry U+2019
  // rather than a straight quote, and `master'?s` silently misses every one of them.
  const r = checkEligibility(
    "The ALDP is a two-year rotational program. Candidates must be pursuing a Master’s degree in " +
      "Analytics, Statistics, Data Science or a related quantitative field."
  );
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "graduate degree required");
});

test("grad degree: 'graduate degree' alongside a bachelor's keeps undergraduates in scope", () => {
  // The veto has to survive the widened trigger — this phrasing is far more common than the
  // graduate-only one, and reading it as a bar would delete a large share of the feed.
  const r = checkEligibility(
    "Currently pursuing a graduate degree or a Bachelor's degree in Computer Science or a " +
      "related technical field, graduating between December 2027 and June 2028."
  );
  assert.equal(r.eligible, true);
});

// The fixed-phrase rule needed the degree word directly before "degree" or "program", so the
// commonest wording of all cleared it. Each of these is verbatim from a posting that sat in the feed
// in October 2026.
test("grad degree: a list of graduate degrees is read as one requirement", () => {
  for (const text of [
    "Basic Qualifications: Pursuing a Master’s or PhD degree in EE", // Astera Labs
    "What we need to see: Pursuing MS or PhD in Computational Science, Computer Science.", // NVIDIA
    "Required Qualifications: Pursuit of a PhD in one of the following areas: Computer Science.", // GM
    "Minimum Qualifications Students working towards a Master's or PhD Level Degree in Computer Science.", // KLA
    "Required: Must be currently enrolled in a Master's or PhD degree program in Robotics.", // Nissan
    "Required Qualifications: Pursuit of an Advanced degree (M.S. or Ph.D.) in Materials Science.", // GM
    "Currently has, or is in the process of obtaining, an MS or PhD degree in Electrical Engineering.", // Meta
    "Minimum Qualifications Currently enrolled graduate student or PHD in Computer Science.", // KLA
    "Be a Ph.D. candidate from a top program in quantitative fields such as Finance.", // PIMCO
    "We're looking for PhD and masters students with outstanding research experience.", // Jane Street
  ]) {
    const r = checkEligibility(text);
    assert.equal(r.eligible, false, text);
    assert.equal(r.reason, "graduate degree required", text);
  }
});

test("grad degree: a list that names an undergraduate level keeps the posting", () => {
  for (const text of [
    "What we need to see: Pursuing a B.S., M.S., or PhD degree in computer science.", // NVIDIA
    "Basic Qualifications: Phd, M.S. or BS student the life sciences, Molecular Biology.", // Sanofi
    "Candidates must be currently enrolled in a BS/BA/MA/PhD degree program in the biological sciences.", // Merck
    "Eligibility: Current Bachelor's, Master's, or PhD students", // PDT Partners
    "This internship is designed to give undergraduate, graduate, and doctoral students experience.", // Federal Reserve
    "Requirements Currently pursuing a final year of Bachelor's, Master's, or Ph.D. degree in Computer Science.", // Together AI
  ]) {
    assert.equal(checkEligibility(text).eligible, true, text);
  }
});

test("grad degree: a held bachelor's does not veto a graduate requirement", () => {
  // The old veto dropped the flag on any mention of "bachelor" or "undergraduate" anywhere, and in
  // graduate postings that mention is nearly always the degree already held or a form field.
  for (const text of [
    "Bachelor’s degree or equivalent undergraduate coursework completed. Must be enrolled in a " +
      "graduate program at an accredited university.", // Centene
    "Requirements Currently pursuing a MBA; Bachelor's degree in Computer Science, Engineering.", // C3.ai
    "Must be currently pursuing a PhD in Computer Science. Undergraduate GPA * Select...", // Duolingo
  ]) {
    const r = checkEligibility(text);
    assert.equal(r.eligible, false, text);
  }
});

test("grad degree: undergraduates welcomed elsewhere in the posting keep it", () => {
  for (const text of [
    // Pangram Labs
    "Currently pursuing an M.S. or Ph.D. in Computer Science. Exceptional undergraduates entering " +
      "their senior year are welcome to apply.",
    // ABB — one requirement, though the list reader stops at the comma
    "Currently enrolled in a master's program, or in the third or fourth year of a bachelor's program.",
    // Disney
    "In pursuit of advanced professional degree (i.e. Master’s). The pay rate for this role is $32.00 " +
      "per hour for undergraduate students and $35.00 per hour for graduate level students.",
    // Solar Turbines
    "Must be attending a 4-year accredited university/college or obtaining an advanced degree.",
    // Skydio — a pay table with an undergraduate rate
    "The hourly rate for this position is $47/hr for Undergrad, $53/hr for Masters, and $70/hr for PhD students.",
    // ByteDance
    "Qualifications - Undergraduate, or Postgraduate who is currently pursuing a degree/master in Computer Science.",
    // Micron — a class year in parentheses inside the list
    "Minimum Qualifications Current Bachelor’s (Senior) or Master’s student in Electrical Engineering.",
    // Johnson & Johnson
    "Currently enrolled and pursuing a either bachelor’s or master’s degree or in some cases a PhD.",
    // iRhythm
    "Pursuing a degree or advanced degree in Computer Science or a related field.",
    // Modernizing Medicine
    "You are currently enrolled in a Computer Science program (or a related field) or pursuing your " +
      "Masters or PhD in Computer Science.",
    // Electronic Arts — the graduate degree is ruled out, not required
    "Bachelor’s degree with a planned placement year ahead (not a Masters or Graduate student).",
  ]) {
    assert.equal(checkEligibility(text).eligible, true, text);
  }
});

test("grad degree: a preferred or hedged degree is not a requirement", () => {
  for (const text of [
    // Intel — the minimum is second or third year; the Master's only appears under Preferred
    "Minimum Qualifications - Currently pursuing a degree in Computer Science (2nd or 3rd year of " +
      "studies). Preferred Qualifications - currently pursuing a Master's degree.",
    "Ways To Stand Out From The Crowd: Masters or PhD preferred, with some compiler experience.", // NVIDIA
    "Bonus: Enrolled in a Master’s Degree or advanced technical degree.", // Perpay
    // Koch
    "What Will Put You Ahead Enrolled in a Mechanical Engineering or related degree program Enrolled " +
      "in a Master's or Doctoral program in an applicable field",
  ]) {
    assert.equal(checkEligibility(text).eligible, true, text);
  }
  // "(Master's or PhD preferred)" hedges which graduate degree, not whether one is needed — Ancestry.
  assert.equal(
    checkEligibility("Currently pursuing an advanced degree (Master's or PhD preferred) in Data Science.").eligible,
    false
  );
});

test("grad degree: phrasings that only look like a graduate requirement", () => {
  for (const text of [
    // AMD's closing slogan, on postings open to undergraduates
    "Whether you’re an undergrad or a PhD student, your contributions matter.",
    // Greenhouse's disability self-identification form
    "Nervous system condition, for example, migraine headaches, Parkinson’s disease, multiple sclerosis (MS)",
    // Barclays' sponsorship boilerplate
    "Unless such individuals are enrolled in or graduate from a program at a US university.",
  ]) {
    assert.equal(checkEligibility(text).eligible, true, text);
  }
  // …but the slogan cannot rescue a posting that requires the PhD outright.
  assert.equal(
    checkEligibility(
      "WHO WE ARE LOOKING FOR: Must be currently pursuing a PhD. Whether you’re an undergrad or a PhD " +
        "student, your contributions matter."
    ).eligible,
    false
  );
  // An "or" between two graduate options is still a graduate requirement — Thomson Reuters.
  assert.equal(
    checkEligibility(
      "Enrolled in or holding an MSc degree in Machine Learning, or currently pursuing a PhD in a relevant field."
    ).eligible,
    false
  );
  // Nor does a class year in front of the graduate degree — Figma.
  assert.equal(checkEligibility("Are a 4th or 5th year senior Ph.D student in AI.").eligible, false);
});

test("grad degree: the title is evidence in both directions", () => {
  const text = "Help us build the next generation of recommendation models.";
  assert.equal(detectEligibilitySignals(text, "Research Scientist Intern (PhD)").graduateOnly, true);
  assert.equal(detectEligibilitySignals(text, "Machine Learning Engineer Intern - Masters").graduateOnly, true);
  // Marvell posts the same description three times, suffixed BS, MS and PhD.
  assert.equal(
    detectEligibilitySignals(
      "Additional compensation may be available for intern PhD candidates.",
      "Physical Design Engineer Intern, BS - Summer 2027"
    ).graduateOnly,
    false
  );
  // A title never makes an unreadable posting ineligible.
  assert.equal(detectEligibilitySignals(null, "Research Scientist Intern (PhD)").graduateOnly, false);
});

test("new-grad postings are still excluded", () => {
  const r = checkEligibility("We are looking for a recent graduate to join the team full-time.");
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "new-grad / post-graduation role");
});

test("an unverifiable description is never treated as disqualified", () => {
  assert.equal(checkEligibility(null).eligible, true);
});

// ---------------------------------------------------------------------------
// Signals vs. verdict (migration 0008). The detection above is unchanged; what
// changed is that its three outcomes are stored separately, so each candidate's
// own circumstances decide which of them disqualify a posting.
// ---------------------------------------------------------------------------

test("detection reports the three signals independently", () => {
  assert.deepEqual(
    detectEligibilitySignals("Applicants must currently possess an active TS/SCI security clearance."),
    { requiresClearance: true, requiresActiveClearance: true, graduateOnly: false, newGradOnly: false }
  );
  assert.deepEqual(
    detectEligibilitySignals("Candidates should be pursuing a graduate degree in a quantitative field."),
    { requiresClearance: false, requiresActiveClearance: false, graduateOnly: true, newGradOnly: false }
  );
});

test("an unreadable description reports no restrictions, never a disqualification", () => {
  // The module is biased toward letting a borderline posting through, and a description that
  // could not be fetched must not invent a restriction the posting never stated.
  assert.deepEqual(detectEligibilitySignals(null), {
    requiresClearance: false,
    requiresActiveClearance: false,
    graduateOnly: false,
    newGradOnly: false,
  });
  assert.equal(isEligibleFor(null).eligible, true);
});

test("the same posting resolves differently for different candidates", () => {
  // This is the point of the split. Under the old single `is_eligible` boolean, whichever
  // candidate's rules ran at sync time decided the answer for everyone who came later.
  const gradOnly = detectEligibilitySignals("Must be enrolled in a PhD program.");
  assert.equal(isEligibleFor(gradOnly, DEFAULT_ELIGIBILITY_PREFERENCES).eligible, false);
  assert.equal(
    isEligibleFor(gradOnly, { ...DEFAULT_ELIGIBILITY_PREFERENCES, academicLevel: "graduate" }).eligible,
    true
  );

  const clearance = detectEligibilitySignals("An active security clearance is required.");
  assert.equal(isEligibleFor(clearance).eligible, false);
  assert.equal(
    isEligibleFor(clearance, { ...DEFAULT_ELIGIBILITY_PREFERENCES, hasClearance: true }).eligible,
    true
  );

  const newGrad = detectEligibilitySignals("Open to recent graduates with 0-2 years experience.");
  assert.equal(isEligibleFor(newGrad).eligible, false);
  assert.equal(
    isEligibleFor(newGrad, { ...DEFAULT_ELIGIBILITY_PREFERENCES, seeking: "new_grad" }).eligible,
    true
  );
});

test("a null signal column means not determined, not restricted", () => {
  // Rows predating migration 0008, and rows whose description was never readable, both store
  // null. Reading that as `true` would silently delete them from every feed.
  assert.equal(isEligibleFor({ requiresClearance: undefined, graduateOnly: undefined }).eligible, true);
  assert.equal(isEligibleFor({}).eligible, true);
});

test("checkEligibility still composes the two halves for callers with no profile", () => {
  assert.equal(checkEligibility("An active security clearance is required.").eligible, false);
  assert.equal(checkEligibility("Open to all undergraduates.").eligible, true);
  assert.equal(checkEligibility(null).eligible, true);
});

test("profileFromRow falls back to the more restrictive reading", () => {
  // A half-filled profile should show too few postings rather than postings the candidate cannot
  // take. Role families are the one exception: an empty list stays empty, because someone who has
  // not chosen a field has not implicitly chosen software.
  const bare = profileFromRow({
    role_families: null,
    requires_us_location: null,
    has_clearance: null,
    academic_level: null,
    seeking: null,
    default_posting_window_days: null,
  });
  assert.deepEqual(bare.roleFamilyIds, []);
  assert.equal(bare.requiresUsLocation, true);
  assert.deepEqual(bare.eligibility, DEFAULT_ELIGIBILITY_PREFERENCES);
  assert.equal(bare.defaultPostingWindowDays, 7);

  assert.deepEqual(profileFromRow(null), DEFAULT_CANDIDATE_PROFILE);

  const grad = profileFromRow({
    role_families: ["mechanical", "supply-chain"],
    requires_us_location: false,
    has_clearance: true,
    academic_level: "graduate",
    seeking: "new_grad",
    default_posting_window_days: 14,
  });
  assert.deepEqual(grad.roleFamilyIds, ["mechanical", "supply-chain"]);
  assert.equal(grad.requiresUsLocation, false);
  assert.deepEqual(grad.eligibility, {
    hasClearance: true,
    canObtainClearance: true,
    academicLevel: "graduate",
    seeking: "new_grad",
  });
  assert.equal(grad.defaultPostingWindowDays, 14);
});

test("an unrecognized stored value falls back rather than being trusted", () => {
  const row = profileFromRow({
    role_families: [],
    requires_us_location: true,
    has_clearance: false,
    academic_level: "postdoc",
    seeking: "sabbatical",
    default_posting_window_days: 45,
  });
  assert.equal(row.eligibility.academicLevel, "undergraduate");
  assert.equal(row.eligibility.seeking, "internship");
  // Clamped into [1, 30] the same way the database column's `check` constraint clamps it, so a
  // stray value can't widen the fixed 30-day recency window past its bound.
  assert.equal(row.defaultPostingWindowDays, 30);
});

test("can_obtain_clearance reads null as yes and false as no", () => {
  // The one preference whose fallback is not the restrictive reading: before migration 0022 the
  // feed showed sponsored-clearance postings to everybody, and null preserves that.
  const row = {
    role_families: [],
    requires_us_location: true,
    has_clearance: false,
    academic_level: "undergraduate",
    seeking: "internship",
    default_posting_window_days: 7,
  };
  assert.equal(profileFromRow({ ...row, can_obtain_clearance: null }).eligibility.canObtainClearance, true);
  assert.equal(profileFromRow(row).eligibility.canObtainClearance, true);
  assert.equal(profileFromRow({ ...row, can_obtain_clearance: false }).eligibility.canObtainClearance, false);
});

test("clearance: explaining why citizenship is required is not an active requirement", () => {
  // Sierra Nevada, verbatim. The sentence before it says "ability to obtain".
  const text =
    "This position requires the ability to obtain and maintain a Secret U.S. Security Clearance. " +
    "U.S. Citizenship status is required as this position needs an active U.S. Security Clearance " +
    "for employment.";
  const signals = detectEligibilitySignals(text);
  assert.equal(signals.requiresClearance, true);
  assert.equal(signals.requiresActiveClearance, false);
});
