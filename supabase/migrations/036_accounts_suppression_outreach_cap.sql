-- Per-user CRM accounts, an address-level suppression list, and a cold-mail
-- daily cap that does not consume the budget on booking links or alerts.
--
-- app_users is for the Full Stack database only. No password is stored here:
-- the first successful sign-in with APP_USERNAME / APP_PASSWORD (or
-- SEED_ADMIN_USERNAME / SEED_ADMIN_PASSWORD) inserts the admin hash.
--
-- If insurance uses a separate Supabase project, run the email_suppressions
-- statements on that project too. Unsubscribe still opts the prospect out
-- when the table is missing; the table is what stops a later import of the
-- same address.

create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  password_hash text not null,
  role text not null default 'operator' check (role in ('admin', 'operator')),
  disabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.app_users enable row level security;
revoke all on public.app_users from anon, authenticated;
grant all on public.app_users to service_role;

create table if not exists public.email_suppressions (
  email text primary key,
  reason text not null,
  source text not null default 'recipient',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.email_suppressions enable row level security;
revoke all on public.email_suppressions from anon, authenticated;
grant all on public.email_suppressions to service_role;

-- Cold outreach counts only cold message types. A booking link or an owner
-- alert must still go out after the warmup cap is spent. The application
-- writes the current warmup allowance into send_limit before it claims.
create or replace function public.claim_email_outbox(p_id uuid) returns setof email_outbox
language plpgsql set search_path = public as $$
declare item email_outbox; used integer; day_start timestamptz; merged uuid;
begin
  perform pg_advisory_xact_lock(hashtext('crm-email-reservations'));
  select * into item from email_outbox where id = p_id for update;
  if not found or item.status in ('sent','needs_review','cancelled') then return; end if;
  if item.status = 'sending' and item.last_attempt_at > now() - interval '3 minutes' then return; end if;
  if item.first_attempt_at < now() - interval '23 hours' then
    update email_outbox set status='needs_review', error_message='Unconfirmed send exceeded safe retry window' where id=p_id;
    return;
  end if;
  if item.insurance_prospect_id is not null then
    select duplicate_of into merged from insurance_prospects where id = item.insurance_prospect_id;
    if merged is not null then
      update email_outbox set status='cancelled', error_message='Recipient was merged into another record' where id=p_id;
      return;
    end if;
  end if;
  day_start := date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix';
  if item.first_attempt_at is null and item.message_type ~ '^(email_[123]|insurance_touch_[123])$' then
    select count(*) into used from outreach_log l
      where direction='outbound' and channel='email' and sent_at >= day_start
        and coalesce(l.message_type, '') ~ '^(email_[123]|insurance_touch_[123])$'
        and not exists (select 1 from email_outbox o where o.provider_message_id = l.provider_message_id);
    used := used + (select count(*) from email_outbox
      where message_type ~ '^(email_[123]|insurance_touch_[123])$'
        and last_attempt_at >= day_start);
    if used >= item.send_limit then return; end if;
  end if;
  return query update email_outbox set status='sending', attempts=attempts+1,
    first_attempt_at=coalesce(first_attempt_at, now()), last_attempt_at=now(), error_message=null
    where id=p_id returning *;
end $$;
revoke all on function public.claim_email_outbox(uuid) from public, anon, authenticated;
grant execute on function public.claim_email_outbox(uuid) to service_role;
