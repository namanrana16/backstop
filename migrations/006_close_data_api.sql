-- Supabase also offers every table in this schema over HTTP. With row security on and no policies,
-- that shows nothing. The site and the worker connect as the owner, whom it doesn't apply to.
do $$
declare
  name text;
begin
  for name in select tablename from pg_tables where schemaname = current_schema() loop
    execute format('alter table %I enable row level security', name);
  end loop;
end;
$$;
