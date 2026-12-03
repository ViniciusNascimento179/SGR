-- Provider credentials are supplied separately in Vault; never commit them.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create schema if not exists sgr_private;
revoke all on schema sgr_private from public, anon, authenticated;
alter default privileges in schema sgr_private revoke execute on functions from public;
revoke all on net.http_request_queue, net._http_response from anon, authenticated;

create table public.sgr_email_preferences (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  enabled_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.sgr_email_preferences enable row level security;
revoke all on public.sgr_email_preferences from public, anon, authenticated;
grant select, insert, update on public.sgr_email_preferences to authenticated;
create policy owner_only on public.sgr_email_preferences for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function sgr_private.stamp_email_preferences() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.enabled_at := now();
  elsif new.enabled and not old.enabled then
    new.enabled_at := now();
  else
    new.enabled_at := old.enabled_at;
  end if;
  return new;
end;
$$;
create trigger stamp_email_preferences before insert or update on public.sgr_email_preferences
  for each row execute function sgr_private.stamp_email_preferences();

create table public.sgr_email_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_kind text not null check (source_kind in ('task', 'pending', 'test')),
  source_id uuid not null,
  occurrence_day date not null,
  scheduled_at timestamptz not null,
  task_title text not null,
  time_label text not null,
  status text not null default 'pending' check (status in ('pending','sending','accepted','failed','skipped')),
  attempts integer not null default 0,
  request_id bigint,
  attempted_at timestamptz,
  accepted_at timestamptz,
  error_code text,
  payload jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, source_kind, source_id, occurrence_day)
);
alter table public.sgr_email_deliveries enable row level security;
revoke all on public.sgr_email_deliveries from public, anon, authenticated;
grant select on public.sgr_email_deliveries to authenticated;
create policy owner_read on public.sgr_email_deliveries for select to authenticated
  using ((select auth.uid()) = user_id);
create index sgr_email_delivery_user_time on public.sgr_email_deliveries(user_id, created_at desc);
create index sgr_email_delivery_queue on public.sgr_email_deliveries(status, scheduled_at)
  where status in ('pending','sending');

create function sgr_private.start_time(label text) returns time
language plpgsql immutable set search_path = '' as $$
declare parts text[];
begin
  parts := regexp_match(coalesce(label,''), '^\s*([0-9]{1,2})[:h]([0-9]{2})(\s*[–—-]\s*[0-9]{1,2}[:h][0-9]{2})?\s*$');
  if parts is null or parts[1]::int > 23 or parts[2]::int > 59 then return null; end if;
  return make_time(parts[1]::int, parts[2]::int, 0);
end;
$$;

create function sgr_private.task_due(recurrence text, schedule jsonb, d date) returns boolean
language plpgsql immutable set search_path = '' as $$
declare anchor date; months integer; weekday integer := extract(dow from d)::int;
begin
  case recurrence
    when 'weekday' then return weekday between 1 and 5;
    when 'weekly' then return weekday = (schedule->>'weekday')::int;
    when 'monthly_first' then return weekday = (schedule->>'weekday')::int and extract(day from d) <= 7;
    when 'once' then return d = (schedule->>'anchor')::date;
    when 'quarterly' then
      anchor := (schedule->>'anchor')::date;
      if anchor is null or d < anchor then return false; end if;
      months := (extract(year from d)-extract(year from anchor))::int*12 + (extract(month from d)-extract(month from anchor))::int;
      return months % 3 = 0 and extract(day from d) = least(extract(day from anchor), extract(day from (date_trunc('month',d) + interval '1 month - 1 day')));
    else return false;
  end case;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
  return false;
end;
$$;

create function sgr_private.task_title(title text, schedule jsonb, d date) returns text
language plpgsql immutable set search_path = '' as $$
declare n integer; k integer;
begin
  if schedule->>'huddle' = 'true' then
    return case when extract(dow from d) in (1,5) then 'Conduzir' else 'Participar do' end || ' Safety Huddle';
  end if;
  if schedule->>'study' = 'true' then
    n := d - date '2026-11-30';
    k := floor(n::numeric/7)::int*5 + least(((n%7)+7)%7,5);
    return 'Estudar ' || case when k%2 = 0 then 'JCI' else 'ONA' end;
  end if;
  return title;
end;
$$;

-- All dates and times have the same America/Sao_Paulo semantics as the UI.
create function sgr_private.email_candidates(at_time timestamptz)
returns table(user_id uuid, source_kind text, source_id uuid, occurrence_day date,
  scheduled_at timestamptz, task_title text, time_label text)
language sql stable set search_path = '' as $$
  with days as (
    select distinct (at_time at time zone 'America/Sao_Paulo')::date as d
    union select ((at_time-interval '5 minutes') at time zone 'America/Sao_Paulo')::date
  ), candidates as (
    select t.user_id, 'task'::text as source_kind, t.id as source_id, days.d,
      (days.d + sgr_private.start_time(t.schedule->>'time')) at time zone 'America/Sao_Paulo' as due_at,
      sgr_private.task_title(t.title,t.schedule,days.d) as title, t.schedule->>'time' as time_label
    from public.sgr_tasks t cross join days
    where t.active and sgr_private.task_due(t.recurrence,t.schedule,days.d)
      and not exists (select 1 from public.sgr_daily l where l.user_id=t.user_id and l.task_key=t.id::text and l.day=days.d and l.completed)
    union all
    select p.user_id, 'pending', p.id, p.due_date,
      (p.due_date+sgr_private.start_time(p.due_time)) at time zone 'America/Sao_Paulo', p.title, p.due_time
    from public.sgr_pending p where p.status <> 'done'
  )
  select c.user_id, c.source_kind, c.source_id, c.d, c.due_at, c.title, c.time_label
  from candidates c
  join public.sgr_email_preferences pref on pref.user_id=c.user_id and pref.enabled
  join auth.users u on u.id=c.user_id and u.email_confirmed_at is not null and u.deleted_at is null
  where c.due_at between at_time-interval '5 minutes' and at_time
    and c.due_at >= pref.enabled_at and coalesce(u.email,'') <> '';
$$;

-- Only returns the caller's destination and a boolean; no secret is exposed.
create function sgr_private.email_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); destination text; confirmed boolean; configured boolean;
begin
  if uid is null then raise exception 'Entre novamente para configurar os avisos.'; end if;
  select email, email_confirmed_at is not null into destination, confirmed from auth.users where id=uid;
  select count(*)=2 into configured from vault.decrypted_secrets
    where name in ('sgr_resend_api_key','sgr_email_from') and length(trim(decrypted_secret)) > 0;
  return jsonb_build_object('configured',configured,'email',destination,'email_confirmed',coalesce(confirmed,false));
end;
$$;
create function public.sgr_email_status() returns jsonb
language sql security invoker set search_path = '' as $$ select sgr_private.email_status(); $$;

create function sgr_private.queue_email_test() returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); result uuid; settings jsonb;
begin
  if uid is null then raise exception 'Entre novamente para enviar o teste.'; end if;
  settings := sgr_private.email_status();
  if not (settings->>'configured')::boolean then raise exception 'O serviço de e-mail ainda não foi conectado.'; end if;
  if not (settings->>'email_confirmed')::boolean then raise exception 'Confirme o e-mail da sua conta antes de enviar avisos.'; end if;
  perform pg_advisory_xact_lock(hashtext('sgr-email-test'),hashtext(uid::text));
  if exists (select 1 from public.sgr_email_deliveries where user_id=uid and source_kind='test' and created_at > now()-interval '5 minutes') then
    raise exception 'Aguarde cinco minutos antes de enviar outro teste.';
  end if;
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label)
    values(uid,'test',gen_random_uuid(),(now() at time zone 'America/Sao_Paulo')::date,now(),'Teste dos lembretes do SGR',to_char(now() at time zone 'America/Sao_Paulo','HH24:MI'))
    returning id into result;
  return result;
end;
$$;
create function public.sgr_test_email() returns uuid
language sql security invoker set search_path = '' as $$ select sgr_private.queue_email_test(); $$;

create function sgr_private.dispatch_email_reminders() returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare api_key text; sender text; item record; response record; destination text;
  message jsonb; request bigint; queued integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('sgr-email-dispatch')) then return '{"busy":true}'::jsonb; end if;
  -- A provider acceptance is not proof that the message reached the inbox.
  for item in select * from public.sgr_email_deliveries where status='sending' loop
    select * into response from net._http_response where id=item.request_id;
    if found then
      if response.status_code between 200 and 299 then
        update public.sgr_email_deliveries set status='accepted',accepted_at=now(),error_code=null where id=item.id;
      else
        update public.sgr_email_deliveries set
          status=case when attempts < 3 and (response.status_code in (408,429) or response.status_code >= 500 or response.status_code is null) then 'pending' else 'failed' end,
          error_code=case when response.status_code is null then 'network' else 'http_'||response.status_code end
          where id=item.id;
      end if;
    elsif item.attempted_at < now()-interval '2 minutes' then
      update public.sgr_email_deliveries set status=case when attempts < 3 then 'pending' else 'failed' end,error_code='timeout' where id=item.id;
    end if;
  end loop;
  select decrypted_secret into api_key from vault.decrypted_secrets where name='sgr_resend_api_key';
  select decrypted_secret into sender from vault.decrypted_secrets where name='sgr_email_from';
  if coalesce(trim(api_key),'')='' or coalesce(trim(sender),'')='' then return '{"configured":false}'::jsonb; end if;
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label)
    select * from sgr_private.email_candidates(now()) on conflict (user_id,source_kind,source_id,occurrence_day) do nothing;
  for item in select * from public.sgr_email_deliveries where status='pending' and attempts<3 order by scheduled_at limit 25 for update skip locked loop
    if item.scheduled_at < now()-interval '10 minutes' or
      (item.source_kind <> 'test' and not exists (
        select 1 from sgr_private.email_candidates(now()) c where c.user_id=item.user_id and c.source_kind=item.source_kind
          and c.source_id=item.source_id and c.scheduled_at=item.scheduled_at
      )) then
      update public.sgr_email_deliveries set status='skipped',error_code='no_longer_due' where id=item.id;
      continue;
    end if;
    select email into destination from auth.users where id=item.user_id and email_confirmed_at is not null and deleted_at is null;
    if coalesce(destination,'')='' then
      update public.sgr_email_deliveries set status='skipped',error_code='email_unconfirmed' where id=item.id;
      continue;
    end if;
    message := coalesce(item.payload,jsonb_build_object(
      'from',sender,'to',jsonb_build_array(destination),
      'subject',case when item.source_kind='test' then 'SGR: teste dos lembretes' else 'SGR: atividade às '||to_char(item.scheduled_at at time zone 'America/Sao_Paulo','HH24:MI') end,
      'text',case when item.source_kind='test' then 'Este é um teste dos lembretes por e-mail do SGR.' else
        'Você tem uma atividade programada:'||E'\n\n'||item.task_title||E'\nData: '||to_char(item.occurrence_day,'DD/MM/YYYY')||E'\nHorário: '||item.time_label||' (Brasília)' end
        ||E'\n\nAbra o SGR para consultar ou concluir a atividade:\nhttps://viniciusnascimento179.github.io/SGR/\n\nVocê pode desativar os lembretes na aba Avisos do SGR.'
    ));
    -- Keep retry payloads identical and never resend to an address replaced on the account.
    if message->'to'->>0 <> destination then
      update public.sgr_email_deliveries set status='skipped',error_code='email_changed' where id=item.id;
      continue;
    end if;
    request := net.http_post(url:='https://api.resend.com/emails',body:=message,
      headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||api_key,'Idempotency-Key','sgr/'||item.id),timeout_milliseconds:=10000);
    update public.sgr_email_deliveries set status='sending',request_id=request,attempted_at=now(),attempts=attempts+1,payload=message where id=item.id;
    queued := queued+1;
  end loop;
  return jsonb_build_object('configured',true,'queued',queued);
end;
$$;

revoke all on all functions in schema sgr_private from public, anon, authenticated;
grant usage on schema sgr_private to authenticated;
grant execute on function sgr_private.email_status(), sgr_private.queue_email_test() to authenticated;
revoke all on function public.sgr_email_status(), public.sgr_test_email() from public, anon;
grant execute on function public.sgr_email_status(), public.sgr_test_email() to authenticated;
select cron.schedule('sgr-email-reminders','* * * * *','select sgr_private.dispatch_email_reminders();');
