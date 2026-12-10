/** Ask Minuet can change a meeting's notes: "add more detail on pricing", "make it shorter", "translate it". */

/** Fired with { meetingId, question } by the Ask bar under the notes; the assistant panel opens and asks it. */
export const ASK_MEETING_EVENT = 'minuet-ask-meeting';

/** Fired with { meetingId, markdown } when the user applies an edited version; the meeting page saves it. */
export const APPLY_NOTES_EVENT = 'minuet-apply-notes';

const EDIT_VERBS =
  /^(please\s+)?(make|rewrite|re-?write|add|remove|delete|drop|cut|shorten|expand|reorder|reorganize|restructure|turn|change|translate|fix|put|move|split|merge|rename|format|bold|simplify|tighten|clean ?up|condense|summari[sz]e|group|sort)\b/i;
const NOTES_WORDS = /\b(notes?|summary|section|bullets?|headings?|next steps|action items)\b/i;

/** True when a question asks to change the notes rather than ask about the meeting. */
export function isNotesEdit(question: string): boolean {
  const q = question.trim();
  if (!q || q.endsWith('?')) return false;
  return EDIT_VERBS.test(q) || (/\b(in|to|from) the notes\b/i.test(q) && NOTES_WORDS.test(q));
}

export function notesEditPrompt(notes: string, request: string): string {
  return [
    'Change these meeting notes as asked. Keep everything that the request does not change, keep names, numbers and dates exactly as they are, and add facts only from the meeting material above.',
    'Reply with the complete updated notes in Markdown and nothing else: no introduction, no explanation, no code fences.',
    `Request: ${request.trim()}`,
    `<current_notes>\n${notes}\n</current_notes>`,
  ].join('\n\n');
}

/** Strips a code fence or a "Here are the updated notes:" line a model sometimes adds. */
export function cleanEditedNotes(reply: string): string {
  let text = reply.trim();
  const fence = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
  if (fence) text = fence[1].trim();
  text = text.replace(/^(here (is|are)|sure|okay|updated notes)[^\n]*:\s*\n+/i, '');
  return text.trim();
}
