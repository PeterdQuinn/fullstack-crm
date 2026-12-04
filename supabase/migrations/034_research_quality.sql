alter table public.lead_internet_intelligence
  add column if not exists research_quality text not null default 'no_evidence'
    check (research_quality in ('complete', 'partial', 'no_evidence')),
  add column if not exists research_warning text;

-- Backfill historical records conservatively. A provider run by itself is not
-- evidence; only rows with persisted, identity-matched observations qualify.
update public.lead_internet_intelligence i
set research_quality = case
      when exists (
        select 1 from public.lead_internet_observations o
        where o.lead_id = i.lead_id and o.identity_score >= 40
      ) and i.provider = 'firecrawl' then 'complete'
      when exists (
        select 1 from public.lead_internet_observations o
        where o.lead_id = i.lead_id and o.identity_score >= 40
      ) then 'partial'
      else 'no_evidence'
    end,
    research_warning = case
      when not exists (
        select 1 from public.lead_internet_observations o
        where o.lead_id = i.lead_id and o.identity_score >= 40
      ) then 'No identity-matched public evidence was persisted for this research run.'
      else null
    end;
