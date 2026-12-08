import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupePostings, earliestSeenByIdentity, jobIdentityKey, normalizeUrl } from "./postings.ts";
import type { Posting } from "../types/database.ts";

// Run with: npm test   (node --test --experimental-strip-types)

const posting = (over: Partial<Posting>): Posting =>
  ({
    id: "p1",
    source: "github-feed",
    company: "Palantir",
    external_id: "x",
    title: "Software Engineer, Internship",
    location: null,
    department: null,
    url: "https://jobs.lever.co/palantir/abc",
    posted_at: "2026-08-01T00:00:00Z",
    first_seen_at: "2026-08-01T00:00:00Z",
    last_seen_at: "2026-08-01T00:00:00Z",
    is_active: true,
    pay_range_text: null,
    raw: null,
    created_at: "2026-08-01T00:00:00Z",
    description_text: null,
    is_eligible: true,
    eligibility_checked_at: null,
    ...over,
  }) as Posting;

test("normalizeUrl strips tracking params, hash and trailing slash", () => {
  assert.equal(
    normalizeUrl("https://careers.roblox.com/jobs/8072713?gh_jid=8072713&gh_src=nnh32o631us"),
    "https://careers.roblox.com/jobs/8072713"
  );
  assert.equal(normalizeUrl("https://example.com/jobs/1/#top"), "https://example.com/jobs/1");
});

test("normalizeUrl keeps the /apply segment, so github-feed external_ids stay stable", () => {
  const url = "https://jobs.lever.co/palantir/4d29249a/apply";
  assert.equal(normalizeUrl(url), url);
});

test("jobIdentityKey folds a board's apply page onto the posting itself", () => {
  const canonical = "https://jobs.lever.co/palantir/4d29249a";
  assert.equal(jobIdentityKey(canonical), canonical);
  assert.equal(jobIdentityKey(`${canonical}/apply`), canonical);
  assert.equal(jobIdentityKey(`${canonical}/apply?src=feed`), canonical);
  assert.equal(jobIdentityKey("https://boards.greenhouse.io/acme/jobs/7/application"), "https://boards.greenhouse.io/acme/jobs/7");
});

test("jobIdentityKey leaves a job whose own path ends in something else alone", () => {
  const url = "https://example.com/careers/apply-engineering-intern";
  assert.equal(jobIdentityKey(url), url);
});

test("jobIdentityKey folds Workday's locale segment onto the same requisition", () => {
  const withLocale =
    "https://acxiomllc.wd5.myworkdayjobs.com/en-US/AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482";
  const without =
    "https://acxiomllc.wd5.myworkdayjobs.com/AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482";
  assert.equal(jobIdentityKey(withLocale), without);
  assert.equal(jobIdentityKey(without), without);
  // Any locale, not just en-US — Workday tenants serve fr-CA and zh-CN paths too.
  assert.equal(
    jobIdentityKey("https://acme.wd1.myworkdayjobs.com/fr-CA/careers/job/Toronto/Intern_JR1"),
    "https://acme.wd1.myworkdayjobs.com/careers/job/Toronto/Intern_JR1"
  );
});

test("jobIdentityKey only strips a locale directly after the host", () => {
  // A locale-shaped segment deeper in the path belongs to the job's own URL. Stripping one there
  // would collapse two real postings into one.
  const url = "https://example.com/careers/en-US/jobs/7";
  assert.equal(jobIdentityKey(url), url);
  // And a two-letter-dash-two-letter *host* segment is not a path segment at all.
  assert.equal(jobIdentityKey("https://en-us.example.com/jobs/7"), "https://en-us.example.com/jobs/7");
});

test("dedupePostings collapses a Workday locale URL onto its aggregator twin", () => {
  const deduped = dedupePostings([
    posting({
      id: "feed",
      source: "github-feed",
      url: "https://acxiomllc.wd5.myworkdayjobs.com/AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482",
    }),
    posting({
      id: "direct",
      source: "workday",
      url: "https://acxiomllc.wd5.myworkdayjobs.com/en-US/AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482",
    }),
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, "direct", "the direct Workday row should win over the aggregator");
});

test("dedupePostings keeps separate requisitions with the same title", () => {
  // Acxiom really does post five distinct "Intern - Product Operations" requisitions. Identical
  // titles and locations are not evidence of a duplicate; the requisition id is what decides.
  const base = "https://acxiomllc.wd5.myworkdayjobs.com/en-US/AcxiomUSA/job/RemoteHomebased";
  const deduped = dedupePostings([
    posting({ id: "a", source: "workday", url: `${base}/Intern---Product-Operations_JR014477` }),
    posting({ id: "b", source: "workday", url: `${base}/Intern---Product-Operations_JR014478` }),
    posting({ id: "c", source: "workday", url: `${base}/Intern---Product-Operations_JR014479` }),
  ]);
  assert.equal(deduped.length, 3);
});

test("dedupePostings collapses a feed's apply URL onto the direct-source posting", () => {
  const deduped = dedupePostings([
    posting({ id: "feed", source: "github-feed", url: "https://jobs.lever.co/palantir/4d29249a/apply" }),
    posting({ id: "direct", source: "lever", url: "https://jobs.lever.co/palantir/4d29249a" }),
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, "direct", "the direct-source row should win over the aggregator");
});

test("dedupePostings keeps genuinely different jobs on the same board", () => {
  const deduped = dedupePostings([
    posting({ id: "a", url: "https://jobs.lever.co/palantir/aaa/apply" }),
    posting({ id: "b", url: "https://jobs.lever.co/palantir/bbb" }),
  ]);
  assert.equal(deduped.length, 2);
});

// Every URL below is a real `postings.url` or `applications.job_url`, or where a real vanshb03
// shortlink redirected on 2026-12-07.

test("jobIdentityKey keeps a job id the board carries only in its query string", () => {
  // Stripped to the path, every one of these boards collapsed into a single job: dedupe kept one
  // posting per board, and an application to any one of them hid the rest.
  const distinct = (urls: string[]) =>
    assert.equal(new Set(urls.map(jobIdentityKey)).size, urls.length, urls.join("\n"));
  distinct([
    "https://stripe.com/jobs/search?gh_jid=8333074",
    "https://stripe.com/jobs/search?gh_jid=8186367",
    "https://stripe.com/jobs/search?gh_jid=8241260",
  ]);
  distinct([
    "https://databricks.com/company/careers/open-positions/job?gh_jid=8847738002",
    "https://databricks.com/company/careers/open-positions/job?gh_jid=8787352002",
  ]);
  distinct(["https://www.pinterestcareers.com/jobs/?gh_jid=8214745", "https://www.pinterestcareers.com/jobs/?gh_jid=8138090"]);
  distinct(["https://careers.nintendo.com/?gh_jid=4473550009", "https://careers.nintendo.com/?gh_jid=4469778009"]);
  distinct([
    "https://boards.greenhouse.io/embed/job_app?token=7231006",
    "https://boards.greenhouse.io/embed/job_app?token=8050772",
    "https://boards.greenhouse.io/embed/job_app?token=6866538002",
  ]);
  distinct([
    "https://textron.taleo.net/careersection/textron/jobdetail.ftl?job=346597",
    "https://textron.taleo.net/careersection/textron/jobdetail.ftl?job=342915",
  ]);
  distinct([
    "https://recruiting2.ultipro.com/SHA1012SHRO/JobBoard/bd133796-9230-4370-9ed3-1ee1ae84a55f/OpportunityDetail?opportunityId=6f259ba1-0786-4cbb-a353-c6c6cc3a56df",
    "https://recruiting2.ultipro.com/SHA1012SHRO/JobBoard/bd133796-9230-4370-9ed3-1ee1ae84a55f/OpportunityDetail?opportunityId=57946ef1-ca27-4ef4-b48d-829da2dfd217",
  ]);
  distinct([
    "https://career4.successfactors.com/career?career_ns=job_listing&company=Kiewit&career_job_req_id=183070",
    "https://career4.successfactors.com/career?career_ns=job_listing&company=Kiewit&career_job_req_id=183339",
    // The same req number at another employer on the same host is another job.
    "https://career4.successfactors.com/career?career_ns=job_listing&company=cintasP2&career_job_req_id=183070",
  ]);
  distinct([
    "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=ed4b889e-3beb-433a-9b2c-7258324f6a83&jobId=586110",
    "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=70ecdaa7-b61c-4840-949e-ed4d182ebd6c&jobId=617144",
  ]);
  distinct([
    "https://apply.careers.microsoft.com/careers?query=intern&start=0&location=untied+states&sort_by=relevance&filter_include_remote=1&filter_include_relocation=0&pid=1970393556922922",
    "https://apply.careers.microsoft.com/careers?query=intern&start=0&location=untied+states&sort_by=relevance&filter_include_remote=1&filter_include_relocation=0&pid=1970393556922923",
  ]);
});

test("jobIdentityKey ignores how the query string is spelled, as long as the job id is the same", () => {
  // Param order, name case, and tracking params around the id do not make another job.
  assert.equal(
    jobIdentityKey(
      "https://career4.successfactors.com/careers?career_ns=job_listing&company=colgate&selected_lang=nl-NL&career_job_req_id=169295"
    ),
    jobIdentityKey("https://career4.successfactors.com/careers?company=colgate&career_job_req_id=169295&career_ns=job_listing")
  );
  assert.equal(
    jobIdentityKey("https://recruiting.ultipro.com/X/JobBoard/Y/OpportunityDetail?opportunityid=57946ef1-ca27-4ef4-b48d-829da2dfd217"),
    jobIdentityKey("https://recruiting.ultipro.com/X/JobBoard/Y/OpportunityDetail?opportunityId=57946ef1-ca27-4ef4-b48d-829da2dfd217")
  );
  // One board names the id twice, another once; the Greenhouse embed adds its board name.
  assert.equal(
    jobIdentityKey("https://www.d2l.com/careers/jobs/?job_id=8289767&gh_jid=8289767"),
    jobIdentityKey("https://www.d2l.com/careers/jobs/?gh_jid=8289767")
  );
  assert.equal(
    jobIdentityKey("https://boards.greenhouse.io/embed/job_app?for=gemini&token=8214272&gh_jid=8214272"),
    jobIdentityKey("https://boards.greenhouse.io/embed/job_app?token=8214272")
  );
});

test("jobIdentityKey drops a query-string id the path already carries", () => {
  // The Greenhouse adapter's absolute_url repeats the id as gh_jid; the feeds link the bare path.
  assert.equal(
    jobIdentityKey("https://job-boards.greenhouse.io/celonis/jobs/8208057003?gh_jid=8208057003"),
    "https://job-boards.greenhouse.io/celonis/jobs/8208057003"
  );
  assert.equal(jobIdentityKey("https://careers.roblox.com/jobs/8386080?gh_jid=8386080"), "https://careers.roblox.com/jobs/8386080");
  assert.equal(
    jobIdentityKey("https://boards.greenhouse.io/robinhood/jobs/8421830?t=gh_src=&gh_jid=8421830"),
    "https://boards.greenhouse.io/robinhood/jobs/8421830"
  );
  // A UUID counts as one token even though it contains hyphens.
  const shopify =
    "https://www.shopify.com/careers/software-engineering-internships-winter-2027_404bb82e-37f3-4a78-b0f3-12923a7c4856";
  assert.equal(jobIdentityKey(`${shopify}?ashby_jid=404bb82e-37f3-4a78-b0f3-12923a7c4856`), shopify);
});

test("jobIdentityKey still strips tracking and display params", () => {
  const cases: [string, string][] = [
    ["https://careers.roblox.com/jobs/8072713?gh_jid=8072713&gh_src=nnh32o631us", "https://careers.roblox.com/jobs/8072713"],
    ["https://careers-gdms.icims.com/jobs/75346/job?mobile=true&needsRedirect=false", "https://careers-gdms.icims.com/jobs/75346/job"],
    [
      "https://careers-pgworks.icims.com/jobs/2160/job?in_iframe=1&mobile=true&needsRedirect=false",
      "https://careers-pgworks.icims.com/jobs/2160/job",
    ],
    ["https://careers.lutron.com/jobs/5653?icims=1&lang=en-us", "https://careers.lutron.com/jobs/5653"],
    ["https://jobs.jobvite.com/tylertech/job/oAVOAfwD?nl=1&nl=1&fr=false", "https://jobs.jobvite.com/tylertech/job/oAVOAfwD"],
    [
      "https://jobs.smartrecruiters.com/BoschGroup/744000160208440-motorsport-software-and-data-analytics-graduate-intern-?oga=true",
      "https://jobs.smartrecruiters.com/BoschGroup/744000160208440-motorsport-software-and-data-analytics-graduate-intern-",
    ],
    [
      "https://jobs.ashbyhq.com/kira/9d275e39-e62b-4ee6-9625-97a3ca6b88fe/application?embed=true",
      "https://jobs.ashbyhq.com/kira/9d275e39-e62b-4ee6-9625-97a3ca6b88fe",
    ],
    [
      "https://jobs.l3harris.com/job/Tulsa-Image-Processing-Engineer-Intern-OK-74115/1442671200/?ats=successfactors",
      "https://jobs.l3harris.com/job/Tulsa-Image-Processing-Engineer-Intern-OK-74115/1442671200",
    ],
    ["https://www.tesla.com/careers/search/job/244845?source=Indeed&source=Indeed&tags=organicjob", "https://www.tesla.com/careers/search/job/244845"],
    ["https://higher.gs.com/roles/171548?type=students", "https://higher.gs.com/roles/171548"],
  ];
  for (const [url, key] of cases) assert.equal(jobIdentityKey(url), key, url);
});

test("jobIdentityKey keeps a param that only scopes or only names a job elsewhere from splitting a page", () => {
  // `cid` only scopes a job id (ADP's company id); with no id beside it, it is noise.
  assert.equal(jobIdentityKey("https://example.com/jobs/123?cid=newsletter"), "https://example.com/jobs/123");
  // And `token` is only a job id on Greenhouse.
  assert.equal(jobIdentityKey("https://example.com/jobs/123?token=abc"), "https://example.com/jobs/123");
});

test("jobIdentityKey folds iCIMS's page shapes onto the requisition number", () => {
  // One requisition, two shapes: where the vanshb03 shortlink go.vansh.nyc/1TX lands, and the URL
  // another feed row carries for the same job.
  const landing = "https://careersus-shure.icims.com/jobs/4966/artificial-intelligence-%28ai%29-engineering-intern/job";
  const elsewhere = "https://careersus-shure.icims.com/jobs/4966/job?mobile=true&needsRedirect=false";
  assert.equal(jobIdentityKey(landing), "https://careersus-shure.icims.com/jobs/4966/job");
  assert.equal(jobIdentityKey(elsewhere), jobIdentityKey(landing));
  assert.equal(jobIdentityKey("https://careers-pgworks.icims.com/jobs/1990/login"), "https://careers-pgworks.icims.com/jobs/1990/job");
  // Neighbouring requisitions stay apart.
  assert.notEqual(jobIdentityKey("https://careersus-shure.icims.com/jobs/4982/data-engineering-intern/job"), jobIdentityKey(landing));
  // iCIMS-shaped paths on an employer's own domain are left alone.
  assert.equal(jobIdentityKey("https://careers.garmin.com/jobs/19848?icims=1"), "https://careers.garmin.com/jobs/19848");
});

test("dedupePostings no longer merges a board's query-addressed jobs into one", () => {
  const deduped = dedupePostings([
    posting({ id: "a", source: "greenhouse", url: "https://stripe.com/jobs/search?gh_jid=8333074" }),
    posting({ id: "b", source: "greenhouse", url: "https://stripe.com/jobs/search?gh_jid=8186367" }),
    posting({ id: "c", source: "github-feed", url: "https://stripe.com/jobs/search?gh_jid=8186367&gh_src=abc" }),
  ]);
  assert.deepEqual(deduped.map((p) => p.id).sort(), ["a", "b"]);
});

test("earliestSeenByIdentity keeps the earliest sighting of each job across its rows", () => {
  const earliest = earliestSeenByIdentity([
    { url: "https://careersus-shure.icims.com/jobs/4966/job?mobile=true", first_seen_at: "2026-11-20T00:00:00Z" },
    {
      url: "https://careersus-shure.icims.com/jobs/4966/artificial-intelligence-%28ai%29-engineering-intern/job",
      first_seen_at: "2026-12-07T10:00:00Z",
    },
    { url: "https://careersus-shure.icims.com/jobs/4982/job", first_seen_at: "2026-12-07T10:00:00Z" },
  ]);
  assert.equal(earliest.get("https://careersus-shure.icims.com/jobs/4966/job"), Date.parse("2026-11-20T00:00:00Z"));
  assert.equal(earliest.get("https://careersus-shure.icims.com/jobs/4982/job"), Date.parse("2026-12-07T10:00:00Z"));
});
