-- When a practice store last sent its 100 events. Section 7 of docs/design/backstop.md.
-- A new column that may be empty, so the version of the site and worker that is live keeps working.
alter table workspaces add column burst_at timestamptz;
