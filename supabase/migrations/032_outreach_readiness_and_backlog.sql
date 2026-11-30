-- Persistent, record-level readiness and prioritization for the existing CRM
-- outreach backlog. Additive and safe to replay.
alter table public.leads add column if not exists outreach_priority boolean not null default false;
alter table public.leads add column if not exists last_outreach_skip_reason text;
alter table public.leads add column if not exists last_outreach_checked_at timestamptz;

-- Preserve the legacy approved queue as the prioritized acquisition backlog.
update public.leads
set outreach_priority = (coalesce(opt_out, false) = false and coalesce(bounced, false) = false and coalesce(complained, false) = false),
    last_outreach_skip_reason = case
      when coalesce(opt_out, false) or coalesce(bounced, false) or coalesce(complained, false) or status = 'Do Not Contact' then 'suppressed_contact'
      when nullif(trim(email), '') is null then 'missing_email'
      when nullif(trim(contact_basis), '') is null
        or lower(trim(contact_basis)) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
        then 'contact_basis_unverified'
      else last_outreach_skip_reason
    end,
    last_outreach_checked_at = case
      when coalesce(opt_out, false) or coalesce(bounced, false) or coalesce(complained, false) or status = 'Do Not Contact'
        or nullif(trim(email), '') is null or nullif(trim(contact_basis), '') is null
        or lower(trim(contact_basis)) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
        then now()
      else last_outreach_checked_at
    end
 where status = 'Ready for Outreach' and archived_at is null;

insert into public.status_audit_log(lead_id, changed_by, field_changed, old_status, new_status, reason)
select id, 'automation', 'status', status, 'Do Not Contact', 'Readiness correction: existing suppression flag'
from public.leads
where status = 'Ready for Outreach' and archived_at is null
  and (coalesce(opt_out, false) or coalesce(bounced, false) or coalesce(complained, false));

update public.leads set status = 'Do Not Contact', status_before_suppression = coalesce(status_before_suppression, status), updated_at = now()
where status = 'Ready for Outreach' and archived_at is null
  and (coalesce(opt_out, false) or coalesce(bounced, false) or coalesce(complained, false));

-- "Ready for Outreach" means the record is contactable and has an auditable
-- contact source. Move incomplete records to the existing Needs Data state,
-- retaining the priority marker so enrichment works them first.
insert into public.status_audit_log(lead_id, changed_by, field_changed, old_status, new_status, reason)
select id, 'automation', 'status', status, 'Needs Data', 'Readiness correction: missing email or verified contact basis'
from public.leads
where status = 'Ready for Outreach'
  and archived_at is null
  and coalesce(opt_out, false) = false
  and coalesce(bounced, false) = false
  and coalesce(complained, false) = false
  and (
    nullif(trim(email), '') is null
    or nullif(trim(contact_basis), '') is null
    or lower(trim(contact_basis)) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
  );

update public.leads
set status = 'Needs Data', updated_at = now()
where status = 'Ready for Outreach'
  and archived_at is null
  and coalesce(opt_out, false) = false
  and coalesce(bounced, false) = false
  and coalesce(complained, false) = false
  and (
    nullif(trim(email), '') is null
    or nullif(trim(contact_basis), '') is null
    or lower(trim(contact_basis)) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
  );

create index if not exists leads_outreach_priority_enrichment
  on public.leads(outreach_priority, updated_at)
  where archived_at is null and opt_out = false and bounced = false and complained = false;

-- Scores may be retained for records missing contact details, but those records
-- must not be labeled outreach-ready until contact and source checks pass.
create or replace function public.save_automation_score(p_lead_id uuid, p_score jsonb) returns void
language plpgsql set search_path = public as $$
declare lead_row public.leads%rowtype; old_state text; new_state text; points integer;
begin
  select * into lead_row from public.leads where id = p_lead_id for update;
  if not found then raise exception 'Lead missing'; end if;
  old_state := lead_row.status;
  if coalesce(p_score->>'provider', 'fallback') = 'fallback' then raise exception 'Real provider score required'; end if;
  points := (p_score->>'lead_score')::integer;
  if points is null or points < 0 or points > 100 then raise exception 'Invalid score'; end if;
  insert into public.lead_ai_summaries(lead_id,lead_score,confidence_level,main_pain_point,best_attack_angle,recommended_first_message,recommended_follow_up,missing_data_needed)
    values(p_lead_id,points,coalesce(p_score->>'confidence_level','medium'),p_score->>'main_pain_point',p_score->>'best_attack_angle',p_score->>'recommended_first_message',p_score->>'recommended_follow_up',p_score->'missing_data_needed')
    on conflict(lead_id) do update set lead_score=excluded.lead_score,confidence_level=excluded.confidence_level,main_pain_point=excluded.main_pain_point,best_attack_angle=excluded.best_attack_angle,recommended_first_message=excluded.recommended_first_message,recommended_follow_up=excluded.recommended_follow_up,missing_data_needed=excluded.missing_data_needed,updated_at=now();
  if old_state in ('New','Scored','Needs Data') then
    if points < 20 or points = 50 then
      new_state := 'Scored';
    elsif nullif(trim(lead_row.email), '') is null
       or nullif(trim(lead_row.contact_basis), '') is null
       or lower(trim(coalesce(lead_row.contact_basis, ''))) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified')
       or coalesce(lead_row.opt_out,false) or coalesce(lead_row.bounced,false) or coalesce(lead_row.complained,false)
       or lead_row.archived_at is not null then
      new_state := 'Needs Data';
    else
      new_state := 'Ready for Outreach';
    end if;
    update public.leads set status=new_state,
      outreach_priority = case when new_state in ('Scored','Ready for Outreach') then false else outreach_priority end,
      updated_at=now() where id=p_lead_id;
    if old_state is distinct from new_state then
      insert into public.status_audit_log(lead_id,changed_by,field_changed,old_status,new_status,reason)
      values(p_lead_id,'automation','status',old_state,new_state,'Score saved; contact and source eligibility enforced');
    end if;
  end if;
end $$;
revoke all on function public.save_automation_score(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_automation_score(uuid,jsonb) to service_role;
