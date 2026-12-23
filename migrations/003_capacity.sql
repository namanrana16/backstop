-- Initialize the shared counter before any new save can change the workspace totals.
-- Receiving the first event must not imply that a worker has started.
lock table workspaces in share row exclusive mode;
alter table worker_status alter column seen_at drop not null;
insert into worker_status (practice_bytes)
select coalesce(sum(used_bytes), 0) from workspaces where practice
on conflict (only_row) do update set practice_bytes = excluded.practice_bytes;

-- The receiver reserves space for new events. Release it in the transaction
-- that empties a store or deletes it, even when the worker is offline.
create function release_practice_bytes() returns trigger language plpgsql as $$
declare
  released bigint := old.used_bytes;
begin
  if tg_op = 'UPDATE' then
    released := released - new.used_bytes;
  end if;
  if old.practice and released > 0 then
    update worker_status set practice_bytes = greatest(0, practice_bytes - released);
  end if;
  return null;
end;
$$;

create trigger release_practice_bytes after delete or update of used_bytes on workspaces
for each row execute function release_practice_bytes();
