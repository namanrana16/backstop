-- When a practice store last had to turn an event away for lack of room, and which limit it was.
-- Section 4 of docs/design/backstop.md: Now must not say "All quiet" meanwhile.
-- Two new columns that may be empty, so the version of the site and worker that is live keeps working.
alter table workspaces add column refused_at timestamptz;
alter table workspaces add column refused_why text check (refused_why in ('store', 'visitor', 'everyone'));
