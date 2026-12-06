-- Automated scoring may prioritize a lead, but it must not grant permission to
-- send an external message. The owner explicitly moves a reviewed lead to
-- Ready for Outreach through the Research Center.
with latest_ready as (
  select distinct on (lead_id) lead_id, changed_by
  from public.status_audit_log
  where field_changed = 'status' and new_status = 'Ready for Outreach'
  order by lead_id, changed_at desc, id desc
), stale_automatic_ready as (
  select l.id
  from public.leads l
  join latest_ready a on a.lead_id = l.id and a.changed_by = 'automation'
  where l.status = 'Ready for Outreach' and l.archived_at is null
), recorded as (
  insert into public.status_audit_log(lead_id, changed_by, field_changed, old_status, new_status, reason)
  select id, 'automation', 'status', 'Ready for Outreach', 'Scored',
    'Prior automated qualification was not owner approval; moved to Research Center review'
  from stale_automatic_ready
  returning lead_id
)
update public.leads l set status = 'Scored', outreach_priority = false, updated_at = now()
from recorded r where r.lead_id = l.id and l.status = 'Ready for Outreach';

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
    if coalesce(lead_row.opt_out,false) or coalesce(lead_row.bounced,false) or coalesce(lead_row.complained,false) or old_state = 'Do Not Contact' then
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
          then 'Score and contact source saved; owner approval required before outreach'
          when new_state = 'Needs Data' then 'Score saved; verified contact details remain incomplete'
          when new_state = 'Do Not Contact' then 'Suppression state retained during scoring'
          else 'Score saved; lead remains in scored review' end);
    end if;
  end if;
end $$;

revoke all on function public.save_automation_score(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_automation_score(uuid,jsonb) to service_role;
