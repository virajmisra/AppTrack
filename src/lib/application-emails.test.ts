import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseConfirmationEmail,
  parseEmailClassification,
  classificationToParsed,
  type RawEmail,
} from "./application-emails.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Fixtures are real application-confirmation emails from testing (subject + sender verbatim,
// bodies trimmed to the relevant sentences). They exist to catch regressions in the heuristic
// parser — company/role extraction off free-text email is never going to be perfect, so the
// reconcile pipeline queues low-confidence parses for a one-click confirm rather than trusting
// them. "company" here is the parser's raw guess; reconcile.ts resolves it against
// target-companies.json (so "Company23" -> "Company23").

const email = (over: Partial<RawEmail>): RawEmail => ({
  id: "x",
  from: "noreply@example.com",
  subject: "",
  bodyText: "",
  date: "2026-08-20T12:00:00Z",
  ...over,
});

test("Workday: role in body, company from sender slug", () => {
  const r = parseConfirmationEmail(
    email({
      from: "company3@myworkday.com",
      subject: "You've applied to a position at Company3 - AI/ML Engineer Intern",
      bodyText:
        "Dear <NAME>, We have received your application for the position of AI/ML Engineer Intern and are currently reviewing your experience.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company3");
  assert.equal(r.roleTitle, "AI/ML Engineer Intern");
  assert.equal(r.status, "applied");
  assert.equal(r.confidence, "high");
});

test("Workday: 'role:' phrasing, trailing location trimmed off the title", () => {
  const r = parseConfirmationEmail(
    email({
      from: "company12@myworkday.com",
      subject: "Thank you for your application!",
      bodyText:
        "Thank you for your interest in joining Company12! We have received your application for the role: Data Engineering Intern, Summer 2027 – St. Louis, MO, US . At Company12, our people open new doors.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company12");
  assert.equal(r.roleTitle, "Data Engineering Intern, Summer 2027");
});

test("company-hosted sender: name from '…position … at Company20'", () => {
  const r = parseConfirmationEmail(
    email({
      from: "myworkday@company20.com",
      subject: "Thank You for Your Application!",
      bodyText:
        "Hi <NAME>, Thank you for your interest in the Tech & Data Program Summer 2027 - Software Engineer Intern (Columbus) position here at Company20.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company20");
});

test("Greenhouse: 'applying to X' as the only signal (X really is the company)", () => {
  const r = parseConfirmationEmail(
    email({
      from: "no-reply@us.greenhouse-mail.io",
      subject: "Thank you for applying to Company7",
      bodyText: "<NAME>, Thanks for applying to Company7. Your application has been received.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company7");
});

test("subject is 'applying to <Role>' not a company — prefer the 'opportunities with' company", () => {
  const r = parseConfirmationEmail(
    email({
      from: "careers@recruitment.company2.com",
      subject:
        "Thank you for applying to Campus Undergraduate Summer Internship Program - 2027 Software Engineer, Enterprise Technology Services- Sunrise, FL - 26011015",
      bodyText:
        "Thank you for exploring new career opportunities with Company2! Your application for the position of Campus Undergraduate Summer Internship Program - 2027 Software Engineer, Enterprise Technology Services has been received.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company2");
  assert.match(r.roleTitle, /Campus Undergraduate/);
});

test("'apply to <Company> and the <Role> role' — role must not swallow the company", () => {
  const r = parseConfirmationEmail(
    email({
      from: "no-reply@company17.com",
      subject: "Thanks for applying to Company17!",
      bodyText:
        "Thank you for taking the time to apply to Company17 and the Software Engineering Intern (Edge) – Summer 2027 role.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company17");
  assert.match(r.roleTitle, /^Software Engineering Intern/);
});

test("subject 'Thank you for applying to <Company>!' does not become the role", () => {
  const r = parseConfirmationEmail(
    email({
      from: "company13@myworkday.com",
      subject: "Thanks for your application to Company13",
      bodyText:
        "Dear <NAME>, Thank you for applying to Company13! We appreciate your interest in joining our team.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company13");
  assert.equal(r.roleTitle, "Role unspecified in confirmation email");
});

test("subject capitalisation + 'a role with' phrasing", () => {
  const r = parseConfirmationEmail(
    email({
      from: "noreply@applytojob.com",
      subject: "Thank You for Applying with Company15",
      bodyText:
        "Hello <NAME>, Thank you for applying for a role with Company15. If your skills are a match we will contact you shortly.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company15");
});

test("req number stripped from role", () => {
  const r = parseConfirmationEmail(
    email({
      from: "notification@talentacquisition.company1.com",
      subject: "Company1 Application Received - Thank you!",
      bodyText:
        "Dear <NAME>, Thank you for applying for the 2027 Business Technology Solutions Intern - Data & Software Engineering (Undergraduate)-R00147803 position at Company1.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company1");
  assert.equal(
    r.roleTitle,
    "2027 Business Technology Solutions Intern - Data & Software Engineering (Undergraduate)"
  );
});

test("rejection language sets status", () => {
  const r = parseConfirmationEmail(
    email({
      from: "no-reply@us.greenhouse-mail.io",
      subject: "Update on your application to Acme",
      bodyText:
        "Thank you for applying to Acme. After careful review we have decided to move forward with other candidates.",
    })
  );
  assert.ok(r);
  assert.equal(r.status, "rejected");
});

for (const spam of [
  email({
    from: "express@b.express.com",
    subject: "$5 Express Cash | BOGO 50% off the jeans everyone's wearing",
    bodyText: "Find your favorite fit. Shop Now.",
  }),
  email({
    from: "no-reply@leetcode.com",
    subject: "LeetCode Weekly Digest",
    bodyText: "Our Back-to-School promotion is on, 60% off premium.",
  }),
  email({
    from: "contact@autoapplymax.com",
    subject: "<NAME>, your 2 free AI credits are still here",
    bodyText: "We saved your spot. Your 2 free AI credits are still untouched.",
  }),
]) {
  test(`ignores non-application mail: ${spam.subject.slice(0, 30)}`, () => {
    assert.equal(parseConfirmationEmail(spam), null);
  });
}

test("Workday: 'we can't move forward' reads as a rejection, not an application", () => {
  const r = parseConfirmationEmail(
    email({
      from: "company18@myworkday.com",
      subject:
        "An update on your Company18 job application for R-2026-71386 Spring 2027 Software Engineering Internships",
      bodyText:
        "Hello <NAME>, Thank you for your interest in the R-2026-71386 Spring 2027 Software Engineering Internships position and a career at Company18! Unfortunately, we can't move forward with your application as you don't currently meet the minimum qualifications for this role. You're encouraged to search and apply for other available positions that align with your qualifications and experience.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company18");
  assert.equal(r.status, "rejected");
  // The subject's leading requisition id must not take the title down with it.
  assert.equal(r.roleTitle, "Spring 2027 Software Engineering Internships");
});

test("iCIMS: a spelled-out company name is not mistaken for the role title", () => {
  const r = parseConfirmationEmail(
    email({
      from: "company11+autoreply@talent.icims.com",
      subject: "Thank you for applying to Company11!",
      bodyText:
        "Dear <NAME>, Thank you for applying to the Company11. We appreciate your time and interest in joining our team! Our Talent Acquisition team will review your application.",
    })
  );
  assert.ok(r);
  assert.equal(r.company, "Company11");
  assert.equal(r.roleTitle, "Role unspecified in confirmation email");
  assert.equal(r.confidence, "low");
});

test("a leading 'role of' / 'position' is trimmed off the extracted title", () => {
  const company14 = parseConfirmationEmail(
    email({
      from: "RecruitingCoordinator@company14.com",
      subject: "Thank you for your application",
      bodyText:
        "Dear <NAME>, Thank you for applying for the role of Software Intern - Summer 2027 - 253299! We are in the process of reviewing your application. Sincerely, Company14 Family of Brands Recruiting Team",
    })
  );
  assert.ok(company14);
  assert.equal(company14.roleTitle, "Software Intern - Summer 2027");

  const company10 = parseConfirmationEmail(
    email({
      from: "notifications@company10.com",
      subject: "Successfully submitted application for <NAME>",
      bodyText:
        "Hello <NAME>, We have received your application for position 2027 Intern - Product Engineering (123544). We are currently reviewing it. Best Regards, Company10 Talent Team",
    })
  );
  assert.ok(company10);
  assert.equal(company10.roleTitle, "2027 Intern");
});

// --- Session-supplied classifications -------------------------------------------------------
//
// The app has no Gmail credentials, so a Claude session has already read every one of these
// emails before the reconcile endpoint sees it. When it says what an email means, that reading
// is used and the heuristics above are skipped. These tests pin the adapter and its validation,
// not the reading itself.

test("a session classification is used verbatim, heuristics skipped", () => {
  const raw = email({
    id: "m1",
    from: "company18@myworkday.com",
    subject: "An update on your Company18 job application",
    bodyText: "Unfortunately, we can't move forward with your application.",
    date: "2026-09-01T16:03:58Z",
  });
  const classification = parseEmailClassification({
    isApplicationEmail: true,
    company: "Company18",
    roleTitle: "Spring 2027 Software Engineering Internships",
    status: "rejected",
    confidence: "high",
  });
  assert.ok(classification);
  const parsed = classificationToParsed(raw, classification);
  assert.ok(parsed);
  assert.equal(parsed.company, "Company18");
  assert.equal(parsed.roleTitle, "Spring 2027 Software Engineering Internships");
  assert.equal(parsed.status, "rejected");
  assert.equal(parsed.confidence, "high");
  assert.equal(parsed.appliedOn, "2026-09-01");
});

test("classification: a non-application email is dropped, as a null parse would be", () => {
  const classification = parseEmailClassification({
    isApplicationEmail: false,
    company: "Handshake",
    roleTitle: null,
    status: "applied",
    confidence: "low",
  });
  assert.ok(classification);
  assert.equal(classificationToParsed(email({ id: "m2" }), classification), null);
});

test("classification: a missing role title forces the row into the review queue", () => {
  const classification = parseEmailClassification({
    isApplicationEmail: true,
    company: "Company11",
    roleTitle: null,
    status: "applied",
    // Even asserted high, an unnamed role can't be auto-confirmed — there's nothing to confirm.
    confidence: "high",
  });
  assert.ok(classification);
  const parsed = classificationToParsed(email({ id: "m3" }), classification);
  assert.ok(parsed);
  assert.equal(parsed.roleTitle, "Role unspecified in confirmation email");
  assert.equal(parsed.confidence, "low");
});

test("classification: no company means no row to file", () => {
  const classification = parseEmailClassification({
    isApplicationEmail: true,
    company: null,
    roleTitle: "Software Engineer Intern",
    status: "applied",
    confidence: "low",
  });
  assert.ok(classification);
  assert.equal(classificationToParsed(email({ id: "m4" }), classification), null);
});

test("classification: a malformed or unknown-status payload is rejected, not coerced", () => {
  assert.equal(parseEmailClassification(null), null);
  assert.equal(parseEmailClassification({ isApplicationEmail: true }), null);
  assert.equal(
    parseEmailClassification({ isApplicationEmail: true, status: "ghosted", confidence: "high" }),
    null
  );
  assert.equal(
    parseEmailClassification({ isApplicationEmail: true, status: "applied", confidence: "maybe" }),
    null
  );
});
