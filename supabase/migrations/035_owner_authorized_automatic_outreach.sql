-- Full Stack's owner explicitly authorized an unattended sales pipeline.
-- This function is the qualification gate between automated scoring and cold
-- outreach. It grants send eligibility only to a corroborated, identity-matched
-- public operational fact for the founding Full Stack tenant in Arizona.
-- Suppression, contact-source, mailbox deduplication, daily caps, opt-out and
-- the CAN-SPAM postal-address gate remain enforced by the sender/outbox.

create or replace function public.authorize_automated_outreach(p_lead_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  lead_row public.leads%rowtype;
  score_row public.lead_ai_summaries%rowtype;
  authorized_fact boolean;
begin
  select * into lead_row
  from public.leads
  where id = p_lead_id
  for update;

  if not found
     or lead_row.tenant_id is distinct from public.founding_tenant_id()
     or lead_row.status <> 'Scored'
     or lead_row.archived_at is not null
     or coalesce(lead_row.opt_out, false)
     or coalesce(lead_row.bounced, false)
     or coalesce(lead_row.complained, false)
     or lead_row.status = 'Do Not Contact'
     or lead_row.email_sent_count > 0
     or nullif(trim(lead_row.business_name), '') is null
     or nullif(trim(lead_row.email), '') is null
     or nullif(trim(lead_row.phone), '') is null
     or upper(trim(coalesce(lead_row.state, ''))) not in ('AZ', 'ARIZONA')
     or length(trim(coalesce(lead_row.contact_basis, ''))) < 8
     or lower(trim(coalesce(lead_row.contact_basis, ''))) in (
       'public business listing, b2b outreach',
       'public business listing,b2b outreach',
       'b2b outreach', 'unknown', 'unverified'
     ) then
    return false;
  end if;

  select * into score_row
  from public.lead_ai_summaries
  where lead_id = p_lead_id;

  if not found
     or score_row.lead_score < 20
     or score_row.lead_score = 50
     or coalesce(score_row.best_attack_angle, '') !~* '(AI systems consulting|workflow implementation|business automation|business technology consulting|systems integration|workflow automation|custom software development|process improvement|technology consulting|implementation partner)' then
    return false;
  end if;

  select exists (
    select 1
    from public.lead_internet_observations o
    where o.lead_id = p_lead_id
      and o.signal = 'Outreach fact (LLM verified)'
      and o.evidence_type = 'verified'
      and coalesce(o.identity_score, 0) >= 80
      and coalesce(o.corroboration_count, 0) >= 2
      and coalesce(o.match_reasons, '[]'::jsonb) ?| array['business name', 'phone', 'address', 'owner']
      and length(trim(coalesce(o.value, ''))) >= 40
      and o.source_url ~ '^https://[^/:?#]+([/?#]|$)'
      and o.source_url !~ '^https://[^/]*@'
      and o.observed_at >= now() - interval '180 days'
  ) into authorized_fact;

  if not authorized_fact then
    return false;
  end if;

  update public.leads
  set status = 'Ready for Outreach',
      outreach_priority = true,
      updated_at = now()
  where id = p_lead_id and status = 'Scored';

  if not found then
    return false;
  end if;

  insert into public.status_audit_log (
    lead_id, tenant_id, changed_by, field_changed, old_status, new_status, reason
  ) values (
    p_lead_id, lead_row.tenant_id, 'automation', 'status', 'Scored', 'Ready for Outreach',
    'Owner-authorized unattended outreach: Arizona business, verified contact source, service fit, and corroborated identity-matched public evidence'
  );

  return true;
end;
$$;

revoke all on function public.authorize_automated_outreach(uuid) from public, anon, authenticated;
grant execute on function public.authorize_automated_outreach(uuid) to service_role;

-- Keep scoring separate from outreach authorization. Migration 034 established
-- a review-only transition; the owner now authorizes the narrowly gated
-- unattended policy above, so scoring itself must never make a lead sendable.
create or replace function public.save_automation_score(p_lead_id uuid, p_score jsonb) returns void
language plpgsql set search_path = public as $$
declare
  lead_row public.leads%rowtype;
  old_state text;
  new_state text;
  points integer;
begin
  select * into lead_row from public.leads where id = p_lead_id for update;
  if not found then raise exception 'Lead missing'; end if;
  if lead_row.archived_at is not null then return; end if;
  old_state := lead_row.status;
  if coalesce(p_score->>'provider', 'fallback') = 'fallback' then raise exception 'Real provider score required'; end if;
  points := (p_score->>'lead_score')::integer;
  if points is null or points < 0 or points > 100 then raise exception 'Invalid score'; end if;

  insert into public.lead_ai_summaries(lead_id,lead_score,confidence_level,main_pain_point,best_attack_angle,recommended_first_message,recommended_follow_up,missing_data_needed)
    values(p_lead_id,points,coalesce(p_score->>'confidence_level','medium'),p_score->>'main_pain_point',p_score->>'best_attack_angle',p_score->>'recommended_first_message',p_score->>'recommended_follow_up',p_score->'missing_data_needed')
    on conflict(lead_id) do update set lead_score=excluded.lead_score,confidence_level=excluded.confidence_level,main_pain_point=excluded.main_pain_point,best_attack_angle=excluded.best_attack_angle,recommended_first_message=excluded.recommended_first_message,recommended_follow_up=excluded.recommended_follow_up,missing_data_needed=excluded.missing_data_needed,updated_at=now();

  if old_state in ('New','Scored','Needs Data') then
    if coalesce(lead_row.opt_out,false) or coalesce(lead_row.bounced,false) or coalesce(lead_row.complained,false) then
      new_state := 'Do Not Contact';
    elsif points < 20 or points = 50 then
      new_state := 'Scored';
    elsif nullif(trim(lead_row.email), '') is null
       or nullif(trim(lead_row.contact_basis), '') is null
       or lower(trim(coalesce(lead_row.contact_basis, ''))) in ('public business listing, b2b outreach', 'public business listing,b2b outreach', 'b2b outreach', 'unknown', 'unverified') then
      new_state := 'Needs Data';
    else
      new_state := 'Scored';
    end if;

    update public.leads set status=new_state,
      status_before_suppression = case when new_state = 'Do Not Contact' then coalesce(status_before_suppression, old_state) else status_before_suppression end,
      outreach_priority = case when new_state = 'Scored' then false else outreach_priority end,
      updated_at=now() where id=p_lead_id;
    if old_state is distinct from new_state then
      insert into public.status_audit_log(lead_id,changed_by,field_changed,old_status,new_status,reason)
      values(p_lead_id,'automation','status',old_state,new_state,
        case when new_state = 'Scored' and points >= 20 and points <> 50
          then 'Score saved; owner-authorized unattended qualification is evaluated separately'
          when new_state = 'Needs Data' then 'Score saved; verified contact details remain incomplete'
          when new_state = 'Do Not Contact' then 'Suppression state retained during scoring'
          else 'Score saved; lead remains in scored review' end);
    end if;
  end if;
end $$;

revoke all on function public.save_automation_score(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_automation_score(uuid,jsonb) to service_role;
