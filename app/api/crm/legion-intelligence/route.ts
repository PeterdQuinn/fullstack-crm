import { createClient } from '@supabase/supabase-js';
import { buildLegionIntelligence } from '@/lib/legion-intelligence.mjs';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, cache: 'no-store' }) } },
);

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;

export async function GET() {
  const periodStart = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const observations = await supabase.from('lead_internet_observations')
    .select('id,lead_id,category,signal,source_label,source_url,confidence,growth_direction,identity_score,evidence_type,published_at,corroboration_count,observed_at')
    .gte('observed_at', periodStart)
    .eq('evidence_type', 'verified')
    .gte('identity_score', 70)
    .in('confidence', ['high', 'medium'])
    .order('observed_at', { ascending: false })
    .limit(2000);
  if (observations.error) return Response.json({ error: 'Verified research could not be loaded' }, { status: 503 });

  const ids = [...new Set((observations.data || []).map(row => row.lead_id))];
  const leads = ids.length ? await supabase.from('leads')
    .select('id,workspace_id,industry,niche,state,archived_at')
    .in('id', ids).eq('workspace_id', 'full_stack').is('archived_at', null)
    : { data: [], error: null };
  if (leads.error) return Response.json({ error: 'Research scope could not be verified' }, { status: 503 });

  const intelligence = buildLegionIntelligence({ observations: observations.data || [], leads: leads.data || [],
    generatedAt: new Date().toISOString(), periodStart });
  return Response.json(intelligence, {
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
