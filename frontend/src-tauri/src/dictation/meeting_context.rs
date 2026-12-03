//! Dictation that knows your meetings: when you write or edit by voice, the meetings that match what you said
//! (and the text you selected, such as an email you're replying to) go to the model with your instruction, so
//! "reply with what we agreed on pricing" comes back with the real dates, numbers and names. Everything stays
//! on this computer: it reads the local meeting database and uses the same model as the rest of dictation.

use std::collections::HashSet;

use sqlx::{Row, SqlitePool};

/// Meetings older than this are only used when nothing newer matches well.
const RECENT_DAYS: i64 = 120;
const MAX_MEETINGS_SCANNED: i64 = 300;
const MAX_MEETINGS_USED: usize = 2;
const MAX_CHARS_PER_MEETING: usize = 3_500;

/// One meeting the search can use.
#[derive(Debug, Clone)]
pub struct Candidate {
    pub title: String,
    pub date: String,
    pub age_days: i64,
    pub notes: String,
}

const STOP: &[&str] = &[
    "the", "and", "for", "with", "what", "who", "when", "where", "how", "did", "does", "are", "was", "were", "about",
    "from", "this", "that", "they", "them", "their", "there", "then", "than", "have", "has", "had", "will", "would",
    "could", "should", "can", "just", "also", "into", "onto", "our", "you", "your", "yours", "him", "her", "his",
    "she", "its", "it's", "i'm", "we're", "let", "lets", "let's", "please", "thanks", "thank", "hi", "hello", "dear",
    "reply", "respond", "answer", "write", "draft", "email", "message", "note", "text", "say", "tell", "send", "make",
    "short", "shorter", "longer", "quick", "brief", "polite", "friendly", "formal", "casual", "summary", "summarize",
    "meeting", "meetings", "call", "calls", "chat", "today", "yesterday", "tomorrow", "week", "last", "next", "time",
    "agreed", "said", "talked", "discussed", "mentioned", "decided", "based", "using", "notes", "regards", "best",
    "sincerely", "cheers", "sent", "get", "got", "going", "want", "need", "like", "know", "think", "some", "any",
    "all", "one", "two", "out", "over", "not", "but", "yes", "okay", "sure", "very", "really", "more", "most", "here",
];

/// Lowercase words worth matching on (names, topics, numbers), without filler.
pub fn terms(text: &str) -> HashSet<String> {
    let stop: HashSet<&str> = STOP.iter().copied().collect();
    text.to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '-' || c == '@' || c == '.'))
        .map(|w| w.trim_matches(|c: char| c == '\'' || c == '-' || c == '.'))
        .filter(|w| w.chars().count() >= 3 && !stop.contains(w) && !w.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
        .collect()
}

/// Higher is a better match: title hits count triple, notes hits once, a little extra for recent meetings.
pub fn score(query: &HashSet<String>, candidate: &Candidate) -> f32 {
    if query.is_empty() {
        return 0.0;
    }
    let title = terms(&candidate.title);
    let notes = terms(&candidate.notes);
    let mut hits = 0.0;
    for t in query {
        if title.contains(t) {
            hits += 3.0;
        } else if notes.contains(t) {
            hits += 1.0;
        }
    }
    if hits == 0.0 {
        return 0.0;
    }
    let recency = if candidate.age_days <= 14 {
        1.0
    } else if candidate.age_days <= RECENT_DAYS {
        0.5
    } else {
        0.0
    };
    hits + recency
}

/// The best one or two meetings for this query, as a block for the prompt. None when nothing matches well.
pub fn pick(query_text: &str, candidates: &[Candidate]) -> Option<String> {
    let query = terms(query_text);
    let mut scored: Vec<(f32, &Candidate)> = candidates.iter().map(|c| (score(&query, c), c)).filter(|(s, _)| *s >= 3.0).collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let best = scored.first()?.0;
    let chosen: Vec<&Candidate> = scored
        .iter()
        .take(MAX_MEETINGS_USED)
        .filter(|(s, _)| *s >= best * 0.6)
        .map(|(_, c)| *c)
        .collect();
    let blocks: Vec<String> = chosen
        .iter()
        .map(|c| {
            let notes: String = c.notes.chars().take(MAX_CHARS_PER_MEETING).collect();
            format!("Meeting: {} ({})\n{}", c.title, c.date, notes.trim())
        })
        .collect();
    Some(blocks.join("\n\n---\n\n"))
}

/// Recent meetings with their notes (the user's own notes plus the summary), newest first.
pub async fn load_candidates(pool: &SqlitePool) -> Vec<Candidate> {
    let with_notes = "SELECT m.title, m.created_at, s.result AS summary, n.notes_markdown AS notes \
        FROM meetings m LEFT JOIN summary_processes s ON s.meeting_id = m.id LEFT JOIN meeting_notes n ON n.meeting_id = m.id \
        WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?";
    let without_notes = "SELECT m.title, m.created_at, s.result AS summary, NULL AS notes \
        FROM meetings m LEFT JOIN summary_processes s ON s.meeting_id = m.id \
        WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?";
    let rows = match sqlx::query(with_notes).bind(MAX_MEETINGS_SCANNED).fetch_all(pool).await {
        Ok(rows) => rows,
        Err(_) => match sqlx::query(without_notes).bind(MAX_MEETINGS_SCANNED).fetch_all(pool).await {
            Ok(rows) => rows,
            Err(e) => {
                log::warn!("Dictation: couldn't read meetings for context: {e}");
                return Vec::new();
            }
        },
    };
    let now = chrono::Utc::now();
    rows.into_iter()
        .filter_map(|r| {
            let title: String = r.try_get("title").unwrap_or_default();
            let created: chrono::DateTime<chrono::Utc> = r.try_get("created_at").ok()?;
            let summary = r
                .try_get::<Option<String>, _>("summary")
                .ok()
                .flatten()
                .and_then(|raw| crate::integrations::logic::summary_markdown_from_result(&raw));
            let own = r.try_get::<Option<String>, _>("notes").ok().flatten().filter(|s| !s.trim().is_empty());
            let notes = match (own, summary) {
                (Some(o), Some(s)) => format!("My notes:\n{o}\n\nSummary:\n{s}"),
                (Some(o), None) => format!("My notes:\n{o}"),
                (None, Some(s)) => s,
                (None, None) => return None,
            };
            Some(Candidate {
                title,
                date: created.with_timezone(&chrono::Local).format("%b %-d, %Y").to_string(),
                age_days: (now - created).num_days(),
                notes,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meeting(title: &str, age_days: i64, notes: &str) -> Candidate {
        Candidate { title: title.into(), date: "Dec 1, 2026".into(), age_days, notes: notes.into() }
    }

    #[test]
    fn filler_words_are_not_terms() {
        let t = terms("Reply to Chioma with what we agreed about the pilot pricing, thanks!");
        assert!(t.contains("chioma") && t.contains("pilot") && t.contains("pricing"));
        assert!(!t.contains("reply") && !t.contains("agreed") && !t.contains("the"));
    }

    #[test]
    fn picks_the_matching_meeting() {
        let meetings = vec![
            meeting("Weekly team sync", 2, "Hiring plan, onsite in March."),
            meeting("EMI pilot check-in", 1, "Chioma Okafor: integration starts Dec 14, Q1 budget $12k. Pilot pricing one-pager owed."),
            meeting("Investor update", 30, "Runway and pilot count."),
        ];
        let ctx = pick("reply to Chioma about the pilot pricing", &meetings).expect("a match");
        assert!(ctx.starts_with("Meeting: EMI pilot check-in"));
        assert!(!ctx.contains("Hiring plan"));
    }

    #[test]
    fn nothing_when_no_real_match() {
        let meetings = vec![meeting("Weekly team sync", 2, "Hiring plan, onsite in March.")];
        assert!(pick("make this shorter and friendlier", &meetings).is_none());
        assert!(pick("", &meetings).is_none());
    }

    #[test]
    fn notes_are_trimmed_to_a_budget() {
        let long = "pricing ".repeat(2_000);
        let meetings = vec![meeting("Pricing review", 1, &long)];
        let ctx = pick("pricing review", &meetings).unwrap();
        assert!(ctx.chars().count() < MAX_CHARS_PER_MEETING + 100);
    }
}
