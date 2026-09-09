-- What the *user* still owes an application, as distinct from where the application stands.
--
-- `status` answers "how far along is this?" — applied, oa, interview, offer, rejected. It cannot
-- answer "is anyone waiting on me?", and that turned out to be the question worth asking: a row
-- sitting in 'oa' looks identical whether the assessment invitation is unopened or the assessment
-- was submitted three weeks ago. Two real applications had already gone quiet inside that blind
-- spot (a pymetrics assessment that lapsed after its 3-day window, and half of a two-part Epic
-- request) before anyone noticed, which is what these columns exist to prevent.
--
--   action_needed     - one sentence naming what the user must do ("Complete the pymetrics
--                       games"). NULL means nothing is owed, which is the normal state, so the
--                       column is inert until an email raises something.
--   action_due_at     - the date it is due, when the email states or implies one. NULL means
--                       open-ended, not "due today" — an undated action still shows, it just
--                       can't go overdue.
--   action_raised_at  - when the action was raised, used to order undated actions oldest-first
--                       and to show "asked 5 days ago" on the strip.
--   action_source_ref - the Gmail message id that raised it, mirroring `source_ref`. Lets the
--                       reconcile pass recognise a re-sent reminder as the same action instead
--                       of overwriting a due date the first invitation stated more precisely.
--
-- Cleared by an email that discharges the action (the completion receipt), or by the "Done"
-- button on the Applications page. Deliberately not a separate table: an application owes at
-- most one thing at a time in practice, and a second table would need its own dedupe story
-- against re-sent reminder mail.

alter table applications
  add column action_needed text,
  add column action_due_at date,
  add column action_raised_at timestamptz,
  add column action_source_ref text;

-- Either the whole action is set or none of it is; a due date with nothing to do is meaningless.
alter table applications
  add constraint applications_action_coherent
  check (
    (action_needed is null and action_due_at is null and action_raised_at is null
      and action_source_ref is null)
    or (action_needed is not null and action_raised_at is not null)
  );

-- The Applications page reads only the open ones, and they are a small minority of rows.
create index applications_action_needed_idx
  on applications (action_due_at nulls last, action_raised_at)
  where action_needed is not null;
