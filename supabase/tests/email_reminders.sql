-- Integration checks. All test records are rolled back; no email is sent.
begin;
do $$
declare owner_id uuid; task_id uuid := gen_random_uuid(); pending_id uuid := gen_random_uuid();
  clock timestamptz := date_trunc('minute',now())+interval '1 minute';
  local_day date; local_time text; count_rows int; accepted_id uuid;
begin
  assert sgr_private.start_time('08:10–09:00')=time '08:10', 'range start';
  assert sgr_private.start_time('00:00')=time '00:00', 'midnight';
  assert sgr_private.start_time('8h10 – 9h00')=time '08:10', 'legacy range';
  assert sgr_private.start_time('Manhã') is null, 'legacy description ignored';
  assert sgr_private.start_time('30 min · flexível') is null, 'duration ignored';
  assert sgr_private.start_time('24:00') is null, 'invalid hour';
  assert sgr_private.start_time('10:61') is null, 'invalid minute';
  assert sgr_private.task_due('weekday','{}','2026-12-03'), 'weekday';
  assert not sgr_private.task_due('weekday','{}','2026-12-05'), 'weekend';
  assert sgr_private.task_due('weekly','{"weekday":4}','2026-12-03'), 'weekly';
  assert sgr_private.task_due('monthly_first','{"weekday":2}','2026-12-01'), 'first Tuesday';
  assert not sgr_private.task_due('monthly_first','{"weekday":2}','2026-12-08'), 'second Tuesday';
  assert sgr_private.task_due('quarterly','{"anchor":"2026-01-31"}','2026-04-30'), 'short month';
  assert sgr_private.task_due('quarterly','{"anchor":"2027-11-30"}','2028-02-29'), 'leap year';
  assert not sgr_private.task_due('once','{"anchor":"invalid"}','2026-12-03'), 'malformed schedule isolated';
  assert sgr_private.task_title('x','{"huddle":true}','2026-12-04')='Conduzir Safety Huddle', 'Friday huddle';
  assert sgr_private.task_title('x','{"study":true}','2026-12-03')='Estudar ONA', 'study alternation';
  assert (timestamp '2026-12-03 10:00' at time zone 'America/Sao_Paulo')=timestamptz '2026-12-03 13:00Z', 'Brazil timezone';
  assert not has_table_privilege('anon','public.sgr_email_preferences','SELECT'), 'preferences are private';
  assert not has_table_privilege('authenticated','public.sgr_email_deliveries','INSERT'), 'client cannot inject deliveries';
  assert not has_function_privilege('authenticated','sgr_private.dispatch_email_reminders()','EXECUTE'), 'dispatcher is private';
  assert not has_function_privilege('anon','public.sgr_email_status()','EXECUTE'), 'anonymous status denied';
  assert has_function_privilege('authenticated','public.sgr_email_status()','EXECUTE'), 'authenticated status allowed';

  select id into owner_id from auth.users where email_confirmed_at is not null and deleted_at is null limit 1;
  assert owner_id is not null, 'confirmed account for transactional fixture';
  local_day := (clock at time zone 'America/Sao_Paulo')::date;
  local_time := to_char(clock at time zone 'America/Sao_Paulo','HH24:MI');
  insert into public.sgr_email_preferences(user_id,enabled) values(owner_id,true)
    on conflict(user_id) do update set enabled=true;
  insert into public.sgr_tasks(id,user_id,title,recurrence,schedule)
    values(task_id,owner_id,'Transactional email fixture','once',jsonb_build_object('anchor',local_day,'time',local_time));
  select count(*) into count_rows from sgr_private.email_candidates(clock) where source_id=task_id;
  assert count_rows=1, 'due task is selected';
  select count(*) into count_rows from sgr_private.email_candidates(clock-interval '1 second') where source_id=task_id;
  assert count_rows=0, 'not before start';
  insert into public.sgr_daily(user_id,day,task_key,title,completed) values(owner_id,local_day,task_id::text,'Fixture',true);
  assert not exists(select 1 from sgr_private.email_candidates(clock) where source_id=task_id), 'completed task excluded';
  update public.sgr_daily set completed=false where user_id=owner_id and task_key=task_id::text;
  update public.sgr_tasks set active=false where id=task_id;
  assert not exists(select 1 from sgr_private.email_candidates(clock) where source_id=task_id), 'paused task excluded';
  update public.sgr_tasks set active=true,schedule=schedule||'{"time":""}'::jsonb where id=task_id;
  assert not exists(select 1 from sgr_private.email_candidates(clock) where source_id=task_id), 'no time excluded';
  insert into public.sgr_pending(id,user_id,title,due_date,due_time)
    values(pending_id,owner_id,'Transactional pending fixture',local_day,local_time);
  assert exists(select 1 from sgr_private.email_candidates(clock) where source_id=pending_id), 'pending deadline selected';
  update public.sgr_pending set status='done' where id=pending_id;
  assert not exists(select 1 from sgr_private.email_candidates(clock) where source_id=pending_id), 'completed pending excluded';

  -- Verify duplicate prevention without calling the network dispatcher.
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label)
    values(owner_id,'task',task_id,local_day,clock,'Fixture',local_time) on conflict do nothing;
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label)
    values(owner_id,'task',task_id,local_day,clock,'Fixture',local_time) on conflict do nothing;
  assert (select count(*) from public.sgr_email_deliveries where source_id=task_id)=1, 'duplicate occurrence prevented';
end;
$$;
rollback;
select 'All reminder checks passed; test records rolled back.' as result;
