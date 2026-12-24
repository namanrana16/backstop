-- What an open alert needs to know to speak up again. Section 5.4 of docs/design/backstop.md.
alter table alerts
  -- The count in the latest message, lowered when the count falls. Null before the first message.
  add column told_count integer,
  -- When the message that is failing now first failed. Null when none is.
  add column first_failed_at timestamptz;

-- Alerts from before this. Without these lines every old message would look new and go out again.
update alerts set first_failed_at = coalesce(closed_at, opened_at) where send_error is not null;
update alerts al set told_count = greatest(1, case kind
    when 'turned_down' then (select count(*) from deliveries d where d.app_id = al.app_id and d.state = 'needs_you' and d.accepted_at is null)
    when 'signatures' then (select bad_signatures from sources s where s.id = al.source_id)
    when 'too_large' then (select too_large from sources s where s.id = al.source_id)
    else (select count(*) from deliveries d where d.app_id = al.app_id and d.state in ('waiting', 'sending')) end)
where closed_at is null and open_sent_at is not null;
