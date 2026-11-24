import type { Recipe } from './types';

/**
 * Recipes are saved prompts you run with "/" in Ask Minuet, grouped by when they help. Written for
 * Minuet; the idea of a shared prompt library comes from Granola's Recipes.
 */
export const BUILT_IN_RECIPES: Recipe[] = [
  {
    slug: 'prep',
    name: 'Prep me',
    stage: 'before',
    description: 'What to know before meeting these people again',
    prompt:
      'Prepare me for my next conversation with the people in these meetings. Cover: who they are and their role if stated, what we discussed last time, what I promised them, what they promised me, open questions, and 3 smart questions to ask. Keep it under 250 words.',
  },
  {
    slug: 'open-loops',
    name: 'Open loops',
    stage: 'before',
    description: 'Everything still unresolved',
    prompt: 'List every unresolved question, pending decision and unfinished commitment across these meetings. Group by person. Mark anything overdue.',
  },
  {
    slug: 'tldr',
    name: 'TL;DR',
    stage: 'during',
    description: 'The meeting in five lines',
    prompt: 'Give me the meeting in at most five bullet points: the point of the meeting, what was decided, and what happens next.',
  },
  {
    slug: 'what-did-i-miss',
    name: 'What did I miss?',
    stage: 'during',
    description: 'Catch up on the last part',
    prompt: 'Summarize the last part of the transcript as if I just walked back in: what was said, by whom, and anything I need to respond to.',
  },
  {
    slug: 'follow-up',
    name: 'Follow-up email',
    stage: 'after',
    description: 'A ready-to-send recap for attendees',
    prompt:
      'Write a short follow-up email from me to the attendees. Thank them in one line, recap decisions, list next steps with owners and dates, and end with one clear ask. Plain text, no subject-line fluff, under 180 words. Start with "Subject:" on the first line.',
  },
  {
    slug: 'actions',
    name: 'List actions',
    stage: 'after',
    description: 'Who does what, by when',
    prompt: 'List every action item as "- [owner] task (due date if stated)". Put my own items first. Only include things someone actually agreed to.',
  },
  {
    slug: 'decisions',
    name: 'Decision log',
    stage: 'after',
    description: 'Decisions and the reasons behind them',
    prompt: 'List the decisions made, each with the reason given and who made it. Then list anything that was discussed but explicitly not decided.',
  },
  {
    slug: 'project-plan',
    name: 'Draft project plan',
    stage: 'after',
    description: 'Turn the discussion into a plan',
    prompt: 'Draft a simple project plan from this discussion: goal, milestones with owners and rough dates, risks, and the first three steps for this week.',
  },
  {
    slug: 'coach',
    name: 'Coach me',
    stage: 'after',
    description: 'Honest feedback on how I ran it',
    prompt:
      'Give me candid, specific feedback on how I ("Me" in the transcript) ran this conversation: talk ratio, questions I asked or missed, clarity, and one thing to do differently next time. Quote short moments as evidence.',
  },
  {
    slug: 'crm',
    name: 'CRM update',
    stage: 'after',
    description: 'Notes for your CRM or deal tracker',
    prompt:
      'Write a CRM note: company, people and roles, their needs and pain points, budget or timing signals, objections, competitors mentioned, stage, and next step with date. Only include what was said.',
  },
  {
    slug: 'weekly',
    name: 'My week',
    stage: 'anytime',
    description: 'Recap of this week across meetings',
    prompt: 'Recap my week from these meetings: the main themes, decisions, what I committed to, and what I should focus on next week.',
  },
  {
    slug: 'commitments',
    name: 'What I owe',
    stage: 'anytime',
    description: 'Everything I promised people',
    prompt: 'List everything I personally committed to in these meetings, who I owe it to, and the due date if one was given. Newest first.',
  },
];

export const STAGE_LABELS: Record<Recipe['stage'], string> = {
  before: 'Before the meeting',
  during: 'During the meeting',
  after: 'After the meeting',
  anytime: 'Across meetings',
};

export function findRecipe(slug: string, custom: Recipe[]): Recipe | undefined {
  return custom.find((r) => r.slug === slug) ?? BUILT_IN_RECIPES.find((r) => r.slug === slug);
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'recipe';
}
