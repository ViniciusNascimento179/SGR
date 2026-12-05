import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('Postgres migrations and reminder contracts, with network extensions stubbed', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema vault; create schema net; create schema cron;
      create function auth.uid() returns uuid language sql stable as $$
        select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid;
      $$;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz);
      insert into auth.users values
        ('00000000-0000-4000-8000-000000000001','one@example.invalid',now(),null),
        ('00000000-0000-4000-8000-000000000002','two@example.invalid',now(),null);
      create table public.sgr_tasks(id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id),
        title text not null,recurrence text not null default 'once',schedule jsonb not null default '{}',active boolean not null default true,created_at timestamptz default now());
      create table public.sgr_daily(user_id uuid not null references auth.users(id),day date not null,task_key text not null,title text not null,completed boolean default false,
        updated_at timestamptz default now(),primary key(user_id,day,task_key));
      create table public.sgr_pending(id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id),
        title text not null,due_date date,status text default 'pending',notes text default '',created_at timestamptz default now(),contact text,followup_date date,due_time text);
      create table vault.decrypted_secrets(name text,decrypted_secret text);
      create table net.http_request_queue(id bigint);
      create table net._http_response(id bigint,status_code int);
      create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int) returns bigint language plpgsql as $$
        begin raise exception 'Network calls are forbidden in database tests'; end;
      $$;
      create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    `);
    for (const file of fs.readdirSync(new URL('../supabase/migrations/',import.meta.url)).sort()) {
      const sql=fs.readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8')
        .replace(/^create extension if not exists pg_(cron|net).*;\n/gm,'');
      await db.exec(sql);
    }
    for (const file of ['email_reminders.sql','gmail_reminders.sql','task_start_date.sql']) {
      const result=await db.exec(fs.readFileSync(new URL('../supabase/tests/'+file,import.meta.url),'utf8'));
      assert.match(result.at(-1).rows[0].result,/passed/i);
    }
    assert.equal((await db.query('select provider from sgr_private.email_provider_settings')).rows[0].provider,'resend','tests restore the original provider');
    assert.equal((await db.query('select count(*)::int as n from public.sgr_email_deliveries')).rows[0].n,0,'fixtures are rolled back');
  } finally { await db.close(); }
});
