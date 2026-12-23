-- One snapshot per app. New failures invalidate all previously rendered bulk actions.
alter table apps add column rejection_version bigint not null default 0;
alter table deliveries
  add column generation integer not null default 0,
  add column unresolved_rejection boolean not null default false;

update deliveries d set unresolved_rejection = true
where d.accepted_at is null and (d.state = 'needs_you' or exists (
  select 1 from attempts t where t.delivery_id = d.id and t.result = 'turned_down'
));

create index deliveries_unresolved on deliveries (app_id) where unresolved_rejection;
