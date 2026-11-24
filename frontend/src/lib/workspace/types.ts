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
};

export type PendingEvent = MeetingLink & { startedAt: string };

export type Folder = { id: string; name: string; meetingIds: string[]; createdAt: string };

export type ChatMessage = { role: 'user' | 'assistant'; text: string; at: string; recipe?: string };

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
