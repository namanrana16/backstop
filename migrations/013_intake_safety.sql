-- The same save_event signature keeps intake available during a rolling deploy.
-- Sources first: an event being saved has written there before it writes to workspaces. The other way round is a deadlock.
lock table sources in access exclusive mode;
lock table workspaces in share row exclusive mode;
alter table sources add column compressed_at timestamptz;
alter table worker_status add column practice_events bigint not null default 0;
insert into worker_status (practice_events)
select coalesce(sum(used_events), 0) from workspaces where practice
on conflict (only_row) do update set practice_events = excluded.practice_events;

-- Return both reservations on reset and expiry. Normal increments are made by save_event below.
create or replace function release_practice_bytes() returns trigger language plpgsql as $$
declare
  released bigint := old.used_bytes;
  removed bigint := old.used_events;
begin
  if tg_op = 'UPDATE' then
    released := released - new.used_bytes;
    removed := removed - new.used_events;
  end if;
  if old.practice and (released > 0 or removed > 0) then
    update worker_status set practice_bytes = greatest(0, practice_bytes - greatest(0, released)),
      practice_events = greatest(0, practice_events - greatest(0, removed));
  end if;
  return null;
end;
$$;

create or replace function save_event(
  p_workspace uuid, p_source uuid, p_key text, p_type text, p_headers jsonb, p_body bytea,
  p_name text, p_email text, p_order text,
  p_store_events integer, p_store_bytes bigint, p_all_bytes bigint,
  out id uuid, out repeat boolean
) language plpgsql set lock_timeout = '3s' as $$
declare
  bytes bigint := length(p_body) + octet_length(p_headers::text)
    + octet_length(concat(p_key, p_type, p_name, p_email, p_order));
  store workspaces;
begin
  -- "Start over" takes this lock first too.
  select * into store from workspaces w where w.id = p_workspace for no key update;
  if not found then raise exception 'This workspace is gone.'; end if;

  insert into events as e (workspace_id, source_id, dedupe_key, type, headers, body, size, customer_name, customer_email, order_ref)
  values (p_workspace, p_source, p_key, p_type, p_headers, p_body, length(p_body), p_name, p_email, p_order)
  on conflict (source_id, dedupe_key) do update set repeat_count = e.repeat_count + 1
    -- A Custom key describes one immutable request. Provider ids remain authoritative.
    where e.body = excluded.body or not exists (select from sources where sources.id = p_source and kind = 'custom')
  -- xmax is 0 only for a row this statement inserted.
  returning e.id, e.xmax <> 0 into save_event.id, save_event.repeat;

  if not found then
    raise exception 'Custom idempotency key reused with a different body' using errcode = 'BS004';
  end if;

  update sources s set last_good_at = now(), bad_signatures = 0 where s.id = p_source;
  if save_event.repeat then return; end if;

  if store.practice and (store.used_events >= p_store_events or store.used_bytes + bytes > p_store_bytes) then
    raise exception 'store full' using errcode = 'BS001';
  end if;
  -- The workspace row alone cannot protect a visitor with two stores.
  if store.practice and store.visitor is not null then
    perform pg_advisory_xact_lock(hashtextextended(store.visitor, 1));
  end if;
  if store.practice and store.visitor is not null and bytes + (
    select sum(w.used_bytes) from workspaces w where w.visitor = store.visitor and w.practice
  ) > 10 * p_store_bytes then
    raise exception 'visitor full' using errcode = 'BS003';
  end if;
  insert into deliveries (event_id, app_id, delayed)
  select save_event.id, a.id, a.held_at is not null from apps a where a.workspace_id = p_workspace and a.removed_at is null;
  update workspaces w set used_events = used_events + 1, used_bytes = used_bytes + bytes where w.id = p_workspace;

  if store.practice then
    -- Last, because every practice store shares this row.
    -- Reserve 4 KiB per event for two deliveries, initial attempts and indexes.
    -- This bounds admission, not actual disk usage. Retries still need headroom.
    insert into worker_status as t (practice_bytes, practice_events) values (bytes, 1)
    on conflict (only_row) do update set practice_bytes = t.practice_bytes + bytes,
      practice_events = t.practice_events + 1
      where t.practice_events < 50000
        and t.practice_bytes + bytes + (t.practice_events + 1) * 4096 <= p_all_bytes;
    if not found then raise exception 'all full' using errcode = 'BS002'; end if;
  end if;

  -- A sender that has stopped listening will send it again, so don't keep a copy it wasn't told about.
  if clock_timestamp() - statement_timestamp() > interval '3 seconds' then
    raise exception 'Saving took over 3 seconds.';
  end if;
end;
$$;
