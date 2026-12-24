-- "I've handled this": a delivery Riya dealt with herself. Section 5.5 of docs/design/backstop.md.
-- Only allows more than before, so the version of the site and worker that is live keeps working.
alter table deliveries
  drop constraint deliveries_state_check,
  add constraint deliveries_state_check check (state in ('waiting', 'sending', 'accepted', 'needs_you', 'dismissed')),
  add column dismissed_at timestamptz;
