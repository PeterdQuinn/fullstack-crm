export interface Lead {
  id: string;
  business_name: string;
  owner_name: string;
  contact_name?: string;
  phone: string;
  email?: string;
  website?: string;
  address?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  niche: string;
  industry?: string;
  employees?: string;
  annual_revenue?: string;
  founded_year?: string;
  short_description?: string;
  technologies?: string;
  keywords?: string;
  linkedin_url?: string;
  facebook_url?: string;
  twitter_url?: string;
  instagram_url?: string;
  yelp_url?: string;
  apollo_account_id?: string;
  current_software?: string;
  monthly_spend_estimate?: string;
  status: LeadStatus;
  last_called_at?: string;
  next_follow_up_at?: string;
  meeting_booked: boolean;
  meeting_date?: string;
  opt_out?: boolean;
  bounced?: boolean;
  complained?: boolean;
  email_sent_count?: number;
  contact_basis?: string | null;
  outreach_priority?: boolean;
  last_outreach_skip_reason?: string | null;
  last_outreach_checked_at?: string | null;
  created_at: string;
  updated_at: string;
}

// MUST stay in sync with the leads_status_check CHECK constraint in
// supabase/schema.sql and migrations/003_leads_status_constraint.sql.
// This union previously listed 7 of the 29 permitted values, so most statuses
// the app actually writes ("Ready for Outreach", "Email 1 Sent",
// "Booking Link Sent", "Do Not Contact", ...) were type errors waiting to
// happen and every consumer had to cast around it.
export type LeadStatus =
  // Pre-outreach / discovery
  | "New"
  | "Needs Data"
  | "Bad Data"
  | "Ready for AI Summary"
  | "Scored"
  | "Ready for Outreach"
  // Email sequence
  | "Email 1 Sent"
  | "Email 2 Sent"
  | "Email 3 Sent"
  | "Bad Email"
  // DM sequence
  | "DM Needed"
  | "DM Sent"
  // Calling
  | "Call Needed"
  | "Called"
  | "No Answer"
  // Follow-up
  | "Follow-Up"
  | "Follow-Up Scheduled"
  | "Needs Follow-Up"
  // Reply handling / booking
  | "Replied"
  | "Interested"
  | "Booking Link Sent"
  | "Booked"
  // Post-booking
  | "Onboarding Sent"
  | "Onboarding Completed"
  // Terminal
  | "Won"
  | "Lost"
  | "Dead"
  | "No Response"
  | "Do Not Contact";

export type CallOutcome =
  | "No answer"
  | "Left voicemail"
  | "Spoke with gatekeeper"
  | "Spoke with owner"
  | "Callback requested"
  | "Not interested"
  | "Interested"
  | "Booked meeting";

export interface CallLog {
  id: string;
  lead_id: string;
  called_at: string;
  outcome: CallOutcome;
  notes?: string;
  current_software?: string;
  client_acquisition_method?: string;
  pain_point?: string;
  next_follow_up_at?: string;
  created_at: string;
}

export interface LeadNote {
  id: string;
  lead_id: string;
  note: string;
  created_at: string;
}

export interface Appointment {
  id: string;
  lead_id: string;
  meeting_date: string;
  meeting_time: string;
  google_event_id?: string;
  notes?: string;
  created_at: string;
}

// Every value the DB permits, in pipeline order. Drives the status dropdowns.
export const LEAD_STATUSES: LeadStatus[] = [
  "New", "Needs Data", "Bad Data", "Ready for AI Summary", "Scored", "Ready for Outreach",
  "Email 1 Sent", "Email 2 Sent", "Email 3 Sent", "Bad Email",
  "DM Needed", "DM Sent",
  "Call Needed", "Called", "No Answer",
  "Follow-Up", "Follow-Up Scheduled", "Needs Follow-Up",
  "Replied", "Interested", "Booking Link Sent", "Booked",
  "Onboarding Sent", "Onboarding Completed",
  "Won", "Lost", "Dead", "No Response", "Do Not Contact",
];

export const CALL_OUTCOMES: CallOutcome[] = [
  "No answer", "Left voicemail", "Spoke with gatekeeper", "Spoke with owner",
  "Callback requested", "Not interested", "Interested", "Booked meeting"
];

// Status colors now live in lib/status-colors.ts (single source of truth,
// covers every status in the schema). Use getStatusStyle() there.

export interface LeadAISummary {
  id: string;
  lead_id: string;
  main_pain_point?: string;
  pain_reason?: string;
  best_attack_angle?: string;
  recommended_first_message?: string;
  recommended_follow_up?: string;
  lead_score?: number;
  confidence_level?: "low" | "medium" | "high";
  missing_data_needed?: string[];
  created_at: string;
  updated_at: string;
}

export interface LeadSocial {
  id: string;
  lead_id: string;
  platform: string;
  url?: string;
  username?: string;
  is_active: boolean;
  last_post_date?: string;
  followers_count?: number;
  last_checked_at?: string;
  created_at: string;
}

export interface OutreachLog {
  id: string;
  lead_id: string;
  channel: string;
  direction?: string;
  message_type?: string;
  subject?: string;
  message_body?: string;
  status?: string;
  provider?: string;
  provider_message_id?: string;
  sent_at?: string;
  delivered_at?: string;
  opened_at?: string;
  clicked_at?: string;
  replied_at?: string;
  bounced_at?: string;
  failed_at?: string;
  created_at: string;
}

export interface FollowUpTask {
  id: string;
  lead_id: string;
  outreach_log_id?: string;
  task_type: string;
  due_at: string;
  status: "pending" | "completed" | "skipped" | "cancelled";
  notes?: string;
  completed_at?: string;
  created_at: string;
}

export interface BookingTracker {
  id: string;
  lead_id: string;
  booking_status?: string;
  booking_link_sent_at?: string;
  booked_at?: string;
  call_time?: string;
  no_show: boolean;
  onboarding_sent: boolean;
  onboarding_completed: boolean;
  created_at: string;
  updated_at: string;
}

export const GUIDED_QUESTIONS = [
  "What software are you currently using to run your jobs and bookings?",
  "How many different tools are you paying for right now — like scheduling, invoicing, CRM, anything like that?",
  "What are you paying total across all of those every month?",
  "If you stopped paying tomorrow, would you lose access to all of that?",
  "How long have you been on [software]? Has the price gone up since you started?",
  "What's the most frustrating part about how your operation runs right now?",
  "If you had a system built exactly for your business that you owned outright — no monthly fees — what would that be worth to you?",
];

export const POSITIONING_LINES = [
  "We're based right here in Arizona — we're not a national SaaS company, we're local.",
  "We've built custom systems for landscapers, HVAC, plumbers, roofers, towing companies — businesses exactly like yours.",
  "Every system we build is owned 100% by the client. No subscriptions, no lock-in, no vendor telling you what you can and can't do.",
  "Most owners we talk to are spending $300 to $700 a month on software they'll never own. That's $4,000 to $8,000 a year, every year, forever.",
  "We build it once, you own it forever. Your monthly cost drops to $99 to $199 for hosting. That's it.",
  "The average client breaks even in under two years — and after that it's pure savings.",
];
