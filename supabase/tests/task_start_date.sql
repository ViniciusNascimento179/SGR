-- Pure recurrence checks; no rows are changed and no messages are sent.
do $$
begin
  assert not sgr_private.task_due('weekday','{"starts_on":"2026-12-14"}','2026-12-11'), 'future daily task excluded';
  assert sgr_private.task_due('weekday','{"starts_on":"2026-12-14"}','2026-12-14'), 'first weekday included';
  assert sgr_private.task_due('weekday','{"starts_on":"2026-12-14"}','2026-12-15'), 'next weekday included';
  assert not sgr_private.task_due('weekday','{"starts_on":"2026-12-14"}','2026-12-19'), 'weekend excluded';
  assert not sgr_private.task_due('weekly','{"starts_on":"2026-12-14","weekday":1}','2026-12-07'), 'earlier weekly occurrence excluded';
  assert sgr_private.task_due('weekly','{"starts_on":"2026-12-14","weekday":1}','2026-12-21'), 'later weekly occurrence included';
  assert not sgr_private.task_due('monthly_first','{"starts_on":"2027-01-05","weekday":2}','2026-12-01'), 'earlier monthly occurrence excluded';
  assert sgr_private.task_due('monthly_first','{"starts_on":"2027-01-05","weekday":2}','2027-01-05'), 'first eligible monthly occurrence included';
  assert sgr_private.task_due('quarterly','{"starts_on":"2027-01-31","anchor":"2027-01-31"}','2027-04-30'), 'quarterly short month preserved';
  assert not sgr_private.task_due('once','{"anchor":"2026-12-14"}','2026-12-04'), 'one-off is not added today';
  assert sgr_private.task_due('once','{"anchor":"2026-12-14"}','2026-12-14'), 'one-off only on selected date';
  assert sgr_private.task_due('weekday','{}','2026-12-11'), 'legacy recurring tasks unchanged';
  assert not sgr_private.task_due('weekday','{"starts_on":"invalid"}','2026-12-11'), 'malformed start date isolated';
end;
$$;
select 'Task start-date checks passed.' as result;
