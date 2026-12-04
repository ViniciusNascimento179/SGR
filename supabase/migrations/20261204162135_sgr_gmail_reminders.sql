-- The Gmail sender is linked separately, after Google authorization.
-- Applying this migration preserves the current Resend provider.
create table sgr_private.email_provider_settings (
  singleton boolean primary key default true check (singleton),
  provider text not null default 'resend' check (provider in ('resend','gmail')),
  sender_email text,
  google_audience text,
  google_subject text,
  last_seen_at timestamptz,
  remaining_quota integer check (remaining_quota between 0 and 100)
);
alter table sgr_private.email_provider_settings enable row level security;
revoke all on sgr_private.email_provider_settings from public, anon, authenticated, service_role;
insert into sgr_private.email_provider_settings(singleton) values(true);

alter table public.sgr_email_deliveries
  add column provider text not null default 'resend' check (provider in ('resend','gmail')),
  add column gmail_lease uuid;

alter function sgr_private.dispatch_email_reminders() rename to dispatch_resend_email_reminders;

create function sgr_private.queue_gmail_reminders() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists(select 1 from sgr_private.email_provider_settings where provider='gmail') then return; end if;
  -- MailApp has no idempotency key: an ambiguous send must never be retried.
  update public.sgr_email_deliveries set status='failed',error_code='gmail_confirmation_missing'
    where provider='gmail' and status='sending' and attempted_at < now()-interval '10 minutes';
  update public.sgr_email_deliveries set status='skipped',error_code='expired'
    where provider='gmail' and status='pending' and scheduled_at < now()-interval '10 minutes';
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label,provider)
    select c.*, 'gmail' from sgr_private.email_candidates(now()) c
    on conflict (user_id,source_kind,source_id,occurrence_day) do nothing;
end;
$$;

create function sgr_private.dispatch_email_reminders() returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(hashtext('sgr-email-dispatch')) then return '{"busy":true}'::jsonb; end if;
  if exists(select 1 from sgr_private.email_provider_settings where provider='gmail') then
    perform sgr_private.queue_gmail_reminders();
    return '{"provider":"gmail","queued":true}'::jsonb;
  end if;
  return sgr_private.dispatch_resend_email_reminders();
end;
$$;

create or replace function sgr_private.email_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); destination text; confirmed boolean; configured boolean;
  cfg sgr_private.email_provider_settings%rowtype;
begin
  if uid is null then raise exception 'Entre novamente para configurar os avisos.'; end if;
  select email,email_confirmed_at is not null into destination,confirmed from auth.users where id=uid and deleted_at is null;
  select * into cfg from sgr_private.email_provider_settings where singleton;
  if cfg.provider='gmail' then
    configured := coalesce(cfg.sender_email,'')<>'' and coalesce(cfg.google_audience,'')<>'' and coalesce(cfg.google_subject,'')<>'';
  else
    select count(*)=2 into configured from vault.decrypted_secrets
      where name in ('sgr_resend_api_key','sgr_email_from') and length(trim(decrypted_secret))>0;
  end if;
  return jsonb_build_object('configured',configured,'email',destination,'email_confirmed',coalesce(confirmed,false),
    'provider',cfg.provider,'worker_online',coalesce(cfg.last_seen_at>now()-interval '10 minutes',false),
    'remaining_quota',case when cfg.provider='gmail' then cfg.remaining_quota end);
end;
$$;

create or replace function sgr_private.queue_email_test() returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); result uuid; settings jsonb;
begin
  if uid is null then raise exception 'Entre novamente para enviar o teste.'; end if;
  settings := sgr_private.email_status();
  if not (settings->>'configured')::boolean then raise exception 'O serviço de e-mail ainda não foi conectado.'; end if;
  if not (settings->>'email_confirmed')::boolean then raise exception 'Confirme o e-mail da sua conta antes de enviar avisos.'; end if;
  if settings->>'provider'='gmail' and (settings->>'remaining_quota')::int=0 then
    raise exception 'A cota gratuita de envio foi atingida. Aguarde a renovação da cota pelo Google.';
  end if;
  perform pg_advisory_xact_lock(hashtext('sgr-email-test'),hashtext(uid::text));
  if exists(select 1 from public.sgr_email_deliveries where user_id=uid and source_kind='test' and created_at>now()-interval '5 minutes') then
    raise exception 'Aguarde cinco minutos antes de enviar outro teste.';
  end if;
  insert into public.sgr_email_deliveries(user_id,source_kind,source_id,occurrence_day,scheduled_at,task_title,time_label,provider)
    values(uid,'test',gen_random_uuid(),(now() at time zone 'America/Sao_Paulo')::date,now(),'Teste dos lembretes do SGR',
      to_char(now() at time zone 'America/Sao_Paulo','HH24:MI'),settings->>'provider') returning id into result;
  return result;
end;
$$;

-- Only the Edge Function may call this worker. The Google token has already been
-- cryptographically checked there; these three fields must match this one sender.
create function sgr_private.gmail_worker(p_email text,p_subject text,p_audience text,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cfg sgr_private.email_provider_settings%rowtype; item public.sgr_email_deliveries%rowtype;
  destination text; message jsonb; messages jsonb := '[]'::jsonb; quota integer; lease uuid; outcome text;
begin
  if auth.uid() is not null or coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb->>'role' is distinct from 'service_role' then
    raise exception 'Automation only' using errcode='42501';
  end if;
  select * into cfg from sgr_private.email_provider_settings where singleton;
  if coalesce(cfg.sender_email,'')='' or coalesce(cfg.google_subject,'')='' or coalesce(cfg.google_audience,'')=''
    or lower(p_email) is distinct from lower(cfg.sender_email) or p_subject is distinct from cfg.google_subject
    or p_audience is distinct from cfg.google_audience then
    raise exception 'Sender not linked' using errcode='42501';
  end if;
  if p_action='ping' then return jsonb_build_object('active',cfg.provider='gmail'); end if;
  if p_action='ack' then
    outcome := p_payload->>'outcome';
    if outcome is null or outcome not in ('accepted','uncertain','quota','invalid') then raise exception 'Invalid outcome'; end if;
    select * into item from public.sgr_email_deliveries
      where id=(p_payload->>'id')::uuid and gmail_lease=(p_payload->>'lease')::uuid and provider='gmail' for update;
    if not found then raise exception 'Unknown delivery' using errcode='42501'; end if;
    if item.status='accepted' then return '{"ok":true}'::jsonb; end if;
    if item.status not in ('sending','failed') then return '{"ok":true}'::jsonb; end if;
    update public.sgr_email_deliveries set
      status=case when outcome='accepted' then 'accepted' when outcome='quota' then 'skipped' else 'failed' end,
      accepted_at=case when outcome='accepted' then now() else null end,
      error_code=case outcome when 'accepted' then null when 'quota' then 'gmail_quota_exhausted'
        when 'invalid' then 'gmail_invalid_message' else 'gmail_uncertain' end
      where id=item.id;
    if outcome='accepted' then
      update sgr_private.email_provider_settings set remaining_quota=greatest(0,remaining_quota-1) where singleton;
    end if;
    return '{"ok":true}'::jsonb;
  end if;
  if p_action<>'pull' or p_action is null then raise exception 'Invalid action'; end if;
  quota := (p_payload->>'quota')::integer;
  if quota is null or quota not between 0 and 100 then raise exception 'Invalid quota'; end if;
  if not pg_try_advisory_xact_lock(hashtext('sgr-email-dispatch')) then
    return '{"active":true,"messages":[]}'::jsonb;
  end if;
  update sgr_private.email_provider_settings set last_seen_at=now(),remaining_quota=quota where singleton;
  if cfg.provider<>'gmail' then return '{"active":false,"messages":[]}'::jsonb; end if;
  perform sgr_private.queue_gmail_reminders();
  if quota=0 then
    update public.sgr_email_deliveries set error_code='gmail_quota_exhausted' where provider='gmail' and status='pending';
    return '{"active":true,"messages":[]}'::jsonb;
  end if;
  for item in select * from public.sgr_email_deliveries where provider='gmail' and status='pending' and attempts=0
      order by scheduled_at limit least(quota,20) for update skip locked loop
    if item.scheduled_at<now()-interval '10 minutes' or (item.source_kind<>'test' and not exists(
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
    message := jsonb_build_object('to',destination,
      'subject',case when item.source_kind='test' then 'SGR: teste dos lembretes' else 'SGR: atividade às '||to_char(item.scheduled_at at time zone 'America/Sao_Paulo','HH24:MI') end,
      'body',case when item.source_kind='test' then 'Este é um teste dos lembretes por e-mail do SGR.' else
        'Você tem uma atividade programada:'||E'\n\n'||left(item.task_title,2000)||E'\nData: '||to_char(item.occurrence_day,'DD/MM/YYYY')||E'\nHorário: '||item.time_label||' (Brasília)' end
        ||E'\n\nAbra o SGR para consultar ou concluir a atividade:\nhttps://viniciusnascimento179.github.io/SGR/\n\nVocê pode desativar os lembretes na aba Avisos do SGR.');
    lease := gen_random_uuid();
    update public.sgr_email_deliveries set status='sending',gmail_lease=lease,attempted_at=now(),attempts=1,payload=message,error_code=null where id=item.id;
    messages := messages||jsonb_build_array(message||jsonb_build_object('id',item.id,'lease',lease));
  end loop;
  return jsonb_build_object('active',true,'messages',messages);
end;
$$;

create function public.sgr_gmail_worker(p_email text,p_subject text,p_audience text,p_action text,p_payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select sgr_private.gmail_worker(p_email,p_subject,p_audience,p_action,p_payload);
$$;
revoke all on function public.sgr_gmail_worker(text,text,text,text,jsonb) from public,anon,authenticated;
revoke all on function sgr_private.gmail_worker(text,text,text,text,jsonb),sgr_private.queue_gmail_reminders(),
  sgr_private.dispatch_email_reminders(),sgr_private.dispatch_resend_email_reminders() from public,anon,authenticated;
grant usage on schema sgr_private to service_role;
grant execute on function public.sgr_gmail_worker(text,text,text,text,jsonb),sgr_private.gmail_worker(text,text,text,text,jsonb) to service_role;

-- Keep provider queues isolated when switching between senders.
create or replace function sgr_private.dispatch_resend_email_reminders() returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare api_key text; sender text; item record; response record; destination text;
  message jsonb; request bigint; queued integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('sgr-email-dispatch')) then return '{"busy":true}'::jsonb; end if;
  -- A provider acceptance is not proof that the message reached the inbox.
  for item in select * from public.sgr_email_deliveries where provider='resend' and status='sending' loop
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
  for item in select * from public.sgr_email_deliveries where provider='resend' and status='pending' and attempts<3 order by scheduled_at limit 25 for update skip locked loop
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
