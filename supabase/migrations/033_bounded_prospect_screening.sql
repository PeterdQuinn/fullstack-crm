-- Cheap, deterministic prospect triage for the existing CRM pipeline.
-- This only queues records for research; it never changes lead status or makes
-- a record outreach-ready. Contact source and business need still require
-- evidence and human approval before any message can be sent.

create table if not exists public.prospect_screening_queue (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source_updated_at timestamptz not null,
  screened_at timestamptz not null default now(),
  disposition text not null check (disposition in (
    'arizona_target_research', 'other_target_research', 'outside_target',
    'suppressed', 'invalid_email', 'missing_email', 'duplicate_mailbox', 'missing_business_identity'
  )),
  reason text not null,
  industry text,
  state text,
  contact_basis_non_generic boolean not null default false,
  research_status text not null default 'pending' check (research_status in ('pending', 'running', 'completed', 'failed', 'duplicate_business')),
  research_attempts smallint not null default 0 check (research_attempts between 0 and 3),
  research_started_at timestamptz,
  research_finished_at timestamptz
);

alter table public.prospect_screening_queue enable row level security;
alter table public.prospect_screening_queue force row level security;
revoke all on public.prospect_screening_queue from public, anon, authenticated;
grant all on public.prospect_screening_queue to service_role;

create index if not exists prospect_screening_queue_tenant_disposition
  on public.prospect_screening_queue(tenant_id, disposition, screened_at);
create index if not exists prospect_screening_queue_research
  on public.prospect_screening_queue(research_status, disposition, screened_at);

create index if not exists leads_active_email_normalized
  on public.leads(lower(btrim(email)))
  where archived_at is null and nullif(btrim(email), '') is not null;

create or replace function public.screen_prospect_batch(p_limit integer default 1000)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  batch_limit integer := greatest(1, least(coalesce(p_limit, 1000), 1000));
  processed integer := 0;
  by_disposition jsonb := '{}'::jsonb;
begin
  -- The DB lock makes concurrent/manual invocations serialize. Row results are
  -- checkpoints; only new or changed lead records are screened again.
  perform pg_advisory_xact_lock(hashtext('crm-prospect-screening-batch'));

  with candidates as (
    select l.id, l.tenant_id, coalesce(l.updated_at, l.created_at, '-infinity'::timestamptz) as source_updated_at,
      l.business_name, l.email, l.industry, l.niche, l.state,
      l.status, l.opt_out, l.bounced, l.complained, l.archived_at, l.contact_basis,
      lower(coalesce(l.state, '')) in ('az', 'arizona') as arizona,
      lower(concat_ws(' ', l.industry, l.niche)) ~
        '(\mhvac\M|heating|air conditioning|roof|flooring|\mplumb\w*\M|\melectrical?\M|pest|\mcleaning\M|janitorial|property management|insurance|trucking|logistics)' as target_market,
      exists (
        select 1 from public.leads other
        where other.id <> l.id and other.tenant_id = l.tenant_id and other.archived_at is null
          and nullif(btrim(other.email), '') is not null
          and lower(btrim(other.email)) = lower(btrim(l.email))
      ) as duplicate_mailbox
    from public.leads l
    left join public.prospect_screening_queue q on q.lead_id = l.id
    where l.archived_at is null
      and (q.lead_id is null or q.source_updated_at is distinct from coalesce(l.updated_at, l.created_at, '-infinity'::timestamptz))
    order by
      case when lower(coalesce(l.state, '')) in ('az', 'arizona')
        and lower(concat_ws(' ', l.industry, l.niche)) ~
          '(\mhvac\M|heating|air conditioning|roof|flooring|\mplumb\w*\M|\melectrical?\M|pest|\mcleaning\M|janitorial|property management|insurance|trucking|logistics)' then 0
        when lower(concat_ws(' ', l.industry, l.niche)) ~
          '(\mhvac\M|heating|air conditioning|roof|flooring|\mplumb\w*\M|\melectrical?\M|pest|\mcleaning\M|janitorial|property management|insurance|trucking|logistics)' then 1
        else 2 end,
      (nullif(btrim(l.email), '') is null), coalesce(l.updated_at, l.created_at), l.id
    limit batch_limit
  ), classified as (
    select c.*,
      case
        when coalesce(c.opt_out, false) or coalesce(c.bounced, false)
          or coalesce(c.complained, false) or c.status = 'Do Not Contact' then 'suppressed'
        when nullif(btrim(c.business_name), '') is null then 'missing_business_identity'
        when nullif(btrim(c.email), '') is not null
          and btrim(c.email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then 'invalid_email'
        when c.duplicate_mailbox then 'duplicate_mailbox'
        when c.target_market and c.arizona then 'arizona_target_research'
        when c.target_market then 'other_target_research'
        when nullif(btrim(c.email), '') is null then 'missing_email'
        else 'outside_target'
      end as disposition,
      case
        when coalesce(c.opt_out, false) or coalesce(c.bounced, false)
          or coalesce(c.complained, false) or c.status = 'Do Not Contact' then 'suppression or do-not-contact state'
        when nullif(btrim(c.business_name), '') is null then 'business identity is missing'
        when nullif(btrim(c.email), '') is not null
          and btrim(c.email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then 'email is syntactically invalid'
        when c.duplicate_mailbox then 'active records share this mailbox; owner review required'
        when c.target_market and c.arizona then 'Arizona target-market record queued for evidence research; not cleared for outreach'
        when c.target_market then 'target-market record outside Arizona queued after Arizona prospects; not cleared for outreach'
        when nullif(btrim(c.email), '') is null then 'email is missing; no outbound contact is authorized'
        else 'industry or location does not match the current target campaign'
      end as reason
    from candidates c
  ), written as (
    insert into public.prospect_screening_queue(
      lead_id, tenant_id, source_updated_at, screened_at, disposition, reason,
      industry, state, contact_basis_non_generic
    )
    select id, tenant_id, source_updated_at, now(), disposition, reason,
      coalesce(industry, niche), state,
      coalesce(nullif(trim(contact_basis), ''), '') <> '' and lower(trim(coalesce(contact_basis, ''))) not in
        ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
    from classified
    on conflict (lead_id) do update set
      tenant_id = excluded.tenant_id,
      source_updated_at = excluded.source_updated_at,
      screened_at = excluded.screened_at,
      disposition = excluded.disposition,
      reason = excluded.reason,
      industry = excluded.industry,
      state = excluded.state,
      contact_basis_non_generic = excluded.contact_basis_non_generic,
      research_status = case when prospect_screening_queue.source_updated_at is distinct from excluded.source_updated_at
        then 'pending' else prospect_screening_queue.research_status end,
      research_attempts = case when prospect_screening_queue.source_updated_at is distinct from excluded.source_updated_at
        then 0 else prospect_screening_queue.research_attempts end,
      research_started_at = case when prospect_screening_queue.source_updated_at is distinct from excluded.source_updated_at
        then null else prospect_screening_queue.research_started_at end,
      research_finished_at = case when prospect_screening_queue.source_updated_at is distinct from excluded.source_updated_at
        then null else prospect_screening_queue.research_finished_at end
    returning disposition
  )
  select coalesce(sum(n), 0)::integer, coalesce(jsonb_object_agg(disposition, n), '{}'::jsonb)
    into processed, by_disposition
  from (select disposition, count(*)::integer as n from written group by disposition) counts;

  return jsonb_build_object(
    'processed', processed,
    'batchLimit', batch_limit,
    'byDisposition', by_disposition,
    'researchCandidateCount', coalesce((by_disposition->>'arizona_target_research')::integer, 0)
      + coalesce((by_disposition->>'other_target_research')::integer, 0),
    'outreachAuthorized', false
  );
end;
$$;

revoke all on function public.screen_prospect_batch(integer) from public, anon, authenticated;
grant execute on function public.screen_prospect_batch(integer) to service_role;

-- Existing web research worker consumes this durable queue. Claims are bounded,
-- tenant-aware, skip locked rows, and retry failures at most three times.
create or replace function public.claim_prospect_research_batch(p_limit integer default 2, p_force_refresh boolean default false)
returns table(lead_id uuid)
language sql
security definer
set search_path = public
as $$
  with eligible as (
    select q.lead_id
    from public.prospect_screening_queue q
    join public.leads l on l.id = q.lead_id and l.tenant_id = q.tenant_id
    left join public.lead_internet_intelligence i on i.lead_id = l.id
    where q.disposition in ('arizona_target_research', 'other_target_research')
      and q.source_updated_at is not distinct from coalesce(l.updated_at, l.created_at, '-infinity'::timestamptz)
      and l.archived_at is null
      and coalesce(l.opt_out, false) = false
      and coalesce(l.bounced, false) = false
      and coalesce(l.complained, false) = false
      and l.status <> 'Do Not Contact'
      and nullif(btrim(l.business_name), '') is not null
      and (nullif(btrim(l.email), '') is null
        or btrim(l.email) ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
      and not exists (
        select 1 from public.leads other
        where other.id <> l.id and other.tenant_id = l.tenant_id
          and other.archived_at is null and nullif(btrim(other.email), '') is not null
          and lower(btrim(other.email)) = lower(btrim(l.email))
      )
      and (
        q.research_status = 'pending'
        or (q.research_status = 'failed' and q.research_attempts < 3
          and q.research_finished_at < now() - interval '1 day')
        or (q.research_status = 'running' and q.research_attempts < 3
          and q.research_started_at < now() - interval '15 minutes')
        or (p_force_refresh and q.research_status = 'completed')
        or (q.research_status = 'completed' and q.research_finished_at < now() -
          case when coalesce(i.summary, '') like 'No specific public operational signal%'
            then interval '7 days' else interval '30 days' end)
      )
    order by case when q.disposition = 'arizona_target_research' then 0 else 1 end,
      q.screened_at asc, q.lead_id
    limit greatest(1, least(coalesce(p_limit, 2), 25))
    for update of q skip locked
  ), claimed as (
    update public.prospect_screening_queue q
    set research_status = 'running', research_attempts = q.research_attempts + 1,
      research_started_at = now(), research_finished_at = null
    from eligible e
    where q.lead_id = e.lead_id
    returning q.lead_id
  )
  select claimed.lead_id from claimed;
$$;

create or replace function public.finish_prospect_research(p_lead_id uuid, p_outcome text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare updated_rows integer;
begin
  if p_outcome not in ('completed', 'failed', 'duplicate_business') then
    raise exception 'Invalid prospect research outcome';
  end if;
  update public.prospect_screening_queue
  set research_status = p_outcome,
    research_attempts = case when p_outcome in ('completed', 'duplicate_business') then 0 else research_attempts end,
    research_finished_at = now()
  where lead_id = p_lead_id and research_status = 'running';
  get diagnostics updated_rows = row_count;
  return updated_rows = 1;
end;
$$;

revoke all on function public.claim_prospect_research_batch(integer, boolean) from public, anon, authenticated;
revoke all on function public.finish_prospect_research(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_prospect_research_batch(integer, boolean) to service_role;
grant execute on function public.finish_prospect_research(uuid, text) to service_role;
