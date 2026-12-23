-- Section 11 of docs/design/backstop.md explains each table.

create table workspaces (
  id           uuid primary key default gen_random_uuid(),
  token        text not null unique,
  name         text not null,
  practice     boolean not null default true,
  alert_url    text,
  used_events  integer not null default 0,
  used_bytes   bigint not null default 0,
  last_seen_at timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

create table sources (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces on delete cascade,
  kind             text not null check (kind in ('stripe', 'shopify', 'github', 'custom')),
  name             text not null,
  token            text not null unique,
  secret           text,
  last_good_at     timestamptz,
  bad_signatures   integer not null default 0,
  bad_signature_at timestamptz,
  too_large        integer not null default 0,
  too_large_at     timestamptz,
  created_at       timestamptz not null default now(),
  check (kind = 'custom' or secret is not null)
);
create index on sources (workspace_id);

create table apps (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references workspaces on delete cascade,
  name              text not null,
  url               text,
  signing_secret    text not null,
  colour            text not null default 'canary',
  customers_notice  boolean not null default false,
  practice_mode     text check (practice_mode in ('working', 'failing', 'slow', 'turning_down', 'refusing')),
  practice_until    timestamptz,
  held_at           timestamptz,
  failures_in_a_row integer not null default 0,
  probe_count       integer not null default 0,
  next_probe_at     timestamptz,
  last_accepted_at  timestamptz,
  last_status       integer,
  last_result       text,
  resume_after      timestamptz,
  created_at        timestamptz not null default now(),
  -- A practice app lives inside this site, so its address is never stored.
  check ((practice_mode is null) = (url is not null)),
  -- A held app with no next probe would be held for ever.
  check (held_at is null or next_probe_at is not null)
);
create index on apps (workspace_id);

create table events (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces on delete cascade,
  source_id      uuid not null references sources on delete cascade,
  dedupe_key     text not null,
  type           text not null,
  received_at    timestamptz not null default now(),
  headers        jsonb not null,
  body           bytea not null,
  size           integer not null,
  repeat_count   integer not null default 0,
  customer_name  text,
  customer_email text,
  order_ref      text,
  unique (source_id, dedupe_key)
);
create index on events (workspace_id, received_at desc, id);

create table deliveries (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references events on delete cascade,
  app_id         uuid not null references apps on delete cascade,
  state          text not null default 'waiting' check (state in ('waiting', 'sending', 'accepted', 'needs_you')),
  tries          integer not null default 0,
  delayed        boolean not null default false,
  queued_at      timestamptz not null default now(),
  next_try_at    timestamptz not null default now(),
  next_kind      text not null default 'first' check (next_kind in ('first', 'retry', 'resend')),
  last_tried_at  timestamptz,
  last_failed_at timestamptz,
  last_status    integer,
  last_error     text,
  lease_token    uuid,
  lease_until    timestamptz,
  accepted_at    timestamptz,
  created_at     timestamptz not null default now(),
  unique (event_id, app_id)
);
create index deliveries_open on deliveries (app_id, next_try_at) where state in ('waiting', 'sending');
create index deliveries_needs_you on deliveries (app_id) where state = 'needs_you';
create index deliveries_late on deliveries (app_id, accepted_at) where state = 'accepted';

create table attempts (
  id             uuid primary key default gen_random_uuid(),
  delivery_id    uuid not null references deliveries on delete cascade,
  number         integer not null,
  kind           text not null check (kind in ('first', 'retry', 'probe', 'resend')),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  duration_ms    integer,
  status         integer,
  result         text check (result in ('accepted', 'slow_down', 'turned_down', 'refusing', 'trouble', 'unknown')),
  error          text,
  response_start bytea,
  unique (delivery_id, number)
);

create table alerts (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces on delete cascade,
  app_id         uuid references apps on delete cascade,
  source_id      uuid references sources on delete cascade,
  kind           text not null check (kind in ('held', 'refusing', 'turned_down', 'overdue', 'signatures', 'too_large')),
  last_status    integer,
  opened_at      timestamptz not null default now(),
  closed_at      timestamptz,
  open_sent_at   timestamptz,
  close_sent_at  timestamptz,
  next_send_at   timestamptz not null default now(),
  send_error     text,
  check ((app_id is null) <> (source_id is null))
);
create unique index alerts_one_open_per_app on alerts (app_id, kind) where closed_at is null;
create unique index alerts_one_open_per_source on alerts (source_id, kind) where closed_at is null;
create index on alerts (workspace_id, opened_at desc);

create table inbox_messages (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  text         text not null,
  received_at  timestamptz not null default now()
);
create index on inbox_messages (workspace_id, received_at desc);

create table worker_status (
  only_row       boolean primary key default true check (only_row),
  seen_at        timestamptz not null,
  database_bytes bigint not null default 0
);
