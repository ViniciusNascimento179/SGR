-- Transactional checks only: no network dispatcher or e-mail API is invoked.
begin;
select pg_advisory_xact_lock(hashtext('sgr-email-dispatch'));
do $$
declare uid uuid; recipient text; first_id uuid := gen_random_uuid(); second_id uuid := gen_random_uuid();
  batch jsonb; msg jsonb; result jsonb;
begin
  assert not has_function_privilege('anon','public.sgr_gmail_worker(text,text,text,text,jsonb)','EXECUTE'), 'anonymous worker denied';
  assert not has_function_privilege('authenticated','public.sgr_gmail_worker(text,text,text,text,jsonb)','EXECUTE'), 'user worker denied';
  assert has_function_privilege('service_role','public.sgr_gmail_worker(text,text,text,text,jsonb)','EXECUTE'), 'server worker allowed';
  assert not has_table_privilege('authenticated','sgr_private.email_provider_settings','SELECT'), 'sender settings private';
  assert not has_function_privilege('authenticated','sgr_private.queue_gmail_reminders()','EXECUTE'), 'queue is private';
  select id,email into uid,recipient from auth.users where email_confirmed_at is not null and deleted_at is null limit 1;
  assert uid is not null, 'confirmed recipient available';
  update sgr_private.email_provider_settings set provider='gmail',sender_email='sender@example.invalid',google_subject='subject',google_audience='audience';
  -- Temporarily isolate scheduled activities; all preferences are restored by ROLLBACK.
  update public.sgr_email_preferences set enabled=false;
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  begin
    perform public.sgr_gmail_worker('sender@example.invalid','subject','audience','ping','{}');
    raise exception 'authenticated role was incorrectly allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  begin
    perform public.sgr_gmail_worker('sender@example.invalid','subject','wrong-audience','ping','{}');
    raise exception 'wrong app was incorrectly allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.sgr_gmail_worker('other@example.invalid','subject','audience','ping','{}');
    raise exception 'wrong sender was incorrectly allowed';
  exception when insufficient_privilege then null; end;
  insert into public.sgr_email_deliveries(id,user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label,provider)
    values(first_id,uid,'test',gen_random_uuid(),current_date,now()-interval '1 second','Gmail fixture','12:00','gmail'),
      (second_id,uid,'test',gen_random_uuid(),current_date,now(),'Gmail fixture 2','12:00','gmail');
  batch := public.sgr_gmail_worker('sender@example.invalid','subject','audience','pull','{"quota":0}');
  assert jsonb_array_length(batch->'messages')=0, 'zero quota sends nothing';
  assert (select status='pending' from public.sgr_email_deliveries where id=first_id), 'zero quota does not claim';
  batch := public.sgr_gmail_worker('sender@example.invalid','subject','audience','pull','{"quota":1}');
  assert jsonb_array_length(batch->'messages')=1, 'claim respects quota';
  msg := batch->'messages'->0;
  assert msg->>'to'=recipient, 'destination comes from confirmed SGR registration';
  assert (msg->>'id')::uuid=first_id, 'oldest test claimed first';
  assert position(E'\n\n' in msg->>'body')>0, 'real line breaks in message';
  result := public.sgr_gmail_worker('sender@example.invalid','subject','audience','ack',jsonb_build_object('id',first_id,'lease',msg->>'lease','outcome','accepted'));
  result := public.sgr_gmail_worker('sender@example.invalid','subject','audience','ack',jsonb_build_object('id',first_id,'lease',msg->>'lease','outcome','accepted'));
  assert (select status='accepted' and attempts=1 from public.sgr_email_deliveries where id=first_id), 'duplicate ack stays accepted once';
  batch := public.sgr_gmail_worker('sender@example.invalid','subject','audience','pull','{"quota":1}');
  msg := batch->'messages'->0;
  assert (msg->>'id')::uuid=second_id, 'accepted message is never claimed again';
  result := public.sgr_gmail_worker('sender@example.invalid','subject','audience','ack',jsonb_build_object('id',second_id,'lease',msg->>'lease','outcome','uncertain'));
  assert (select status='failed' and error_code='gmail_uncertain' from public.sgr_email_deliveries where id=second_id), 'ambiguous send is retained';
  batch := public.sgr_gmail_worker('sender@example.invalid','subject','audience','pull','{"quota":100}');
  assert jsonb_array_length(batch->'messages')=0, 'ambiguous sends are never automatically retried';
end;
$$;
rollback;
select 'Gmail permission, recipient, quota and duplicate checks passed; fixtures rolled back.' as result;
