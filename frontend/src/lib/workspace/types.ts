export type Attendee = {
  email: string;
  name: string | null;
  organizer?: boolean;
  self?: boolean;
  responseStatus?: string | null;
};

export type CalendarEvent = {
  /** Stable across refreshes: source + event id + start. */
  key: string;
  source: 'calla' | 'ical';
  sourceLabel: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  meetingUrl: string | null;
  description: string | null;
  organizerEmail: string | null;
  attendees: Attendee[];
  /** Set when the event is a Calla booking: who booked and what they answered on the booking form. */
  calla?: CallaBooking;
};

export type CallaBooking = {
  bookingUid: string;
  bookingUrl: string;
  eventTypeTitle: string | null;
  guests: { name: string; email: string }[];
  answers: { label: string; value: string }[];
};

export type CallaConnection = { apiKey: string; account: string; baseUrl: string; connectedAt: string };

export type IcalFeed = { id: string; label: string; url: string; provider: 'google' | 'outlook' | 'icloud' | 'other' };

export type CalendarSettings = {
  calla: CallaConnection | null;
  icalFeeds: IcalFeed[];
  remindMinutesBefore: number;
  remindersOn: boolean;
};

export type CalendarCache = { events: CalendarEvent[]; fetchedAt: string | null; errors: string[] };

/** What Minuet knows about the calendar event a recording belongs to. */
export type MeetingLink = {
  eventKey: string;
  title: string;
  start: string;
  end: string;
  attendees: Attendee[];
  meetingUrl: string | null;
  calla?: CallaBooking;
};

export type PendingEvent = MeetingLink & { startedAt: string };

export type Folder = { id: string; name: string; meetingIds: string[]; createdAt: string };

export type ChatMessage = {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  recipe?: string;
  /** An edited version of the meeting's notes, offered with Apply to notes. */
  notesEdit?: boolean;
  /** Set once applied, so the button shows it. */
  applied?: boolean;
};

export type ChatThread = { id: string; scope: 'all' | 'meeting' | 'folder'; scopeId?: string; messages: ChatMessage[] };

export type RecipeStage = 'before' | 'during' | 'after' | 'anytime';

export type Recipe = {
  slug: string;
  name: string;
  stage: RecipeStage;
  description: string;
  prompt: string;
  custom?: boolean;
};

export type AgentSetting = { auto: boolean };

export type AgentRun = { at: string; output: string; model?: string };

export type ActionItem = {
  id: string;
  text: string;
  owner: string | null;
  due: string | null;
  meetingId: string;
  meetingTitle: string;
  done: boolean;
  createdAt: string;
  /** Promise keeper: the calendar day it is due (YYYY-MM-DD), worked out from what was said in the meeting. */
  dueAt?: string | null;
  /** When the meeting happened, for counting "Friday" and "next week" from the right day. */
  meetingAt?: string;
  doneAt?: string | null;
  /** The day Minuet last reminded you about it (YYYY-MM-DD). */
  remindedOn?: string | null;
  /** A follow-up email Minuet drafted once it went overdue. */
  draft?: { kind: 'nudge' | 'update'; subject: string; body: string; at: string } | null;
};

/** The full meeting as the Rust side returns it (assistant_load_meeting). */
export type MeetingBundle = {
  id: string;
  title: string;
  started_at: string;
  date: string;
  duration_minutes: number | null;
  summary_markdown: string | null;
  notes_markdown: string | null;
  action_items: string[];
  transcript: { at: string; speaker: string | null; text: string }[];
};

export type MeetingListItem = { id: string; title: string; started_at: string };

export type PrivacySettings = {
  /** Lets Ask, recipes and agents use a cloud summary model. Off by default. */
  allowCloudAI: boolean;
  /**
   * With free cloud notes on Cloudflare: Ask, recipes and agents use that same account instead of the large
   * local model (which took 1.5-3 GB of memory for a long time after every meeting). Missing means on.
   */
  cloudflareForAgents?: boolean;
  /** Strips emails, phone, card and ID numbers before notes go to a cloud model. */
  redactForCloud: boolean;
  /** Delete transcripts (not notes) after this many days. 0 keeps them. */
  transcriptRetentionDays: number;
  lastPurgeAt: string | null;
  /** Ask for Windows Hello when Minuet opens and after it sits idle. */
  appLock?: boolean;
  /** Minutes of no use before the lock comes back. */
  lockAfterMinutes?: number;
};

export type Profile = {
  name: string;
  role: string;
  company: string;
  /** What you work on and how you like notes written. Added to every AI request. */
  about: string;
};

export type SharingSettings = {
  /** Slack incoming webhook URL (https://hooks.slack.com/...). */
  slackWebhook: string;
  /** Called with the note when a meeting's notes are ready. */
  webhooks: string[];
  notifiedMeetings: string[];
};

export type DecisionEntry = { title: string; at: string; decisions: string[] };

export type DecisionConflict = {
  id: string;
  meetingId: string;
  meetingTitle: string;
  at: string;
  decision: string;
  earlier: { meetingId: string; title: string; at: string; decision: string };
  why: string;
  dismissed: boolean;
};
