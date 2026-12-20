"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";

interface Lead {
  id: string;
  business_name: string;
  contact_name?: string;
  email?: string;
  status: string;
  onboarding_sent: boolean;
  onboarding_completed: boolean;
}

export default function OnboardingPage() {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchLeads();
  }, []);

  async function fetchLeads() {
    try {
      setError("");
      const response = await fetch("/api/crm/onboarding-queue");
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "Failed to load onboarding queue");
      setLeads(data || []);
    } catch (error) {
      console.error("Error:", error);
      setError(error instanceof Error ? error.message : "Failed to load onboarding queue");
    } finally {
      setLoading(false);
    }
  }

  async function markOnboardingSent(leadId: string) {
    try {
      setError("");
      const response = await fetch("/api/crm/onboarding-sent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "Failed to mark onboarding sent");
      await fetchLeads();
    } catch (error) {
      console.error("Error:", error);
      setError(error instanceof Error ? error.message : "Failed to mark onboarding sent");
    }
  }

  async function markOnboardingCompleted(leadId: string) {
    try {
      setError("");
      const response = await fetch("/api/crm/onboarding-completed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "Failed to complete onboarding");
      await fetchLeads();
    } catch (error) {
      console.error("Error:", error);
      setError(error instanceof Error ? error.message : "Failed to complete onboarding");
    }
  }

  return (
    <div style={{ padding: "20px", fontFamily: "system-ui, sans-serif", maxWidth: "1200px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "30px", borderBottom: "2px solid #e5e7eb", paddingBottom: "20px" }}>
        <div><p className="text-xs font-semibold uppercase tracking-widest text-sky-700">Full Stack Services</p><h1 style={{ margin: 0, fontSize: "28px" }}>Client onboarding</h1></div>
        <button onClick={() => router.back()} style={{ padding: "12px 16px", minHeight: "44px", backgroundColor: "#6b7280", color: "white", border: "none", borderRadius: "6px", cursor: "pointer" }}>← Back</button>
      </div>

      <section className="mb-6 rounded-2xl bg-slate-950 p-6 text-white">
        <h2 className="text-xl font-bold">Deploy a repeatable lead response system</h2>
        <p className="mt-2 text-sm text-slate-300">Use the existing HighLevel account snapshot. A booking alone is not an agreement to provision or bill a client.</p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["01 · Confirm", "Confirm signed scope, account ownership and client approval."],
            ["02 · Configure", "Create a separate client location, load approved snapshot assets and replace agency-specific values."],
            ["03 · Connect", "Connect the client's sender, phone, calendar, domain and consent settings."],
            ["04 · Validate", "Test intake, reply, suppression, booking, reminders and owner alerts before activation."],
          ].map(([title, description]) => <div key={title} className="rounded-xl border border-slate-700 bg-slate-900 p-4"><h3 className="font-semibold text-sky-200">{title}</h3><p className="mt-2 text-sm text-slate-300">{description}</p></div>)}
        </div>
        <div className="mt-5 flex flex-wrap gap-3">
          <a href="https://app.gohighlevel.com/snapshots" target="_blank" rel="noopener noreferrer" className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white">Account snapshots</a>
          <a href="https://app.gohighlevel.com/accounts" target="_blank" rel="noopener noreferrer" className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-white">Client accounts</a>
          <a href="https://app.gohighlevel.com/affiliate_portal/terms-and-conditions" target="_blank" rel="noopener noreferrer" className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-white">Affiliate portal (admin)</a>
        </div>
        <div className="mt-5 rounded-xl border border-slate-700 bg-slate-900 p-4">
          <h3 className="font-semibold text-white">Client-owned HighLevel account</h3>
          <p className="mt-1 text-sm text-slate-300">If a client prefers to own their HighLevel subscription, share the referral link below instead of creating a managed location. Full Stack Services may earn a commission on qualifying subscriptions. The client chooses their plan and accepts HighLevel's terms directly.</p>
          <a href="https://www.gohighlevel.com/?fp_ref=full-stack-services-llc64" target="_blank" rel="noopener noreferrer sponsored" className="mt-3 inline-flex rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white">HighLevel referral signup</a>
          <p className="mt-2 break-all text-xs text-slate-400">https://www.gohighlevel.com/?fp_ref=full-stack-services-llc64</p>
        </div>
        <p className="mt-3 text-xs text-slate-400">The account snapshots, client accounts, and affiliate portal above are administrative links, not client invitations.</p>
      </section>
      {error && <p style={{ color: "#b91c1c", background: "#fee2e2", padding: "12px", borderRadius: "6px" }}>{error}</p>}
      {loading ? (
        <p>Loading...</p>
      ) : leads.length === 0 ? (
        <p style={{ color: "#6b7280" }}>No onboarding needed</p>
      ) : (
        <div style={{ display: "grid", gap: "12px" }}>
          {leads.map((lead) => (
            <div key={lead.id} style={{ padding: "16px", backgroundColor: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: "8px", display: "grid", gridTemplateColumns: "1fr auto", gap: "16px", alignItems: "center" }}>
              <div>
                <div style={{ fontWeight: "600", fontSize: "16px", marginBottom: "4px" }}>
                  {lead.business_name}
                </div>
                <div style={{ fontSize: "13px", color: "#6b7280" }}>
                  {lead.email || "No email"}
                </div>
              </div>
              <div style={{ display: "grid", gap: "8px" }}>
                {!lead.onboarding_sent && (
                  <button
                    onClick={() => { if (window.confirm("Confirm the onboarding information was actually sent to this client. This only records the status; it does not send an email.")) void markOnboardingSent(lead.id); }}
                    style={{
                      padding: "12px 16px", minHeight: "44px",
                      backgroundColor: "#3b82f6",
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "13px",
                      fontWeight: "500",
                    }}
                  >
                    Record onboarding sent
                  </button>
                )}
                {lead.onboarding_sent && !lead.onboarding_completed && (
                  <button
                    onClick={() => { if (window.confirm("Confirm the client onboarding and acceptance checks have been completed.")) void markOnboardingCompleted(lead.id); }}
                    style={{
                      padding: "12px 16px", minHeight: "44px",
                      backgroundColor: "#10b981",
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "13px",
                      fontWeight: "500",
                    }}
                  >
                    Mark verified complete
                  </button>
                )}
                {lead.onboarding_completed && (
                  <div style={{ padding: "12px 16px", minHeight: "44px", backgroundColor: "#d1fae5", color: "#065f46", borderRadius: "6px", fontSize: "13px", fontWeight: "500", textAlign: "center" }}>
                    ✓ Done
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
