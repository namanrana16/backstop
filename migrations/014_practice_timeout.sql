alter table apps drop constraint apps_practice_mode_check;
alter table apps add constraint apps_practice_mode_check
  check (practice_mode in ('working', 'failing', 'slow', 'timeout', 'turning_down', 'refusing'));
