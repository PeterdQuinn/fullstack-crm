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
    'suppressed', 'invalid_email', 'duplicate_mailbox', 'missing_business_identity'
  )),
  reason text not null,
  industry text,
  state text,
  contact_basis_non_generic boolean not null default false
);

alter table public.prospect_screening_queue enable row level security;
alter table public.prospect_screening_queue force row level security;
revoke all on public.prospect_screening_queue from public, anon, authenticated;
grant all on public.prospect_screening_queue to service_role;

create index if not exists prospect_screening_queue_tenant_disposition
  on public.prospect_screening_queue(tenant_id, disposition, screened_at);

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
        when nullif(btrim(c.email), '') is null
          or btrim(c.email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then 'invalid_email'
        when c.duplicate_mailbox then 'duplicate_mailbox'
        when c.target_market and c.arizona then 'arizona_target_research'
        when c.target_market then 'other_target_research'
        else 'outside_target'
      end as disposition,
      case
        when coalesce(c.opt_out, false) or coalesce(c.bounced, false)
          or coalesce(c.complained, false) or c.status = 'Do Not Contact' then 'suppression or do-not-contact state'
        when nullif(btrim(c.business_name), '') is null then 'business identity is missing'
        when nullif(btrim(c.email), '') is null
          or btrim(c.email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then 'email is missing or syntactically invalid'
        when c.duplicate_mailbox then 'active records share this mailbox; owner review required'
        when c.target_market and c.arizona then 'Arizona target-market record queued for evidence research; not cleared for outreach'
        when c.target_market then 'target-market record outside Arizona queued after Arizona prospects; not cleared for outreach'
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
      contact_basis_non_generic = excluded.contact_basis_non_generic
    returning disposition
  )
  select count(*)::integer, coalesce(jsonb_object_agg(disposition, n), '{}'::jsonb)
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
