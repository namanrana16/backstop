-- Saves one event with its deliveries, in one call from the site. The locks on the workspace and
-- on the shared counter then last as long as the work takes here. They never wait for the network,
-- so 100 events at once can't queue behind each other's round trips.
-- Any error undoes all of it. BS001: this practice store is full. BS002: all of them together are.
create function save_event(
  p_workspace uuid, p_source uuid, p_key text, p_type text, p_headers jsonb, p_body bytea,
  p_name text, p_email text, p_order text,
  p_store_events integer, p_store_bytes bigint, p_all_bytes bigint,
  out id uuid, out repeat boolean
) language plpgsql set lock_timeout = '3s' as $$
declare
  bytes integer := length(p_body);
  store workspaces;
begin
  -- "Start over" takes this lock first too.
  select * into store from workspaces w where w.id = p_workspace for no key update;
  if not found then raise exception 'This workspace is gone.'; end if;

  insert into events as e (workspace_id, source_id, dedupe_key, type, headers, body, size, customer_name, customer_email, order_ref)
  values (p_workspace, p_source, p_key, p_type, p_headers, p_body, bytes, p_name, p_email, p_order)
  on conflict (source_id, dedupe_key) do update set repeat_count = e.repeat_count + 1
  -- xmax is 0 only for a row this statement inserted.
  returning e.id, e.xmax <> 0 into save_event.id, save_event.repeat;

  update sources s set last_good_at = now(), bad_signatures = 0 where s.id = p_source;
  if save_event.repeat then return; end if;

  if store.practice and (store.used_events >= p_store_events or store.used_bytes + bytes > p_store_bytes) then
    raise exception 'store full' using errcode = 'BS001';
  end if;
  insert into deliveries (event_id, app_id, delayed)
  select save_event.id, a.id, a.held_at is not null from apps a where a.workspace_id = p_workspace;
  update workspaces w set used_events = used_events + 1, used_bytes = used_bytes + bytes where w.id = p_workspace;

  if store.practice then
    -- Last, because every practice store shares this row.
    insert into worker_status as t (practice_bytes) values (bytes)
    on conflict (only_row) do update set practice_bytes = t.practice_bytes + bytes
      where t.practice_bytes + bytes <= p_all_bytes;
    if not found then raise exception 'all full' using errcode = 'BS002'; end if;
  end if;

  -- A sender that has stopped listening will send it again, so don't keep a copy it wasn't told about.
  if clock_timestamp() - statement_timestamp() > interval '3 seconds' then
    raise exception 'Saving took over 3 seconds.';
  end if;
end;
$$;
