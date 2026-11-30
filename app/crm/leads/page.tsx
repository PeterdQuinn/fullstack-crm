"use client";

import { scoreAllowsSend } from "@/lib/score-thresholds";
import { useState, useEffect, useRef, useMemo } from "react";
import {
  Lead, LeadStatus, CallOutcome, CallLog, LeadNote, Appointment,
  LEAD_STATUSES, CALL_OUTCOMES, GUIDED_QUESTIONS, POSITIONING_LINES,
} from "@/lib/types";
import { PRELOADED_LEADS } from "@/lib/leads-data";
import { getStatusStyle } from "@/lib/status-colors";
import { computeLeadKpis } from "@/lib/lead-stats";
import { marketApproved } from "@/lib/outreach-markets";

const COMPANY_PHONE = "(602) 845-9242";
const COMPANY_PHONE_RAW = "+16028459242";
const COMPANY_EMAIL = "sales@fullstackservicesllc.net";
const CALENDLY_LINK = "https://calendly.com/fullstackservicesllc/full-stack-meeting";

const GATEKEEPER_SCRIPTS = [
  {
    situation: "🟢 OPENER",
    line: "Hi, this is [Your Name] with Full Stack Services — I'm calling for [Owner Name].",
    note: "State your name and company immediately, no hesitation. You're not hiding — you're a professional with something valuable. Confidence is your credibility.",
  },
  {
    situation: "🔴 \"What's this about?\"",
    line: "We build custom software for [landscaping / HVAC / plumbing] businesses so they stop paying Jobber or Housecall Pro every month for something they'll never own. I have something specific for [Owner Name] — it takes two minutes.",
    note: "Hit the exact tool they're using if you know it. Specific = credible. You're not selling — you're stopping them from wasting money.",
  },
  {
    situation: "🔴 \"What's this about?\" — If they want more",
    line: "Most [industry] owners we talk to are spending $300 to $600 a month on software subscriptions that disappear the second they stop paying. We eliminate that. [Owner Name] would want to know about this.",
    note: "Use the real numbers. $300–$600/mo is $3,600–$7,200/year they'll never get back. Make it real.",
  },
  {
    situation: "🔴 \"They're not available\"",
    line: "Got it — what time do they come in directly? I want to make sure I reach [Owner Name] personally, not just leave a message.",
    note: "You're asking WHEN, not IF. The callback is happening — you're just scheduling it.",
  },
  {
    situation: "🔴 \"Can I take a message?\"",
    line: "Yes — please tell [Owner Name] that [Your Name] from Full Stack Services called. We work with [industry] businesses in Arizona to help them own their software instead of renting it. They can reach me at [number]. I'll also follow up [specific day].",
    note: "Own it. Specific message, specific follow-up day. You sound organized and serious — not like a random sales call.",
  },
  {
    situation: "🔴 \"Who are you with?\"",
    line: "Full Stack Services — we're an Arizona-based software company. We build custom booking and operations systems for [industry] businesses so they stop bleeding money on monthly subscriptions. Is [Owner Name] around?",
    note: "Local matters. 'Arizona-based' builds instant trust with Arizona business owners. Then redirect to the transfer.",
  },
  {
    situation: "🔴 \"They're not interested\"",
    line: "I hear you — and if after two minutes with [Owner Name] it doesn't make sense, I'll respect that completely. But right now they're paying [Jobber / HCP / their software] every single month for something they'll never own. They deserve to know there's another option. Can you put me through?",
    note: "Don't fold. You're not pitching a product — you're stopping them from leaving money on the table. That's different.",
  },
  {
    situation: "🔴 \"We already have someone handling our tech\"",
    line: "Perfect — this isn't about replacing your tech person. This is about [Owner Name] owning the software their team runs on instead of renting it forever. Two different things. Is [Owner Name] available?",
    note: "Reframe fast. You're not competing with their IT guy. You're talking to the owner about an asset they should own.",
  },
  {
    situation: "⚫ Hard block — strong voicemail",
    line: "Please tell [Owner Name] that [Your Name] from Full Stack Services called. We've built custom software for [industry] businesses in Arizona and eliminated $400 to $700 in monthly subscription costs. If that's relevant to them, my number is [number]. I'll follow up [specific day] as well.",
    note: "Lead with the dollar amount you eliminate. That's the hook. Specific follow-up day shows you mean business.",
  },
  {
    situation: "⚫ Nothing works — go around",
    line: "Call before 8:30am or after 5:30pm. Owner picks up direct. No gatekeeper. Different energy entirely.",
    note: "Early morning and after hours are when owners answer for themselves. Same number, different result.",
  },
];

const TIE_DOWN_LINES = [
  "So you're on [Jobber / Housecall Pro / software] right now — that's the main system you run your jobs through, correct?",
  "And you're paying that every single month just to keep access to it — that's how it works, right?",
  "So if you stopped paying tomorrow, you'd lose the whole thing — scheduling, client history, everything?",
  "And that price has probably gone up since you first signed up, hasn't it?",
  "So between [software 1] and [software 2], you're looking at what — $400, $500 a month just to keep the lights on?",
  "So you're paying monthly, you don't own any of it, and if they raise the price you just have to deal with it — fair to say?",
  "If you could have the exact same functionality — built specifically for your business — and own it outright, you'd at least want to see what that looks like, right?",
];

const OBJECTION_REBUTTALS = [
  {
    objection: "I'm not interested",
    rebuttal: "I hear you — real quick, is that because everything's running perfectly, or just because you haven't had time to look at other options? Because most owners say that until they see what they've actually spent in the last 12 months.",
  },
  {
    objection: "We're happy with Jobber / Housecall Pro",
    rebuttal: "That's fine — Jobber works. But you're renting it. You're paying them every month and the second you stop, it's gone. We're just saying you could own that same functionality. Doesn't hurt to see the numbers.",
  },
  {
    objection: "It's too expensive",
    rebuttal: "Compared to what you're already paying? You're spending $400 to $600 a month right now on software you'll never own. A custom build pays itself off in under two years — after that you're keeping that money every month.",
  },
  {
    objection: "We don't have the budget right now",
    rebuttal: "Totally get it — that's actually why most owners take the call. You're already spending the budget. We're just talking about redirecting it into something you own instead of renting forever.",
  },
  {
    objection: "Send me some info",
    rebuttal: "I can do that — but honestly it won't hit the same without walking through your specific setup. Takes 20 minutes. If it doesn't make sense for your business, I'll tell you that on the call.",
  },
  {
    objection: "I'm busy / bad time",
    rebuttal: "100% — that's exactly why I'm not asking for much. 20 minutes, I show you what you're currently spending, what a build would cost, and when you'd break even. You decide if it makes sense. When's better — tomorrow morning or later this week?",
  },
  {
    objection: "We already have someone handling our website",
    rebuttal: "This isn't about your website — it's about the software you're running your business on. Jobber, Housecall Pro, your scheduling, your invoicing — we replace all of that with one system you own outright.",
  },
  {
    objection: "We're locked into a contract",
    rebuttal: "Perfect — that gives us time to build it before your contract ends. By the time you're out, your system is ready and you never have to renew. When does that contract expire?",
  },
];

function uid() { return crypto.randomUUID(); }
function now() { return new Date().toISOString(); }
function dedupKey(l: { business_name: string; phone?: string }) {
  return `${l.business_name.toLowerCase().trim()}|${(l.phone || "").replace(/\D/g, "")}`;
}
function fmt(d?: string) { if (!d) return "—"; return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }
function fmtTime(d?: string) { if (!d) return ""; return new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); }
function isToday(d?: string) { if (!d) return false; return new Date(d).toDateString() === new Date().toDateString(); }
function isThisWeek(d?: string) { if (!d) return false; const t = new Date(d), now = new Date(); const start = new Date(now); start.setDate(now.getDate() - now.getDay()); start.setHours(0,0,0,0); const end = new Date(start); end.setDate(start.getDate() + 7); return t >= start && t < end; }
function isPast(d?: string) { if (!d) return false; return new Date(d) < new Date(); }

export default function LeadsWorkspace() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [callLogs, setCallLogs] = useState<CallLog[]>([]);
  const [notes, setNotes] = useState<LeadNote[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [nicheFilter, setNicheFilter] = useState<string>("all");
  const [showImport, setShowImport] = useState(false);
  const [showAddLead, setShowAddLead] = useState(false);
  const [showScript, setShowScript] = useState(true);
  const [showPositioning, setShowPositioning] = useState(true);
  const [showTieDowns, setShowTieDowns] = useState(true);
  const [showObjections, setShowObjections] = useState(true);
  const [tab, setTab] = useState<"details" | "calls" | "notes" | "meeting" | "email" | "replies" | "bookings" | "onboarding" | "activity">("details");
  const [dbMode, setDbMode] = useState<"loading" | "local" | "supabase">(process.env.NEXT_PUBLIC_LEGION_EMBEDDED === "true" ? "loading" : "local");
  const [showDialer, setShowDialer] = useState(false);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [leadScores, setLeadScores] = useState<Record<string, number>>({})

  async function workspaceRequest(body: Record<string, unknown>) {
    const response = await fetch("/api/crm/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, business_unit: new URLSearchParams(window.location.search).get("business_unit") === "hvac" ? "hvac" : undefined }),
    });
    if (!response.ok) throw new Error((await response.json()).error || "Workspace request failed");
    return response.json();
  }

  useEffect(() => {
    async function init() {
      try {
        const response = await fetch("/api/crm/workspace" + (new URLSearchParams(window.location.search).get("business_unit") === "hvac" ? "?business_unit=hvac" : ""), { cache: "no-store" });
        if (!response.ok) throw new Error("Workspace unavailable");
        const data = await response.json();
        setDbMode("supabase");
        // Show exactly what's in the database. Previously this re-inserted
        // hardcoded PRELOADED_LEADS (including Landscaping) on every load —
        // which resurrected purged non-HVAC leads — and filtered the display to
        // niche === "Landscaping" || "HVAC", which hid real HVAC leads whose
        // niche was "hvac", "General", "Plumbing", etc. Neither is wanted now
        // that discovery is HVAC-only and the DB is curated.
        setLeads((data.leads || []) as Lead[]);
        const requestedLead = new URLSearchParams(window.location.search).get('leadId');
        if (requestedLead && (data.leads || []).some((lead: Lead) => lead.id === requestedLead)) setSelectedId(requestedLead);
        setLeadScores(data.scores || {});
      } catch {
        if (process.env.NEXT_PUBLIC_LEGION_EMBEDDED === 'true') { setLeads([]); setWorkspaceError('CRM data could not be loaded. Refresh the page or sign in to Legion again.'); return; }
        if (new URLSearchParams(window.location.search).get("business_unit") === "hvac") { setLeads([]); setWorkspaceError("HVAC leads are unavailable. Check the database connection and apply HQ migration 031 before using this product line."); return; }
        setLeads(PRELOADED_LEADS
          .filter(l => l.niche === "Landscaping" || l.niche === "HVAC")
          .map((l) => ({ ...l, id: uid(), created_at: now(), updated_at: now() } as Lead)));
      }
    }
    init();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    if (dbMode === "supabase") {
      fetch(`/api/crm/workspace?leadId=${encodeURIComponent(selectedId)}`, { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error("Activity unavailable");
          const data = await response.json();
          setCallLogs(data.callLogs || []);
          setNotes(data.notes || []);
          setAppointments(data.appointments || []);
        })
        .catch((error) => console.error("activity load failed:", error));
    } else {
      setCallLogs((prev) => prev.filter((c) => c.lead_id === selectedId));
      setNotes((prev) => prev.filter((n) => n.lead_id === selectedId));
      setAppointments((prev) => prev.filter((a) => a.lead_id === selectedId));
    }
  }, [selectedId, dbMode]);

  const selected = leads.find((l) => l.id === selectedId) || null;

  async function updateLead(id: string, updates: Partial<Lead>) {
    const previous = leads.find((lead) => lead.id === id);
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, ...updates, updated_at: now() } : l)));
    if (dbMode === "supabase") {
      try {
        await workspaceRequest({ action: "update_lead", id, updates });
      } catch (error) {
        if (previous) setLeads((prev) => prev.map((lead) => lead.id === id ? previous : lead));
        throw error;
      }
    }
  }

  async function addCallLog(log: Omit<CallLog, "id" | "created_at">) {
    const entry = { ...log, id: uid(), created_at: now() };
    setCallLogs((prev) => [entry, ...prev]);
    // Auto-set follow-up date based on outcome if one wasn't manually set
    const autoFollowUp = (() => {
      if (log.next_follow_up_at) return log.next_follow_up_at;
      const d = new Date();
      if (log.outcome === "No answer" || log.outcome === "Left voicemail") { d.setDate(d.getDate() + 1); return d.toISOString(); }
      if (log.outcome === "Interested" || log.outcome === "Callback requested") { d.setDate(d.getDate() + 2); return d.toISOString(); }
      if (log.outcome === "Spoke with gatekeeper") { d.setDate(d.getDate() + 1); return d.toISOString(); }
      return null;
    })();
    updateLead(log.lead_id, { last_called_at: now(), status: log.outcome === "Booked meeting" ? "Booked" : log.outcome === "Interested" ? "Interested" : log.outcome === "No answer" ? "No Answer" : log.outcome === "Not interested" ? "Dead" : "Called", ...(autoFollowUp ? { next_follow_up_at: autoFollowUp } : {}), ...(log.current_software ? { current_software: log.current_software } : {}) });
    if (dbMode === "supabase") { await workspaceRequest({ action: "add_call", entry }); }
  }

  async function addNote(leadId: string, note: string) {
    const entry = { id: uid(), lead_id: leadId, note, created_at: now() };
    setNotes((prev) => [entry, ...prev]);
    if (dbMode === "supabase") { await workspaceRequest({ action: "add_note", entry }); }
  }

  async function bookMeeting(leadId: string, date: string, time: string, meetingNotes: string) {
    const entry: Appointment = { id: uid(), lead_id: leadId, meeting_date: date, meeting_time: time, notes: meetingNotes, created_at: now() };
    setAppointments((prev) => [entry, ...prev]);
    updateLead(leadId, { meeting_booked: true, meeting_date: `${date}T${time}`, status: "Booked" });
    if (dbMode === "supabase") { await workspaceRequest({ action: "add_appointment", entry }); }
  }

  async function deleteAll() {
    if (!confirm("Delete ALL leads, call logs, notes, and appointments? This cannot be undone.")) return;
    if (dbMode === "supabase") {
      await workspaceRequest({ action: "delete_all" });
    }
    setLeads([]); setCallLogs([]); setNotes([]); setAppointments([]); setSelectedId(null);
  }

  async function deduplicateLeads() {
    const seen = new Set<string>();
    const toDelete: string[] = [];
    const sorted = [...leads].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    for (const lead of sorted) {
      const key = dedupKey(lead);
      if (seen.has(key)) { toDelete.push(lead.id); } else { seen.add(key); }
    }
    if (toDelete.length === 0) { alert("No duplicates found — your leads are clean!"); return; }
    if (!confirm(`Remove ${toDelete.length} duplicate lead(s)? Oldest copy of each will be kept.`)) return;
    setLeads((prev) => prev.filter((l) => !toDelete.includes(l.id)));
    if (dbMode === "supabase") {
      await workspaceRequest({ action: "delete_leads", ids: toDelete });
    }
    if (selectedId && toDelete.includes(selectedId)) setSelectedId(null);
  }

  async function deleteLead(id: string) {
    // Hard delete: permanently removes the lead and everything tied to it. This
    // is deliberately separate from "Do Not Contact" (which keeps the row).
    const lead = leads.find((l) => l.id === id);
    if (!confirm(
      `Permanently delete ${lead?.business_name || "this lead"} and ALL of its data ` +
      `(call logs, notes, appointments, outreach history)?\n\nThis cannot be undone.`
    )) return;
    setLeads((prev) => prev.filter((l) => l.id !== id));
    setSelectedId(null);
    if (dbMode === "supabase") {
      await workspaceRequest({ action: "delete_leads", ids: [id] });
    }
  }

  async function importLeads(imported: Partial<Lead>[]) {
    const newLeads = imported.map((l) => ({ id: uid(), business_name: l.business_name || "Unknown", owner_name: l.owner_name || "", phone: l.phone || "", email: l.email || "", website: l.website || "", address: l.address || "", city: l.city || "", state: l.state || "", postal_code: l.postal_code || "", niche: l.niche || l.industry || "General", industry: l.industry || "", employees: l.employees || "", annual_revenue: l.annual_revenue || "", founded_year: l.founded_year || "", short_description: l.short_description || "", technologies: l.technologies || "", keywords: l.keywords || "", linkedin_url: l.linkedin_url || "", facebook_url: l.facebook_url || "", twitter_url: l.twitter_url || "", apollo_account_id: l.apollo_account_id || "", current_software: l.current_software || "", status: "New" as LeadStatus, meeting_booked: false, created_at: now(), updated_at: now() })) as Lead[];
    const existing = new Set(leads.map(dedupKey));
    const unique = newLeads.filter((l) => !existing.has(dedupKey(l)));
    setLeads((prev) => [...unique, ...prev]);
    if (dbMode === "supabase" && unique.length > 0) { await workspaceRequest({ action: "add_leads", leads: unique }); }
    return unique.length;
  }

  async function bulkGenerateAI() {
    if (!window.confirm(`Generate AI summaries for ${leads.length} leads? This will use API credits.`)) return;
    setGeneratingAI(true);
    let count = 0;
    for (const lead of leads.slice(0, 50)) {
      try {
        await fetch("/api/ai/summarize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ leadId: lead.id }),
        });
        count++;
      } catch (error) {
        console.error(`Failed to generate for ${lead.business_name}`);
      }
    }
    setGeneratingAI(false);
    alert(`Generated AI summaries for ${count} leads`);
  }

  async function addSingleLead(data: Partial<Lead>) {
    const lead: Lead = { id: uid(), business_name: data.business_name || "Unknown", owner_name: data.owner_name || "", phone: data.phone || "", email: data.email || "", website: data.website || "", address: data.address || "", city: data.city || "", state: data.state || "", postal_code: data.postal_code || "", niche: data.niche || "General", industry: data.industry || "", employees: data.employees || "", annual_revenue: data.annual_revenue || "", founded_year: data.founded_year || "", short_description: data.short_description || "", technologies: data.technologies || "", keywords: data.keywords || "", linkedin_url: data.linkedin_url || "", facebook_url: data.facebook_url || "", twitter_url: data.twitter_url || "", apollo_account_id: "", current_software: data.current_software || "", monthly_spend_estimate: data.monthly_spend_estimate || "", status: "New", meeting_booked: false, created_at: now(), updated_at: now() };
    setLeads((prev) => [lead, ...prev]);
    if (dbMode === "supabase") { await workspaceRequest({ action: "add_leads", leads: [lead] }); }
    setSelectedId(lead.id);
  }

  const filtered = useMemo(() => leads.filter((l) => { const s = search === "" || l.business_name.toLowerCase().includes(search.toLowerCase()) || l.owner_name?.toLowerCase().includes(search.toLowerCase()) || l.phone?.includes(search) || l.city?.toLowerCase().includes(search.toLowerCase()); return s && (statusFilter === "all" || l.status === statusFilter) && (nicheFilter === "all" || l.niche === nicheFilter); }), [leads, search, statusFilter, nicheFilter]);

  // Single source of truth for lead counts — see lib/lead-stats.ts. The dashboard
  // KPIs and /api/crm/stats derive from the exact same definitions.
  const kpis = useMemo(() => computeLeadKpis(leads), [leads]);

  const niches = useMemo(() => [...new Set(leads.map((l) => l.niche).filter(Boolean))], [leads]);

  if (workspaceError) return <div className="p-6"><h1 className="text-2xl font-bold">Leads &amp; pipeline</h1><p role="alert" className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{workspaceError}</p></div>;

  if (dbMode === "loading") return <div role="status" className="p-8 text-sm text-slate-500">Loading your CRM leads…</div>;

  return (
    <div className="h-[calc(100dvh-5rem)] min-h-0 flex flex-col overflow-hidden bg-gray-50">
      {dbMode === "local" && (
        <div className="flex-shrink-0 bg-status-warm/10 border-b border-status-warm/20 px-4 sm:px-6 py-2 text-sm font-medium text-status-warm flex items-center gap-2">
          <span aria-hidden>⚠️</span>
          <span>Warning: Supabase not connected. Showing fallback data. Changes will not be saved.</span>
        </div>
      )}
      <header className="bg-white border-b px-4 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 bg-brand rounded-lg flex items-center justify-center flex-shrink-0"><span className="text-white text-sm font-bold">FS</span></div>
          <div className="min-w-0"><h1 className="text-base sm:text-lg font-bold text-gray-900 truncate">Full Stack Services CRM</h1><p className="text-xs text-gray-500 truncate">{COMPANY_EMAIL} · {COMPANY_PHONE}</p></div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={bulkGenerateAI} disabled={generatingAI} className="px-3 min-h-[44px] py-1.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand transition-colors disabled:opacity-50">Research leads</button>
          <button onClick={deduplicateLeads} className="px-3 min-h-[44px] py-1.5 bg-status-warm text-white text-sm font-medium rounded-lg hover:bg-status-warm transition-colors">Remove Duplicates</button>
          <button onClick={() => setShowDialer(true)} className="px-3 min-h-[44px] py-1.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand transition-colors">Call queue</button>
          <button onClick={() => setShowAddLead(true)} className="px-3 min-h-[44px] py-1.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand transition-colors">+ Add Lead</button>
          <button onClick={() => setShowImport(true)} className="px-3 min-h-[44px] py-1.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark transition-colors">Import CSV</button>
          <a href="/api/crm/export-leads" className="px-3 min-h-[44px] py-1.5 bg-gray-700 text-white text-sm font-medium rounded-lg hover:bg-gray-800 transition-colors inline-flex items-center">Export CSV</a>
        </div>
      </header>

      <div className="bg-white border-b px-4 sm:px-6 py-3 flex-shrink-0"><div className="flex gap-3 overflow-x-auto pb-1">{[{ label: "Total Leads", value: kpis.total, color: "text-gray-900" },{ label: "New", value: kpis.new, color: "text-brand-dark" },{ label: "Called Today", value: kpis.calledToday, color: "text-status-warm" },{ label: "Called This Week", value: kpis.calledThisWeek, color: "text-status-warm" },{ label: "Follow-Ups Due", value: kpis.followUps, color: "text-brand-dark" },{ label: "Booked", value: kpis.booked, color: "text-brand-dark" },{ label: "Interested", value: kpis.interested, color: "text-brand-dark" },{ label: "Dead", value: kpis.dead, color: "text-status-lost" }].map((k) => (<div key={k.label} className="flex-shrink-0 bg-gray-50 rounded-lg px-4 py-2 min-w-[120px]"><div className={`text-xl sm:text-2xl font-bold ${k.color}`}>{k.value}</div><div className="text-xs text-gray-500">{k.label}</div></div>))}</div></div>

      <div className="flex-1 min-h-0 overflow-hidden">
        <div className="lg:hidden h-full min-h-0">
          <LeadListPanel leads={filtered} allLeads={leads} selectedId={selectedId} setSelectedId={setSelectedId} setTab={setTab} search={search} setSearch={setSearch} statusFilter={statusFilter} setStatusFilter={setStatusFilter} nicheFilter={nicheFilter} setNicheFilter={setNicheFilter} niches={niches} leadScores={leadScores} />
          {selected && (<div className="fixed inset-0 z-40 bg-black/40"><div className="absolute inset-x-0 bottom-0 top-0 bg-white flex flex-col animate-slide-in"><div className="flex items-center justify-between px-4 py-3 border-b flex-shrink-0"><div className="min-w-0"><div className="text-xs uppercase tracking-wide text-gray-400">Lead Details</div><div className="font-semibold text-gray-900 truncate">{selected.business_name}</div></div><button onClick={() => setSelectedId(null)} className="px-3 min-h-[44px] py-1.5 text-sm rounded-lg bg-gray-100 text-gray-700">Close</button></div><div className="flex-1 min-h-0 overflow-hidden"><LeadDetailPanel lead={selected} callLogs={callLogs} notes={notes} appointments={appointments} tab={tab} setTab={setTab} showScript={showScript} setShowScript={setShowScript} showPositioning={showPositioning} setShowPositioning={setShowPositioning} showTieDowns={showTieDowns} setShowTieDowns={setShowTieDowns} showObjections={showObjections} setShowObjections={setShowObjections} updateLead={updateLead} addCallLog={addCallLog} addNote={addNote} bookMeeting={bookMeeting} deleteLead={deleteLead} onBack={() => setSelectedId(null)} mobile /></div></div></div>)}
        </div>
        <div className="hidden lg:flex h-full min-h-0">
          <div className="w-1/2 xl:w-3/5 border-r bg-white min-h-0"><LeadListPanel leads={filtered} allLeads={leads} selectedId={selectedId} setSelectedId={setSelectedId} setTab={setTab} search={search} setSearch={setSearch} statusFilter={statusFilter} setStatusFilter={setStatusFilter} nicheFilter={nicheFilter} setNicheFilter={setNicheFilter} niches={niches} leadScores={leadScores} /></div>
          <div className="w-1/2 xl:w-2/5 bg-white min-h-0 flex flex-col">
            {selected ? (<LeadDetailPanel lead={selected} callLogs={callLogs} notes={notes} appointments={appointments} tab={tab} setTab={setTab} showScript={showScript} setShowScript={setShowScript} showPositioning={showPositioning} setShowPositioning={setShowPositioning} showTieDowns={showTieDowns} setShowTieDowns={setShowTieDowns} showObjections={showObjections} setShowObjections={setShowObjections} updateLead={updateLead} addCallLog={addCallLog} addNote={addNote} bookMeeting={bookMeeting} deleteLead={deleteLead} />) : (<div className="flex-1 flex items-center justify-center text-gray-400 p-6"><div className="text-center"><div className="text-5xl mb-4">📞</div><div className="text-lg font-medium">Select a lead to start</div><div className="text-sm mt-1">Click any row on the left</div></div></div>)}
          </div>
        </div>
      </div>
      {showImport && <ImportModal onClose={() => setShowImport(false)} onImport={importLeads} />}
      {showAddLead && <AddLeadModal onClose={() => setShowAddLead(false)} onAdd={addSingleLead} />}
      {showDialer && <DialerPanel leads={leads} onUpdateLead={updateLead} onAddCallLog={addCallLog} onClose={() => setShowDialer(false)} />}
    </div>
  );
}

function getScoreBadgeColor(score: number) {
  if (score >= 76) return "bg-brand-light text-brand-dark";
  if (score >= 51) return "bg-status-warm/10 text-status-warm";
  if (score >= 26) return "bg-status-warm/10 text-status-warm";
  return "bg-status-lost/10 text-status-lost";
}

function LeadListPanel({ leads, allLeads, selectedId, setSelectedId, setTab, search, setSearch, statusFilter, setStatusFilter, nicheFilter, setNicheFilter, niches, leadScores }: any) {
  const [view, setView] = useState<"leads" | "followups">("leads");
  const followUps = useMemo(() =>
    (allLeads as Lead[]).filter((l) => l.next_follow_up_at && isPast(l.next_follow_up_at) && l.status !== "Booked" && l.status !== "Dead")
      .sort((a, b) => new Date(a.next_follow_up_at!).getTime() - new Date(b.next_follow_up_at!).getTime()),
    [allLeads]
  );

  return (
    <div className="h-full min-h-0 flex flex-col bg-white">
      <div className="px-4 pt-3 pb-0 border-b bg-white flex-shrink-0">
        <div className="flex gap-1 mb-3">
          <button onClick={() => setView("leads")} className={`px-4 min-h-[44px] py-1.5 rounded-lg text-sm font-medium transition-colors ${view === "leads" ? "bg-brand text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>All Leads</button>
          <button onClick={() => setView("followups")} className={`px-4 min-h-[44px] py-1.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5 ${view === "followups" ? "bg-brand text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
            Follow-Ups {followUps.length > 0 && <span className={`text-xs px-1.5 py-0.5 rounded-full font-bold ${view === "followups" ? "bg-white text-brand-dark" : "bg-brand text-white"}`}>{followUps.length}</span>}
          </button>
        </div>
        {view === "leads" && <div className="flex flex-col md:flex-row gap-2 pb-3">
          <input type="text" placeholder="Search leads..." value={search} onChange={(e: any) => setSearch(e.target.value)} className="flex-1 min-w-0 px-3 py-2 min-h-[44px] border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand/30" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 md:flex md:gap-2">
            <select value={statusFilter} onChange={(e: any) => setStatusFilter(e.target.value)} className="px-3 py-2 min-h-[44px] border rounded-lg text-sm bg-white w-full md:w-auto"><option value="all">All Statuses</option>{LEAD_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
            <select value={nicheFilter} onChange={(e: any) => setNicheFilter(e.target.value)} className="px-3 py-2 min-h-[44px] border rounded-lg text-sm bg-white w-full md:w-auto"><option value="all">All Niches</option>{niches.map((n: string) => <option key={n} value={n}>{n}</option>)}</select>
          </div>
        </div>}
        {view === "followups" && <div className="pb-3 text-xs text-gray-400">{followUps.length} overdue follow-up{followUps.length !== 1 ? "s" : ""} — click a row to open the lead</div>}
      </div>
      {view === "followups" ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          {followUps.length === 0 ? (
            <div className="text-center py-16 text-gray-400"><div className="text-4xl mb-3">✅</div><div className="font-medium">No follow-ups due</div><div className="text-sm mt-1">They'll appear here automatically after you log a call</div></div>
          ) : (
            <div className="divide-y">
              {followUps.map((lead: Lead) => (
                <div key={lead.id} onClick={() => { setSelectedId(lead.id); setTab("calls"); }} className={`flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-brand-light transition-colors ${selectedId === lead.id ? "bg-brand-light border-l-4 border-l-purple-600" : ""}`}>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-900 truncate">{lead.business_name}</div>
                    <div className="text-xs text-gray-500 truncate">{lead.owner_name || "—"} · {lead.city || "—"}</div>
                    <div className="text-xs text-status-lost font-medium mt-0.5">Due {fmt(lead.next_follow_up_at)}</div>
                    {lead.current_software && <div className="text-xs text-brand">Uses {lead.current_software}</div>}
                  </div>
                  <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${getStatusStyle(lead.status).badge}`}>{lead.status}</span>
                    {lead.phone && lead.phone !== "N/A" && (
                      <a href={`https://voice.google.com/u/0/calls?a=nc,${lead.phone.replace(/[^0-9]/g, "")}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="px-3 py-1 bg-brand text-white text-xs font-medium rounded-lg hover:bg-brand-dark transition-colors">📞 Call</a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto lg:hidden">
            <div className="p-3 space-y-3">
              {leads.length === 0 ? <div className="text-center py-12 text-gray-400">No leads found</div> : leads.map((lead: Lead) => (
                <button key={lead.id} onClick={() => { setSelectedId(lead.id); setTab("details"); }} className={`w-full text-left rounded-xl border p-4 bg-white shadow-sm transition ${selectedId === lead.id ? "border-brand ring-2 ring-brand/20" : "border-gray-200"}`}>
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="font-semibold text-gray-900 break-words">{lead.business_name}</div><div className="text-sm text-gray-500 mt-0.5">{lead.owner_name || "—"}</div></div><div className="flex flex-col gap-1 items-end"><span className={`text-xs px-2 py-1 rounded-full font-medium whitespace-nowrap ${getStatusStyle(lead.status).badge}`}>{lead.status}</span>{leadScores[lead.id] !== undefined && <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${getScoreBadgeColor(leadScores[lead.id])}`}>{leadScores[lead.id]}</span>}</div></div>
                  <div className="mt-3 grid grid-cols-1 gap-1 text-sm"><div className="text-gray-600">{lead.phone || "No phone"}</div><div className="text-gray-500">{lead.city || "—"}</div>{lead.current_software && <div className="text-xs text-gray-400">Uses {lead.current_software}</div>}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="hidden lg:block flex-1 min-h-0 overflow-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-gray-50 sticky top-0 z-10"><tr><th className="text-left px-4 py-3 font-medium text-gray-600">Business</th><th className="text-left px-4 py-3 font-medium text-gray-600">Owner</th><th className="text-left px-4 py-3 font-medium text-gray-600">Phone</th><th className="text-left px-4 py-3 font-medium text-gray-600">Status</th><th className="text-center px-4 py-3 font-medium text-gray-600">Score</th><th className="text-left px-4 py-3 font-medium text-gray-600">Follow-Up</th></tr></thead>
              <tbody>
                {leads.map((lead: Lead) => (
                  <tr key={lead.id} onClick={() => { setSelectedId(lead.id); setTab("details"); }} className={`border-b cursor-pointer transition-colors hover:bg-brand/5 ${selectedId === lead.id ? "bg-brand/10 border-l-4 border-l-brand" : ""}`}>
                    <td className="px-4 py-2.5"><div className="font-medium text-gray-900 truncate max-w-[220px]">{lead.business_name}</div>{lead.current_software && <div className="text-xs text-gray-400">Uses {lead.current_software}</div>}</td>
                    <td className="px-4 py-2.5 text-gray-700 truncate max-w-[160px]">{lead.owner_name || "—"}</td>
                    <td className="px-4 py-2.5">{lead.phone && lead.phone !== "N/A" ? <a href={`https://voice.google.com/u/0/calls?a=nc,${lead.phone.replace(/[^0-9]/g, "")}`} target="_blank" rel="noreferrer" className="text-brand font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{lead.phone}</a> : <span className="text-gray-400">—</span>}</td>
                    <td className="px-4 py-2.5"><span className={`text-xs px-2 py-0.5 rounded-full font-medium ${getStatusStyle(lead.status).badge}`}>{lead.status}</span></td>
                    <td className="px-4 py-2.5 text-center">{leadScores[lead.id] !== undefined ? <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${getScoreBadgeColor(leadScores[lead.id])}`}>{leadScores[lead.id]}</span> : <span className="text-gray-400">—</span>}</td>
                    <td className="px-4 py-2.5 text-xs text-gray-500">{lead.next_follow_up_at ? <span className={isPast(lead.next_follow_up_at) ? "text-status-lost font-medium" : ""}>{fmt(lead.next_follow_up_at)}</span> : "—"}</td>
                  </tr>
                ))}
                {leads.length === 0 && <tr><td colSpan={6} className="text-center py-12 text-gray-400">No leads found</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function LeadDetailPanel({ lead, callLogs, notes, appointments, tab, setTab, showScript, setShowScript, showPositioning, setShowPositioning, showTieDowns, setShowTieDowns, showObjections, setShowObjections, updateLead, addCallLog, addNote, bookMeeting, deleteLead, onBack, mobile = false }: { lead: Lead; [key: string]: any }) {
  const [scraping, setScraping] = useState(false);
  const [scrapeMsg, setScrapeMsg] = useState<string | null>(null);

  async function findPhone() {
    setScraping(true); setScrapeMsg(null);
    try {
      const body = { website: lead.website || undefined, business_name: lead.business_name, city: lead.city || "" };
      const res = await fetch("/api/scrape-phone", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      const updates: any = {};
      if (data.phone)                               updates.phone = data.phone;
      if (data.owner && !lead.owner_name)           updates.owner_name = data.owner;
      if (data.email && !lead.email)                updates.email = data.email;
      if (data.current_software && !lead.current_software) updates.current_software = data.current_software;
      if (data.facebook_url && !lead.facebook_url)  updates.facebook_url = data.facebook_url;
      if (data.instagram_url && !(lead as any).instagram_url) updates.instagram_url = data.instagram_url;
      if (data.linkedin_url && !lead.linkedin_url)  updates.linkedin_url = data.linkedin_url;
      if (data.technologies && !lead.technologies)  updates.technologies = data.technologies;
      if (data.description && !lead.short_description) updates.short_description = data.description;
      if (data.address && !lead.address)            updates.address = data.address;
      // Always save whatever was found, even partial
      if (Object.keys(updates).length > 0) {
        updateLead(lead.id, updates);
      }
      const found = [
        data.phone   && `Phone: ${data.phone}`,
        data.owner   && `Owner: ${data.owner}`,
        data.email   && `Email: ${data.email}`,
        data.current_software && `Software: ${data.current_software}`,
      ].filter(Boolean);
      if (found.length > 0) {
        setScrapeMsg(`Found — ${found.join(" · ")}`);
      } else if (data.address || data.description || data.facebook_url) {
        setScrapeMsg("Saved partial info — no phone found");
      } else {
        setScrapeMsg("Site blocked or no data found — check website manually");
      }
    } catch { setScrapeMsg("Scrape failed"); }
    setScraping(false);
    setTimeout(() => setScrapeMsg(null), 6000);
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="p-4 border-b flex-shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">{mobile && onBack && <button onClick={onBack} className="mb-3 inline-flex items-center gap-1 text-sm text-brand font-medium">← Back</button>}<h2 className="text-lg font-bold text-gray-900 break-words">{lead.business_name}</h2><p className="text-sm text-gray-500">{lead.owner_name || "No owner"}</p></div>
          <div className="flex items-center gap-2">
            <select value={lead.status} onChange={(e) => updateLead(lead.id, { status: e.target.value as LeadStatus })} className={`text-xs px-2 py-1 rounded-full font-medium border-0 max-w-[140px] ${getStatusStyle(lead.status).badge}`}>{LEAD_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
            <button onClick={() => deleteLead(lead.id)} title="Permanently delete this lead and all its data" className="text-xs px-2 py-1 rounded-lg bg-status-lost/10 text-status-lost hover:bg-status-lost transition-colors font-medium">Delete lead data</button>
          </div>
        </div>
        {lead.last_outreach_skip_reason && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="font-semibold">Outreach held:</span> {String(lead.last_outreach_skip_reason).replaceAll("_", " ")}.
          {lead.last_outreach_checked_at && <span className="text-amber-700"> Last checked {new Date(lead.last_outreach_checked_at).toLocaleString()}.</span>}
        </div>}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
          {lead.phone && lead.phone !== "N/A" && <a href={`https://voice.google.com/u/0/calls?a=nc,${lead.phone.replace(/[^0-9]/g, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1 px-3 py-2 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark transition-colors">📞 Call</a>}
          {lead.phone && lead.phone !== "N/A" && <a href={`https://voice.google.com/u/0/messages?a=nc,${lead.phone.replace(/[^0-9]/g, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1 px-3 py-2 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand transition-colors">💬 Text</a>}
          {lead.website && lead.website !== "N/A" && <a href={lead.website.startsWith("http") ? lead.website : `https://${lead.website}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1 px-3 py-2 bg-gray-100 text-gray-700 text-sm rounded-lg hover:bg-gray-200 transition-colors">🌐 Website</a>}
          {lead.linkedin_url && <a href={lead.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1 px-3 py-2 bg-brand text-white text-sm rounded-lg hover:bg-brand transition-colors">in LinkedIn</a>}
          {(lead as any).instagram_url && <a href={(lead as any).instagram_url} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1 px-3 py-2 bg-pink-500 text-white text-sm rounded-lg hover:bg-pink-600 transition-colors">IG</a>}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <button onClick={findPhone} disabled={scraping} className="px-3 min-h-[44px] py-1.5 bg-status-warm text-white text-xs font-medium rounded-lg hover:bg-status-warm disabled:opacity-50 transition-colors">{scraping ? "Scanning..." : "🔍 Find Phone"}</button>
          {scrapeMsg && <span className={`text-xs font-medium ${scrapeMsg.startsWith("Found") ? "text-brand-dark" : "text-status-lost"}`}>{scrapeMsg}</span>}
        </div>
      </div>
      <div className="border-b px-4 overflow-x-auto flex-shrink-0"><div className="flex min-w-max">{(["details","calls","notes","meeting","email","replies","bookings","onboarding","activity"] as const).map((t) => (<button key={t} onClick={() => setTab(t)} className={`px-3 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${tab === t ? "border-brand text-brand" : "border-transparent text-gray-500 hover:text-gray-700"}`}>{t === "details" ? "Details" : t === "calls" ? "Calls" : t === "notes" ? "Notes" : t === "meeting" ? "Meeting" : t === "email" ? "📧 Email" : t === "replies" ? "💬 Replies" : t === "bookings" ? "📅 Bookings" : t === "onboarding" ? "🎓 Onboarding" : "📊 Activity"}</button>))}</div></div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {tab === "details" && <DetailsTab lead={lead} updateLead={updateLead} showScript={showScript} setShowScript={setShowScript} showPositioning={showPositioning} setShowPositioning={setShowPositioning} showTieDowns={showTieDowns} setShowTieDowns={setShowTieDowns} showObjections={showObjections} setShowObjections={setShowObjections} />}
        {tab === "calls" && <CallsTab lead={lead} callLogs={callLogs} addCallLog={addCallLog} />}
        {tab === "notes" && <NotesTab lead={lead} notes={notes} addNote={addNote} />}
        {tab === "meeting" && <MeetingTab lead={lead} appointments={appointments} bookMeeting={bookMeeting} />}
        {tab === "email" && <EmailTab lead={lead} updateLead={updateLead} />}
        {tab === "replies" && <RepliesTab lead={lead} />}
        {tab === "bookings" && <BookingsTab lead={lead} />}
        {tab === "onboarding" && <OnboardingTab lead={lead} />}
        {tab === "activity" && <ActivityTab lead={lead} callLogs={callLogs} notes={notes} appointments={appointments} />}
      </div>
    </div>
  );
}

function DetailsTab({ lead, updateLead, showScript, setShowScript, showPositioning, setShowPositioning, showTieDowns, setShowTieDowns, showObjections, setShowObjections }: any) {
  const [showGatekeeper, setShowGatekeeper] = useState(true);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {[{ label: "Phone", value: lead.phone },{ label: "Email", value: lead.email },{ label: "Address", value: lead.address },{ label: "City", value: lead.city },{ label: "State", value: lead.state },{ label: "Zip", value: lead.postal_code },{ label: "Niche / Industry", value: lead.industry || lead.niche },{ label: "Current Software", value: lead.current_software, editable: true, field: "current_software" },{ label: "Monthly Spend", value: lead.monthly_spend_estimate, editable: true, field: "monthly_spend_estimate" },{ label: "Last Called", value: fmt(lead.last_called_at) }].map((item: any) => (
          <div key={item.label} className="min-w-0"><label className="text-xs text-gray-400 uppercase tracking-wide">{item.label}</label>{item.editable ? <input type="text" defaultValue={item.value || ""} onBlur={(e: any) => updateLead(lead.id, { [item.field]: e.target.value })} className="block w-full text-sm text-gray-900 border-b border-gray-200 py-1 focus:outline-none focus:border-brand bg-transparent" placeholder="Enter..." /> : <div className="text-sm text-gray-900 py-1 break-words">{item.value || "—"}</div>}</div>
        ))}
      </div>
      {(lead.short_description || lead.employees || lead.annual_revenue || lead.founded_year || lead.technologies) && (
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 space-y-3">
          <div className="font-semibold text-sm text-gray-800">Company Profile</div>
          {lead.short_description && <p className="text-sm text-gray-700 leading-relaxed">{lead.short_description}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {lead.employees && <div><div className="text-xs text-gray-400 uppercase tracking-wide">Employees</div><div className="text-sm text-gray-900">{lead.employees}</div></div>}
            {lead.annual_revenue && <div><div className="text-xs text-gray-400 uppercase tracking-wide">Annual Revenue</div><div className="text-sm text-gray-900">{lead.annual_revenue}</div></div>}
            {lead.founded_year && <div><div className="text-xs text-gray-400 uppercase tracking-wide">Founded</div><div className="text-sm text-gray-900">{lead.founded_year}</div></div>}
          </div>
          {lead.technologies && <div><div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Technologies</div><div className="flex flex-wrap gap-1">{lead.technologies.split(",").slice(0,12).map((t: string) => <span key={t} className="text-xs bg-gray-200 text-gray-700 px-2 py-0.5 rounded-full">{t.trim()}</span>)}</div></div>}
          {(lead.facebook_url || lead.twitter_url) && <div className="flex gap-3">{lead.facebook_url && <a href={lead.facebook_url} target="_blank" rel="noreferrer" className="text-xs text-brand-dark hover:underline">Facebook</a>}{lead.twitter_url && <a href={lead.twitter_url} target="_blank" rel="noreferrer" className="text-xs text-sky-600 hover:underline">Twitter / X</a>}</div>}
        </div>
      )}
      <div><label className="text-xs text-gray-400 uppercase tracking-wide">Next Follow-Up</label><input type="date" value={lead.next_follow_up_at ? lead.next_follow_up_at.split("T")[0] : ""} onChange={(e: any) => updateLead(lead.id, { next_follow_up_at: e.target.value ? `${e.target.value}T09:00:00` : undefined })} className="block w-full text-sm border rounded-lg px-3 py-2 mt-1 focus:outline-none focus:ring-2 focus:ring-brand/30" /></div>

      <div className="bg-status-warm/10 border border-status-warm/20 rounded-lg p-4"><button onClick={() => setShowGatekeeper(!showGatekeeper)} className="flex items-center justify-between w-full text-left gap-3"><span className="font-semibold text-status-warm text-sm">🚪 Gatekeeper Scripts</span><span className="text-status-warm text-xs flex-shrink-0">{showGatekeeper ? "Hide" : "Show"}</span></button>{showGatekeeper && <div className="mt-3 space-y-2">{GATEKEEPER_SCRIPTS.map((g, i) => <div key={i} className="rounded-lg bg-white/70 border border-status-warm/20 p-3"><div className="text-xs font-bold text-status-warm mb-1">{g.situation}</div><div className="text-sm text-gray-900 font-medium italic mb-1">&ldquo;{g.line}&rdquo;</div>{(g as any).note && <div className="text-xs text-gray-400">{(g as any).note}</div>}</div>)}</div>}</div>
      <div className="bg-status-warm/10 border border-status-warm/20 rounded-lg p-4"><button onClick={() => setShowScript(!showScript)} className="flex items-center justify-between w-full text-left gap-3"><span className="font-semibold text-status-warm text-sm">📋 Call Script</span><span className="text-status-warm text-xs flex-shrink-0">{showScript ? "Hide" : "Show"}</span></button>{showScript && <div className="mt-3 space-y-2">{GUIDED_QUESTIONS.map((q: string, i: number) => <div key={i} className="flex gap-2 text-sm"><span className="text-status-warm font-bold flex-shrink-0">{i+1}.</span><span className="text-status-warm">{q}</span></div>)}</div>}</div>
      <div className="bg-brand-light border border-brand/20 rounded-lg p-4"><button onClick={() => setShowPositioning(!showPositioning)} className="flex items-center justify-between w-full text-left gap-3"><span className="font-semibold text-brand-dark text-sm">💬 Positioning Lines</span><span className="text-brand-dark text-xs flex-shrink-0">{showPositioning ? "Hide" : "Show"}</span></button>{showPositioning && <div className="mt-3 space-y-1.5">{POSITIONING_LINES.map((line: string, i: number) => <div key={i} className="text-sm text-brand-dark italic">&ldquo;{line}&rdquo;</div>)}</div>}</div>
      <div className="bg-brand-light border border-brand/20 rounded-lg p-4"><button onClick={() => setShowTieDowns(!showTieDowns)} className="flex items-center justify-between w-full text-left gap-3"><span className="font-semibold text-brand-dark text-sm">🎯 Tie-Downs</span><span className="text-brand-dark text-xs flex-shrink-0">{showTieDowns ? "Hide" : "Show"}</span></button>{showTieDowns && <div className="mt-3 space-y-2">{TIE_DOWN_LINES.map((line: string, i: number) => <div key={i} className="text-sm text-brand-dark">&ldquo;{line}&rdquo;</div>)}</div>}</div>
      <div className="bg-status-lost/10 border border-status-lost/20 rounded-lg p-4"><button onClick={() => setShowObjections(!showObjections)} className="flex items-center justify-between w-full text-left gap-3"><span className="font-semibold text-status-lost text-sm">🛡️ Objection Rebuttals</span><span className="text-status-lost text-xs flex-shrink-0">{showObjections ? "Hide" : "Show"}</span></button>{showObjections && <div className="mt-3 space-y-3">{OBJECTION_REBUTTALS.map((item: any, i: number) => <div key={i} className="rounded-lg bg-white/70 border border-status-lost/20 p-3"><div className="text-xs font-semibold uppercase tracking-wide text-status-lost">{item.objection}</div><div className="text-sm text-status-lost mt-1">&ldquo;{item.rebuttal}&rdquo;</div></div>)}</div>}</div>
    </div>
  );
}

function CallsTab({ lead, callLogs, addCallLog }: any) {
  const [outcome, setOutcome] = useState<CallOutcome>("No answer");
  const [logNotes, setLogNotes] = useState("");
  const [software, setSoftware] = useState(lead.current_software || "");
  const [acquisition, setAcquisition] = useState("");
  const [painPoint, setPainPoint] = useState("");
  const [followUp, setFollowUp] = useState("");
  function handleSubmit() { addCallLog({ lead_id: lead.id, called_at: now(), outcome, notes: logNotes, current_software: software, client_acquisition_method: acquisition, pain_point: painPoint, next_follow_up_at: followUp ? `${followUp}T09:00:00` : undefined }); setLogNotes(""); setAcquisition(""); setPainPoint(""); setFollowUp(""); }
  return (
    <div className="space-y-5">
      <div className="bg-gray-50 rounded-lg p-4 space-y-3">
        <div className="font-semibold text-sm text-gray-900">Log a Call</div>
        <div><label className="text-xs text-gray-500">Outcome</label><select value={outcome} onChange={(e: any) => setOutcome(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1 bg-white">{CALL_OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}</select></div>
        <div><label className="text-xs text-gray-500">Notes</label><textarea value={logNotes} onChange={(e: any) => setLogNotes(e.target.value)} rows={3} placeholder="What happened..." className="block w-full border rounded-lg px-3 py-2 text-sm mt-1 resize-none" /></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><div><label className="text-xs text-gray-500">Current Software</label><input value={software} onChange={(e: any) => setSoftware(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1" placeholder="Jobber, HCP..." /></div><div><label className="text-xs text-gray-500">How They Get Clients</label><input value={acquisition} onChange={(e: any) => setAcquisition(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1" placeholder="Google, referrals..." /></div></div>
        <div><label className="text-xs text-gray-500">Pain Points</label><input value={painPoint} onChange={(e: any) => setPainPoint(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1" placeholder="What frustrates them..." /></div>
        <div><label className="text-xs text-gray-500">Follow-Up</label><input type="date" value={followUp} onChange={(e: any) => setFollowUp(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1" /></div>
        <button onClick={handleSubmit} className="w-full py-2.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark transition-colors">Save Call Log</button>
      </div>
      <div><div className="font-semibold text-sm text-gray-900 mb-2">Call History</div>{callLogs.length === 0 ? <div className="text-sm text-gray-400 text-center py-6">No calls logged yet</div> : <div className="space-y-2">{callLogs.map((log: CallLog) => <div key={log.id} className="bg-gray-50 rounded-lg p-3"><div className="flex items-start justify-between gap-3"><span className="text-xs font-medium text-gray-900">{log.outcome}</span><span className="text-xs text-gray-400">{fmt(log.called_at)} {fmtTime(log.called_at)}</span></div>{log.notes && <div className="text-sm text-gray-600 mt-1 break-words">{log.notes}</div>}{log.pain_point && <div className="text-xs text-status-lost mt-1">Pain: {log.pain_point}</div>}{log.current_software && <div className="text-xs text-brand-dark mt-1">Software: {log.current_software}</div>}</div>)}</div>}</div>
    </div>
  );
}

function NotesTab({ lead, notes, addNote }: any) {
  const [noteText, setNoteText] = useState("");
  function handleAdd() { if (!noteText.trim()) return; addNote(lead.id, noteText.trim()); setNoteText(""); }
  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-2"><input value={noteText} onChange={(e: any) => setNoteText(e.target.value)} onKeyDown={(e: any) => e.key === "Enter" && handleAdd()} placeholder="Add a note..." className="flex-1 border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand/30" /><button onClick={handleAdd} className="px-4 py-2 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark transition-colors">Add</button></div>
      {notes.length === 0 ? <div className="text-sm text-gray-400 text-center py-6">No notes yet</div> : <div className="space-y-2">{notes.map((n: LeadNote) => <div key={n.id} className="bg-gray-50 rounded-lg p-3"><div className="text-sm text-gray-800 break-words">{n.note}</div><div className="text-xs text-gray-400 mt-1">{fmt(n.created_at)} {fmtTime(n.created_at)}</div></div>)}</div>}
    </div>
  );
}

function MeetingTab({ lead, appointments, bookMeeting }: any) {
  const [copied, setCopied] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [confirmDate, setConfirmDate] = useState("");
  function copyLink() { navigator.clipboard.writeText(CALENDLY_LINK); setCopied(true); setTimeout(() => setCopied(false), 2000); }
  function sendSMS() { if (lead.opt_out || lead.status === "Do Not Contact" || lead.bounced || lead.complained) return; const phone = lead.phone?.replace(/[^0-9]/g, ""); if (!phone) return; window.open(`https://voice.google.com/u/0/messages?a=nc,${phone}`, "_blank"); setLinkSent(true); }
  function sendEmail() { if (lead.opt_out || lead.status === "Do Not Contact" || lead.bounced || lead.complained) return; const fn = lead.owner_name?.split(" ")[0] || "there"; const s = encodeURIComponent("Let's set up a time, Full Stack Services"); const b = encodeURIComponent(`Hey ${fn},\n\nGreat chatting. Here's a link to grab 30 min with Peter:\n\n${CALENDLY_LINK}\n\nPick whatever works.\n\nFull Stack Services LLC\n${COMPANY_PHONE}\n${COMPANY_EMAIL}`); window.open(`mailto:${lead.email || ""}?subject=${s}&body=${b}`, "_self"); setLinkSent(true); }
  function confirmBooked() { if (!confirmDate) return; bookMeeting(lead.id, confirmDate, "00:00", "Booked via Calendly"); }
  return (
    <div className="space-y-5">
      <div className="bg-gray-50 rounded-lg p-4 space-y-3">
        <div className="font-semibold text-sm text-gray-900">Send Calendly Link</div>
        <p className="text-xs text-gray-500">They pick their own time — no back and forth.</p>
        <p className="text-xs text-status-warm">Tip: Copy first, then hit Text and paste into Google Voice.</p>
        <div className="bg-white border rounded-lg p-3 flex items-center justify-between gap-2"><span className="text-sm text-brand font-medium truncate">{CALENDLY_LINK}</span><button onClick={copyLink} className="flex-shrink-0 px-3 py-1 bg-gray-100 text-gray-700 text-xs font-medium rounded-md hover:bg-gray-200">{copied ? "✓ Copied!" : "Copy"}</button></div>
        {(lead.opt_out || lead.status === "Do Not Contact" || lead.bounced || lead.complained) ? <div className="rounded-lg bg-status-lost/10 p-3 text-sm font-bold text-status-lost">Contact blocked. This lead is on the Do Not Contact list.</div> : <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">{lead.phone && lead.phone !== "N/A" && <button onClick={sendSMS} className="py-2.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark transition-colors">📱 Text via Google Voice</button>}<button onClick={sendEmail} className="py-2.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand transition-colors">✉️ Email via Outlook</button></div>}
        {linkSent && <div className="bg-status-warm/10 border border-status-warm/20 rounded-lg p-2 text-center text-sm text-status-warm">✓ Link sent — mark as Booked once they confirm</div>}
      </div>
      {!lead.meeting_booked && <div className="bg-gray-50 rounded-lg p-4 space-y-3"><div className="font-semibold text-sm text-gray-900">Confirm Meeting</div><p className="text-xs text-gray-500">Once they book via Calendly, enter the date.</p><div><label className="text-xs text-gray-500">Date</label><input type="date" value={confirmDate} onChange={(e: any) => setConfirmDate(e.target.value)} className="block w-full border rounded-lg px-3 py-2 text-sm mt-1" /></div><button onClick={confirmBooked} disabled={!confirmDate} className="w-full py-2.5 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand disabled:opacity-50">✅ Mark as Booked</button></div>}
      {lead.meeting_booked && <div className="bg-brand-light border border-brand/20 rounded-lg p-4 text-center"><div className="text-2xl mb-2">🎯</div><div className="text-brand-dark font-semibold">Meeting Booked!</div>{lead.meeting_date && <div className="text-sm text-brand-dark mt-1">{fmt(lead.meeting_date)}</div>}<div className="text-xs text-brand-dark mt-2">via Calendly</div></div>}
      {appointments.length > 0 && <div><div className="font-semibold text-sm text-gray-900 mb-2">History</div><div className="space-y-2">{appointments.map((a: Appointment) => <div key={a.id} className="bg-brand-light border border-brand/20 rounded-lg p-3"><div className="text-sm font-medium text-brand-dark">{a.meeting_date}</div>{a.notes && <div className="text-xs text-brand-dark mt-1">{a.notes}</div>}</div>)}</div></div>}
    </div>
  );
}

function AddLeadModal({ onClose, onAdd }: { onClose: () => void; onAdd: (data: Partial<Lead>) => Promise<void>; }) {
  const [form, setForm] = useState<Partial<Lead>>({ niche: "General" });
  const set = (k: keyof Lead, v: string) => setForm((prev) => ({ ...prev, [k]: v }));
  async function handleSave() {
    if (!form.business_name?.trim()) return;
    await onAdd(form);
    onClose();
  }
  const field = (label: string, key: keyof Lead, placeholder?: string, type = "text") => (
    <div key={key}>
      <label className="text-xs text-gray-500 uppercase tracking-wide">{label}</label>
      <input type={type} value={(form[key] as string) || ""} onChange={(e) => set(key, e.target.value)} placeholder={placeholder} className="block w-full border rounded-lg px-3 py-2 min-h-[44px] text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-brand/30" />
    </div>
  );
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full mx-2 p-4 sm:p-6 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4"><h3 className="text-lg font-bold">Add Lead</h3><button onClick={onClose} aria-label="Close" className="flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 text-gray-400 hover:text-gray-600 text-2xl">&times;</button></div>
        <div className="space-y-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 border-b pb-1">Basic Info</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {field("Business Name *", "business_name", "Acme Landscaping")}
            {field("Owner Name", "owner_name", "John Smith")}
            {field("Phone", "phone", "+1 480-555-0100")}
            {field("Email", "email", "owner@example.com")}
            {field("Website", "website", "https://example.com")}
            {field("Industry / Niche", "niche", "Landscaping")}
          </div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 border-b pb-1">Location</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {field("Address", "address", "123 Main St")}
            {field("City", "city", "Mesa")}
            {field("State", "state", "AZ")}
          </div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 border-b pb-1">Company Details</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {field("Employees", "employees", "10")}
            {field("Annual Revenue", "annual_revenue", "$500k")}
            {field("Founded Year", "founded_year", "2015")}
          </div>
          <div>
            <label className="text-xs text-gray-500 uppercase tracking-wide">Short Description</label>
            <textarea value={form.short_description || ""} onChange={(e) => set("short_description", e.target.value)} rows={2} placeholder="Brief company description..." className="block w-full border rounded-lg px-3 py-2 text-sm mt-1 resize-none focus:outline-none focus:ring-2 focus:ring-brand/30" />
          </div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 border-b pb-1">Social / Sales Intel</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {field("LinkedIn URL", "linkedin_url", "https://linkedin.com/company/...")}
            {field("Current Software", "current_software", "Jobber, HCP...")}
            {field("Monthly Spend Estimate", "monthly_spend_estimate", "$200/mo")}
            {field("Technologies", "technologies", "WordPress, Slack...")}
          </div>
        </div>
        <div className="mt-6 flex gap-3">
          <button onClick={onClose} className="flex-1 py-2.5 min-h-[44px] border rounded-lg text-sm text-gray-600 hover:bg-gray-50">Cancel</button>
          <button onClick={handleSave} disabled={!form.business_name?.trim()} className="flex-1 py-2.5 min-h-[44px] bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark disabled:opacity-50">Add Lead</button>
        </div>
      </div>
    </div>
  );
}

function buildQueue(leads: Lead[]): Lead[] {
  const pri = (l: Lead) => {
    if (l.next_follow_up_at && isPast(l.next_follow_up_at)) return 0;
    if (l.status === "Interested") return 1;
    if (l.status === "New")        return 2;
    if (l.status === "No Answer")          return 4;
    if (l.status === "Called")             return 5;
    return 6;
  };
  return [...leads]
    .filter((l) => l.status !== "Dead" && l.status !== "Booked")
    .sort((a, b) => pri(a) - pri(b));
}

type ScrapeStatus = "queued" | "scraping" | "done" | "failed";

function DialerPanel({
  leads,
  onUpdateLead,
  onAddCallLog,
  onClose,
}: {
  leads: Lead[];
  onUpdateLead: (id: string, updates: Partial<Lead>) => Promise<void>;
  onAddCallLog: (log: Omit<CallLog, "id" | "created_at">) => Promise<void>;
  onClose: () => void;
}) {
  const queueIds = useRef(buildQueue(leads).map((l) => l.id)).current;
  const [index, setIndex] = useState(0);
  const [scrapeStatus, setScrapeStatus] = useState<Record<string, ScrapeStatus>>({});
  const [outcome, setOutcome] = useState<CallOutcome>("No answer");
  const [notes, setNotes] = useState("");
  const [software, setSoftware] = useState("");
  const [showGK, setShowGK] = useState(false);

  const currentId   = queueIds[index] ?? null;
  const currentLead = leads.find((l) => l.id === currentId) ?? null;

  // Pre-scrape upcoming leads that are missing phones
  useEffect(() => {
    queueIds.slice(index, index + 4).forEach((id) => {
      if (scrapeStatus[id]) return;
      const lead = leads.find((l) => l.id === id);
      if (!lead) return;
      if (lead.phone && lead.phone !== "N/A") {
        setScrapeStatus((p) => ({ ...p, [id]: "done" }));
        return;
      }
      setScrapeStatus((p) => ({ ...p, [id]: "scraping" }));
      fetch("/api/scrape-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ website: lead.website, business_name: lead.business_name, city: lead.city }),
      })
        .then((r) => r.json())
        .then((data) => {
          const u: Partial<Lead> = {};
          if (data.phone)                                       u.phone = data.phone;
          if (data.owner   && !lead.owner_name)                u.owner_name = data.owner;
          if (data.email   && !lead.email)                     u.email = data.email;
          if (data.current_software && !lead.current_software) u.current_software = data.current_software;
          if (data.address && !lead.address)                   u.address = data.address;
          if (Object.keys(u).length) onUpdateLead(id, u);
          setScrapeStatus((p) => ({ ...p, [id]: "done" }));
        })
        .catch(() => setScrapeStatus((p) => ({ ...p, [id]: "failed" })));
    });
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  function advance() {
    setNotes(""); setSoftware(""); setOutcome("No answer");
    if (index + 1 >= queueIds.length) { onClose(); return; }
    setIndex((i) => i + 1);
  }

  function logAndNext() {
    if (currentLead) {
      onAddCallLog({
        lead_id: currentLead.id,
        called_at: now(),
        outcome,
        notes,
        current_software: software || currentLead.current_software,
      });
    }
    advance();
  }

  const isCurrentScraping = !!currentLead && !currentLead.phone && scrapeStatus[currentId!] === "scraping";
  const upNext = queueIds.slice(index + 1, index + 4)
    .map((id) => leads.find((l) => l.id === id))
    .filter((l): l is Lead => !!l);

  if (!currentLead) return null;

  const outcomeColors: Record<string, string> = {
    "No answer":             "bg-gray-100 text-gray-700 border-gray-200",
    "Left voicemail":        "bg-gray-100 text-gray-700 border-gray-200",
    "Spoke with gatekeeper": "bg-status-warm/10 text-status-warm border-status-warm/20",
    "Spoke with owner":      "bg-brand-light text-brand-dark border-brand/20",
    "Callback requested":    "bg-status-warm/10 text-status-warm border-status-warm/20",
    "Not interested":        "bg-status-lost/10 text-status-lost border-status-lost/20",
    "Interested":            "bg-brand-light text-brand-dark border-brand/20",
    "Booked meeting":        "bg-brand-light text-brand-dark border-brand/20",
  };
  const outcomeSelected: Record<string, string> = {
    "No answer":             "bg-gray-600 text-white border-gray-600",
    "Left voicemail":        "bg-gray-600 text-white border-gray-600",
    "Spoke with gatekeeper": "bg-status-warm text-white border-status-warm/20",
    "Spoke with owner":      "bg-brand text-white border-brand/20",
    "Callback requested":    "bg-status-warm text-white border-status-warm/20",
    "Not interested":        "bg-status-lost text-white border-status-lost/20",
    "Interested":            "bg-brand text-white border-brand/20",
    "Booked meeting":        "bg-brand text-white border-brand/20",
  };

  return (
    <div className="fixed inset-0 z-50 bg-gray-50 flex flex-col overflow-hidden">

      {/* ── Top bar ── */}
      <div className="bg-white border-b px-4 sm:px-6 py-3 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 bg-brand rounded-lg flex items-center justify-center flex-shrink-0">
            <span className="text-white text-sm font-bold">⚡</span>
          </div>
          <div className="min-w-0">
            <div className="font-bold text-gray-900 text-sm sm:text-base">Power Dialer</div>
            <div className="text-xs text-gray-400">Lead {index + 1} of {queueIds.length} — work through each one in order</div>
          </div>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0">
          <div className="hidden sm:flex items-center gap-2">
            <div className="w-28 h-2 bg-gray-200 rounded-full overflow-hidden">
              <div className="h-full bg-brand rounded-full transition-all duration-300" style={{ width: `${((index + 1) / queueIds.length) * 100}%` }} />
            </div>
            <span className="text-xs text-gray-400">{Math.round(((index + 1) / queueIds.length) * 100)}%</span>
          </div>
          <button onClick={onClose} className="px-3 min-h-[44px] py-1.5 border border-gray-200 text-gray-600 text-sm rounded-lg hover:bg-gray-50">Stop Dialing</button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-4 py-5 space-y-4">

          {/* ── STEP 1: Who you're calling ── */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="bg-brand px-5 py-2.5 flex items-center justify-between">
              <span className="text-white font-bold text-sm">STEP 1 — Review the lead</span>
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium bg-white/20 text-white`}>{currentLead.status}</span>
            </div>
            <div className="p-5">
              <div className="flex items-start justify-between gap-3 mb-3">
                <div className="min-w-0">
                  <h2 className="text-2xl font-bold text-gray-900 leading-tight">{currentLead.business_name}</h2>
                  <p className="text-gray-500 text-sm mt-0.5">
                    {currentLead.owner_name ? <><span className="font-medium text-gray-700">Ask for: {currentLead.owner_name}</span></> : "Owner name unknown — ask who's in charge"}
                    {currentLead.city ? ` · ${currentLead.city}` : ""}
                  </p>
                </div>
              </div>
              {currentLead.current_software && (
                <div className="inline-flex items-center gap-1.5 bg-brand-light text-brand-dark text-sm px-3 py-1 rounded-full border border-brand/20 mb-3">
                  <span className="font-medium">Currently uses:</span> {currentLead.current_software}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm text-gray-500">
                {currentLead.email    && <div>✉️ {currentLead.email}</div>}
                {currentLead.address  && <div>📍 {currentLead.address}</div>}
                {currentLead.website && currentLead.website !== "N/A" && (
                  <a href={currentLead.website.startsWith("http") ? currentLead.website : `https://${currentLead.website}`} target="_blank" rel="noreferrer" className="text-brand hover:underline truncate">🌐 {currentLead.website}</a>
                )}
              </div>
            </div>
          </div>

          {/* ── STEP 2: Make the call ── */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="bg-brand px-5 py-2.5">
              <span className="text-white font-bold text-sm">STEP 2 — Make the call</span>
            </div>
            <div className="p-5">
              {isCurrentScraping ? (
                <div className="flex items-center gap-3 py-2">
                  <div className="w-5 h-5 border-2 border-status-warm/20 border-t-transparent rounded-full animate-spin flex-shrink-0" />
                  <div>
                    <div className="font-medium text-gray-800 text-sm">Finding phone number…</div>
                    <div className="text-xs text-gray-400">This takes about 30 seconds. It will appear automatically.</div>
                  </div>
                </div>
              ) : currentLead.phone && currentLead.phone !== "N/A" ? (
                <div>
                  <div className="text-3xl font-bold text-gray-900 tracking-wide mb-3">{currentLead.phone}</div>
                  <div className="flex gap-3 flex-wrap">
                    <a href={`https://voice.google.com/u/0/calls?a=nc,${currentLead.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                      className="flex items-center gap-2 px-6 py-3 bg-brand text-white font-bold rounded-xl hover:bg-brand transition-colors text-base shadow-sm">
                      📞 Click to Call
                    </a>
                    <a href={`https://voice.google.com/u/0/messages?a=nc,${currentLead.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                      className="flex items-center gap-2 px-5 py-3 bg-gray-100 text-gray-700 font-medium rounded-xl hover:bg-gray-200 transition-colors text-sm">
                      💬 Send Text Instead
                    </a>
                  </div>
                  <p className="text-xs text-gray-400 mt-2">Opens in Google Voice. Dial and wait for someone to pick up.</p>
                </div>
              ) : (
                <div className="flex items-center gap-3 py-2">
                  <div className="w-8 h-8 bg-status-lost/10 rounded-full flex items-center justify-center flex-shrink-0 text-status-lost">✕</div>
                  <div>
                    <div className="font-medium text-gray-700 text-sm">No phone number found</div>
                    <div className="text-xs text-gray-400">Click Skip to move to the next lead.</div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Gatekeeper scripts — always visible ── */}
          <div className="bg-status-warm/10 rounded-2xl border border-status-warm/20 overflow-hidden">
            <button onClick={() => setShowGK(!showGK)} className="flex items-center justify-between w-full px-5 py-3 text-left">
              <div>
                <div className="font-bold text-status-warm text-sm">🚪 If Someone Else Answers (Gatekeeper)</div>
                <div className="text-status-warm text-xs mt-0.5">Use these lines to get to the owner — tap to {showGK ? "hide" : "show"}</div>
              </div>
              <span className="text-status-warm text-lg">{showGK ? "▲" : "▼"}</span>
            </button>
            {showGK && (
              <div className="px-5 pb-5 space-y-2">
                {GATEKEEPER_SCRIPTS.map((g, i) => (
                  <div key={i} className="bg-white rounded-xl border border-status-warm/20 p-3.5">
                    <div className="text-xs font-bold text-status-warm mb-1.5">{g.situation}</div>
                    <div className="text-sm text-gray-900 font-medium italic mb-1">&ldquo;{g.line}&rdquo;</div>
                    {(g as any).note && <div className="text-xs text-gray-400">{(g as any).note}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── STEP 3: What happened ── */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="bg-brand px-5 py-2.5">
              <span className="text-white font-bold text-sm">STEP 3 — What happened on the call?</span>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <p className="text-sm text-gray-500 mb-3">Tap the button that best describes what happened. Required before moving on.</p>
                <div className="grid grid-cols-2 gap-2">
                  {CALL_OUTCOMES.map((o) => (
                    <button key={o} onClick={() => setOutcome(o)}
                      className={`px-3 py-2.5 rounded-xl text-sm font-semibold border-2 transition-all text-left ${outcome === o ? outcomeSelected[o] : outcomeColors[o]}`}>
                      {o === "No answer"             && "📵 "}
                      {o === "Left voicemail"        && "📨 "}
                      {o === "Spoke with gatekeeper" && "🚪 "}
                      {o === "Spoke with owner"      && "🗣️ "}
                      {o === "Callback requested"    && "📅 "}
                      {o === "Not interested"        && "❌ "}
                      {o === "Interested"            && "✅ "}
                      {o === "Booked meeting"        && "🎯 "}
                      {o}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">What software are they using? <span className="text-gray-300 font-normal normal-case">(if known)</span></label>
                  <input value={software} onChange={(e) => setSoftware(e.target.value)} placeholder="e.g. Jobber, Housecall Pro, none…"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 min-h-[44px] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Quick note <span className="text-gray-300 font-normal normal-case">(optional)</span></label>
                  <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. said to call back Thursday…"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 min-h-[44px] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30" />
                </div>
              </div>
            </div>
          </div>

          {/* ── STEP 4: Log and move on ── */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="bg-gray-700 px-5 py-2.5">
              <span className="text-white font-bold text-sm">STEP 4 — Save and go to the next lead</span>
            </div>
            <div className="p-5">
              <p className="text-sm text-gray-500 mb-4">
                Once you've logged the outcome above, hit the button below. Your call will be saved automatically.
                {index + 1 >= queueIds.length ? " This is the last lead." : ` Next up: ${upNext[0]?.business_name ?? "—"}`}
              </p>
              <div className="flex gap-3">
                <button onClick={advance}
                  className="px-5 py-3 border border-gray-200 text-gray-500 font-medium rounded-xl hover:bg-gray-50 transition-colors text-sm">
                  Skip (don't log)
                </button>
                <button onClick={logAndNext}
                  className="flex-1 py-3 bg-brand text-white font-bold rounded-xl hover:bg-brand transition-colors text-base shadow-sm">
                  {index + 1 >= queueIds.length ? "✓ Save & Finish" : "✓ Save & Next Lead →"}
                </button>
              </div>
            </div>
          </div>

          {/* ── Up Next ── */}
          {upNext.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Coming up next</p>
              <div className="space-y-2">
                {upNext.map((lead, i) => (
                  <div key={lead.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-gray-100 text-gray-500 text-xs flex items-center justify-center font-bold flex-shrink-0">{index + 2 + i}</span>
                        <span className="text-gray-800 text-sm font-medium truncate">{lead.business_name}</span>
                      </div>
                      {lead.current_software && <div className="text-gray-400 text-xs ml-7">Uses {lead.current_software}</div>}
                    </div>
                    <div className="flex-shrink-0 text-xs font-medium">
                      {scrapeStatus[lead.id] === "scraping" ? (
                        <span className="text-status-warm flex items-center gap-1">
                          <div className="w-2.5 h-2.5 border-2 border-status-warm/20 border-t-transparent rounded-full animate-spin" />
                          Finding #
                        </span>
                      ) : lead.phone && lead.phone !== "N/A" ? (
                        <span className="text-brand-dark">✓ Ready</span>
                      ) : scrapeStatus[lead.id] === "failed" ? (
                        <span className="text-gray-400">No number</span>
                      ) : (
                        <span className="text-gray-300">—</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

function ImportModal({ onClose, onImport }: { onClose: () => void; onImport: (leads: Partial<Lead>[]) => Promise<number>; }) {
  const [csvText, setCsvText] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) { const f = e.target.files?.[0]; if (!f) return; setCsvText(await f.text()); }
  async function handleImport() {
    if (!csvText.trim()) return;
    try {
      const Papa = (await import("papaparse")).default;
      const parsed = Papa.parse(csvText, { header: true, skipEmptyLines: true });
      const leads = parsed.data.map((row: any) => ({ business_name: row["Company Name"] || row.business_name || row["Business Name"] || row.Company || "", owner_name: row.owner_name || row["Owner Name"] || row.Owner || "", phone: (row["Company Phone"] || row.phone || row.Phone || "").replace(/^'+/, ""), email: row.email || row.Email || "", website: row.Website || row.website || "", address: row["Company Address"] || row.address || row.Address || "", city: row["Company City"] || row.city || row.City || "", state: row["Company State"] || row.state || "", postal_code: row["Company Postal Code"] || row.postal_code || "", niche: row.Industry || row.industry || row.niche || row.Niche || "General", industry: row.Industry || row.industry || "", employees: row["# Employees"] || row.employees || "", annual_revenue: row["Annual Revenue"] || row.annual_revenue || "", founded_year: row["Founded Year"] || row.founded_year || "", short_description: row["Short Description"] || row.short_description || "", technologies: row.Technologies || row.technologies || "", keywords: row.Keywords || row.keywords || "", linkedin_url: row["Company Linkedin Url"] || row.linkedin_url || "", facebook_url: row["Facebook Url"] || row.facebook_url || "", twitter_url: row["Twitter Url"] || row.twitter_url || "", apollo_account_id: row["Apollo Account Id"] || row.apollo_account_id || "", current_software: row.current_software || row["Current Software"] || "" })).filter((l: any) => l.business_name);
      const count = await onImport(leads);
      setResult(`Imported ${count} new leads (${leads.length - count} duplicates skipped)`);
    } catch { setResult("Error parsing file."); }
  }
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl max-w-lg w-full mx-2 p-4 sm:p-6 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4"><h3 className="text-lg font-bold">Import Leads</h3><button onClick={onClose} aria-label="Close" className="flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 text-gray-400 hover:text-gray-600 text-2xl">&times;</button></div>
        <p className="text-sm text-gray-500 mb-4">Upload Apollo CSV export or any CSV with columns: Company Name, Company Phone, Website, Industry, Company City, etc. All Apollo fields are supported.</p>
        <div className="space-y-3">
          <input ref={fileRef} type="file" accept=".csv,.txt" onChange={handleFile} title="Upload CSV file" placeholder="Choose a file" className="block w-full text-sm border rounded-lg px-3 py-2 min-h-[44px]" />
          <textarea value={csvText} onChange={(e) => setCsvText(e.target.value)} rows={6} placeholder="business_name,owner_name,phone..." className="block w-full border rounded-lg px-3 py-2 text-sm font-mono resize-none" />
          {result && <div className={`text-sm p-3 rounded-lg ${result.includes("Error") ? "bg-status-lost/10 text-status-lost" : "bg-brand-light text-brand-dark"}`}>{result}</div>}
          <button onClick={handleImport} disabled={!csvText.trim()} className="w-full py-2.5 min-h-[44px] bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-dark disabled:opacity-50">Import Leads</button>
        </div>
      </div>
    </div>
  );
}

function EmailTab({ lead, updateLead }: { lead: Lead; updateLead: (id: string, updates: Partial<Lead>) => Promise<void> }) {
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<any>(null);
  const [generating, setGenerating] = useState(false);
  const [outreachLogs, setOutreachLogs] = useState<any[]>([]);
  const nextNum = (lead.email_sent_count || 0) + 1;
  const sendableStatuses: LeadStatus[] = ["Ready for Outreach", "Email 1 Sent", "Email 2 Sent", "Follow-Up Scheduled"];
  // Was pinned to "hvac", which left the Send button disabled for every lead
  // the API would now accept. Same allowlist the server enforces.
  const inApprovedMarket = marketApproved(lead);
  const canSend = Boolean(
    lead.email &&
    scoreAllowsSend(summary?.lead_score) &&
    sendableStatuses.includes(lead.status) &&
    !lead.opt_out &&
    !lead.bounced &&
    !lead.complained &&
    inApprovedMarket &&
    nextNum <= 3
  );

  useEffect(() => {
    fetchSummary();
    fetchOutreachLogs();
  }, [lead.id]);

  async function fetchOutreachLogs() {
    try {
      const res = await fetch(`/api/email/tracking?leadId=${lead.id}`);
      const data = await res.json();
      setOutreachLogs(data || []);
    } catch (error) {
      console.error("Error fetching outreach logs:", error);
    }
  }

  async function fetchSummary() {
    try {
      const res = await fetch(`/api/ai/get-summary?leadId=${lead.id}`);
      const data = await res.json();
      setSummary(data);
    } catch (error) {
      console.error("Error fetching summary:", error);
    }
  }

  async function generateSummary() {
    setGenerating(true);
    try {
      const res = await fetch("/api/ai/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: lead.id }),
      });
      const data = await res.json();
      setSummary(data.summary);
    } catch (error) {
      alert("Error generating summary");
    } finally {
      setGenerating(false);
    }
  }

  async function sendEmail() {
    if (!window.confirm(`Send Email ${nextNum} to ${lead.email}?`)) return;
    setLoading(true);
    try {
      const res = await fetch("/api/email/send-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: lead.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.blocked || `Send failed (${res.status})`);
      await updateLead(lead.id, { email_sent_count: data.emailNum, status: data.status });
      await fetchOutreachLogs();
      alert(data.message || "Email sent");
    } catch (error) {
      alert(error instanceof Error ? error.message : "Error sending email");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-brand-light p-4 rounded-lg border border-brand/20">
        <div className="font-semibold text-brand-dark">Email #{nextNum} of 3</div>
        <div className="text-sm text-brand-dark mt-1">Sent: {lead.email_sent_count || 0}</div>
        {summary?.lead_score && <div className="text-sm text-brand-dark mt-1">Score: {summary.lead_score}/100</div>}
      </div>

      {!summary && (
        <button onClick={generateSummary} disabled={generating} className="w-full py-2 px-4 bg-brand text-white rounded-lg hover:bg-brand disabled:opacity-50">
          {generating ? "Generating AI Summary..." : "🤖 Generate Summary"}
        </button>
      )}

      {summary && (
        <div className="space-y-3 bg-gray-50 p-4 rounded-lg border border-gray-200">
          <div className="text-sm"><strong>Pain Point:</strong> {summary.main_pain_point}</div>
          <div className="text-sm"><strong>Message:</strong> {summary.recommended_first_message}</div>
          <button onClick={generateSummary} disabled={generating} className="text-xs text-brand-dark hover:underline">
            Regenerate
          </button>
        </div>
      )}

      {lead.email ? (
        <button onClick={sendEmail} disabled={loading || !canSend} className="w-full py-2 px-4 bg-brand text-white rounded-lg hover:bg-brand disabled:opacity-50">
          {loading ? "Sending..." : nextNum > 3 ? "All emails sent" : `Send Email ${nextNum} → ${lead.email}`}
        </button>
      ) : (
        <div className="text-sm text-gray-500 bg-gray-50 p-3 rounded">No email address</div>
      )}
      {lead.email && !canSend && nextNum <= 3 && (
        <div className="text-sm text-status-warm bg-status-warm/10 border border-status-warm/20 p-3 rounded">
          Email is blocked until this is an unsuppressed HVAC lead with a real AI score above 50 and an outreach-eligible status.
        </div>
      )}

      {outreachLogs.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-gray-900">Email History</div>
          {outreachLogs.map((log: any) => (
            <div key={log.id} className="bg-white border border-gray-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-medium text-gray-900">{log.message_type || "Email"}</div>
                <div className="text-xs text-gray-500">{fmt(log.sent_at)} {fmtTime(log.sent_at)}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {log.status === "sent" && <span className="text-xs px-2 py-0.5 rounded-full bg-brand-light text-brand-dark font-medium">📤 Sent</span>}
                {log.delivered_at && <span className="text-xs px-2 py-0.5 rounded-full bg-brand-light text-brand-dark font-medium">✓ Delivered</span>}
                {log.opened_at && <span className="text-xs px-2 py-0.5 rounded-full bg-status-warm/10 text-status-warm font-medium">👁️ Opened</span>}
                {log.clicked_at && <span className="text-xs px-2 py-0.5 rounded-full bg-brand-light text-brand-dark font-medium">🔗 Clicked</span>}
                {log.bounced_at && <span className="text-xs px-2 py-0.5 rounded-full bg-status-lost/10 text-status-lost font-medium">⚠️ Bounced</span>}
                {log.complained_at && <span className="text-xs px-2 py-0.5 rounded-full bg-status-lost/10 text-status-lost font-medium">🚫 Complained</span>}
              </div>
              {log.message_body && <div className="text-xs text-gray-600 bg-gray-50 p-2 rounded line-clamp-2">{log.message_body}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ActivityTab({ lead, callLogs, notes, appointments }: any) {
  const [outreachLogs, setOutreachLogs] = useState<any[]>([]);

  useEffect(() => {
    fetchOutreachLogs();
  }, [lead.id]);

  async function fetchOutreachLogs() {
    try {
      const res = await fetch(`/api/email/tracking?leadId=${lead.id}`);
      const data = await res.json();
      setOutreachLogs(data || []);
    } catch (error) {
      console.error("Error fetching outreach logs:", error);
    }
  }

  const allActivities = [
    ...callLogs.map((c: any) => ({ type: "call", timestamp: c.called_at, data: c })),
    ...notes.map((n: any) => ({ type: "note", timestamp: n.created_at, data: n })),
    ...appointments.map((a: any) => ({ type: "meeting", timestamp: a.created_at, data: a })),
    ...outreachLogs.map((e: any) => ({ type: "email", timestamp: e.sent_at, data: e })),
  ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  return (
    <div className="space-y-3">
      {allActivities.length === 0 ? (
        <div className="bg-gray-50 p-6 rounded-lg text-center text-gray-400">
          <div className="text-3xl mb-2">📊</div>
          <div className="text-sm">No activity yet</div>
        </div>
      ) : (
        <div className="space-y-2">
          {allActivities.map((activity: any, i: number) => (
            <div key={`${activity.type}-${i}`} className="bg-white border border-gray-200 rounded-lg p-3 space-y-1">
              <div className="flex items-center gap-2">
                {activity.type === "call" && <span className="text-lg">📞</span>}
                {activity.type === "note" && <span className="text-lg">📝</span>}
                {activity.type === "meeting" && <span className="text-lg">📅</span>}
                {activity.type === "email" && <span className="text-lg">📧</span>}
                <div className="flex-1">
                  <div className="text-sm font-medium text-gray-900">
                    {activity.type === "call" && `Call — ${activity.data.outcome}`}
                    {activity.type === "note" && `Note`}
                    {activity.type === "meeting" && `Meeting Booked`}
                    {activity.type === "email" && `${activity.data.message_type || "Email"}`}
                  </div>
                  <div className="text-xs text-gray-500">{fmt(activity.timestamp)} {fmtTime(activity.timestamp)}</div>
                </div>
                {activity.type === "email" && (
                  <div className="flex gap-1">
                    {activity.data.delivered_at && <span className="text-xs px-1.5 py-0.5 bg-brand-light text-brand-dark rounded">✓</span>}
                    {activity.data.opened_at && <span className="text-xs px-1.5 py-0.5 bg-status-warm/10 text-status-warm rounded">👁️</span>}
                    {activity.data.clicked_at && <span className="text-xs px-1.5 py-0.5 bg-brand-light text-brand-dark rounded">🔗</span>}
                  </div>
                )}
              </div>
              {activity.type === "note" && <div className="text-sm text-gray-600 pl-6">{activity.data.note}</div>}
              {activity.type === "call" && activity.data.notes && <div className="text-sm text-gray-600 pl-6">{activity.data.notes}</div>}
              {activity.type === "email" && activity.data.message_body && <div className="text-xs text-gray-500 pl-6 line-clamp-2">{activity.data.message_body}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RepliesTab({ lead }: { lead: Lead }) {
  const [replyText, setReplyText] = useState("");
  const [classifying, setClassifying] = useState(false);
  const [classification, setClassification] = useState<any>(null);

  async function classifyReply() {
    if (!replyText.trim()) return;
    setClassifying(true);
    try {
      const res = await fetch("/api/ai/classify-reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replyText: replyText.trim(), leadId: lead.id }),
      });
      const data = await res.json();
      setClassification(data);
    } catch (error) {
      alert("Error classifying reply");
    } finally {
      setClassifying(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-brand-light p-4 rounded-lg border border-brand/20 space-y-3">
        <div className="font-semibold text-brand-dark">Classify a Reply</div>
        <textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Paste the email reply from the prospect..." rows={4} className="w-full border rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-blue-300" />
        <button onClick={classifyReply} disabled={classifying || !replyText.trim()} className="w-full py-2 px-4 bg-brand text-white rounded-lg hover:bg-brand disabled:opacity-50 text-sm font-medium">
          {classifying ? "Classifying..." : "🤖 Classify Reply"}
        </button>
      </div>

      {classification && (
        <div className="bg-white border border-gray-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2">
            <div className="text-2xl">
              {classification.category === "Interested" && "🔥"}
              {classification.category === "Asked Price" && "💰"}
              {classification.category === "Send Info" && "📧"}
              {classification.category === "Too Busy" && "⏰"}
              {classification.category === "Not Interested" && "❌"}
              {classification.category === "Wrong Person" && "👤"}
              {classification.category === "Stop" && "🚫"}
              {classification.category === "Question" && "❓"}
            </div>
            <div>
              <div className="font-semibold text-gray-900">{classification.category}</div>
              <div className="text-sm text-gray-600">{classification.recommended_action}</div>
            </div>
          </div>
        </div>
      )}

      <div className="bg-gray-50 p-6 rounded-lg text-center text-gray-400">
        <div className="text-3xl mb-2">💬</div>
        <div className="text-sm">Incoming replies will appear here</div>
      </div>
    </div>
  );
}

function BookingsTab({ lead }: { lead: Lead }) {
  return (
    <div className="space-y-3">
      <div className={`p-4 rounded-lg border ${lead.meeting_booked ? "bg-brand-light border-brand/20" : "bg-status-warm/10 border-status-warm/20"}`}>
        {lead.meeting_booked ? (
          <>
            <div className="font-semibold text-brand-dark">✓ Booked</div>
            {lead.meeting_date && (
              <div className="text-sm text-brand-dark mt-2">
                {new Date(lead.meeting_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="font-semibold text-status-warm">Not Booked</div>
            <a href={CALENDLY_LINK} target="_blank" rel="noopener noreferrer" className="text-sm text-brand-dark hover:underline mt-2 inline-block">
              Send booking link →
            </a>
          </>
        )}
      </div>
    </div>
  );
}

function OnboardingTab({ lead }: { lead: Lead }) {
  return (
    <div className="space-y-3">
      <div className="bg-status-warm/10 p-4 rounded-lg border border-status-warm/20">
        <div className="font-semibold text-status-warm">Onboarding</div>
        <div className="text-sm text-status-warm mt-2">Available after meeting is booked</div>
      </div>
    </div>
  );
}
