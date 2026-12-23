-- Older workers could have closed an alert on requeue or left one awaiting a sweep.
update alerts al set closed_at = now()
where kind = 'turned_down' and closed_at is null and not exists (
  select from deliveries d where d.app_id = al.app_id and d.unresolved_rejection
);
insert into alerts (workspace_id, app_id, kind)
select a.workspace_id, a.id, 'turned_down' from apps a
where exists (select from deliveries d where d.app_id = a.id and d.unresolved_rejection)
on conflict (app_id, kind) where closed_at is null do nothing;
