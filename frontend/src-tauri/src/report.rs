//! Weekly meeting report: how much of the week went to meetings, how much of each one you talked, and which
//! ones could have been an email or a recorded update. Everything is worked out from the local database.

use serde::Serialize;
use sqlx::{Row, SqlitePool};

/// One person carried at least this share of the talking.
const ONE_WAY_SHARE: f64 = 0.8;
/// Meetings shorter than this are never flagged.
const FLAG_MIN_MINUTES: f64 = 15.0;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MeetingStats {
    pub id: String,
    pub title: String,
    pub started_at: String,
    pub minutes: f64,
    /// Seconds of speech from you, and from everyone else.
    pub my_talk_secs: f64,
    pub their_talk_secs: f64,
    pub speakers: usize,
    pub decisions: usize,
    pub next_steps: usize,
    /// Why this one might not have needed a meeting; None when it looked worth it.
    pub could_be_async: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WeekReport {
    pub from: String,
    pub to: String,
    pub meetings: Vec<MeetingStats>,
    pub total_minutes: f64,
    pub my_talk_share: Option<f64>,
}

/// Counts the list items under headings whose name contains one of the words (summary Markdown).
pub fn items_under(md: &str, words: &[&str]) -> usize {
    let mut inside = false;
    let mut count = 0;
    for line in md.lines() {
        let t = line.trim();
        let heading = t.starts_with('#') || (t.starts_with("**") && t.ends_with("**") && t.len() > 4);
        if heading {
            let h = t.trim_start_matches('#').trim_matches('*').trim().to_lowercase();
            inside = words.iter().any(|w| h.contains(w));
            continue;
        }
        if !inside {
            continue;
        }
        let item = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")).or_else(|| t.strip_prefix("• ")).or_else(|| {
            let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
            (digits > 0 && (t[digits..].starts_with(". ") || t[digits..].starts_with(") "))).then(|| &t[digits + 2..])
        });
        if let Some(item) = item {
            let item = item.trim_start_matches("[ ] ").trim_start_matches("[x] ").trim();
            let empty = item.is_empty() || ["none", "n/a", "none.", "no decisions", "nothing"].contains(&item.to_lowercase().as_str());
            if !empty {
                count += 1;
            }
        }
    }
    count
}

/// The reason a meeting could have been async, from its shape. Only meetings with notes are judged on
/// decisions and next steps, so a meeting without a summary is never called empty.
pub fn async_reason(minutes: f64, my: f64, their: f64, speakers: usize, has_summary: bool, decisions: usize, next_steps: usize) -> Option<String> {
    if minutes < FLAG_MIN_MINUTES {
        return None;
    }
    let total = my + their;
    if total > 60.0 && speakers <= 2 {
        let top = my.max(their) / total;
        if top >= ONE_WAY_SHARE {
            let who = if my >= their { "You" } else { "One side" };
            return Some(format!("{who} did {:.0}% of the talking. A written or recorded update might do.", top * 100.0));
        }
    }
    if has_summary && decisions == 0 && next_steps == 0 {
        return Some("No decisions or next steps came out of it.".into());
    }
    None
}

pub async fn build(pool: &SqlitePool, from: &str, to: &str) -> Result<WeekReport, String> {
    let meetings = sqlx::query(
        "SELECT m.id, m.title, m.created_at, s.result AS summary FROM meetings m \
         LEFT JOIN summary_processes s ON s.meeting_id = m.id \
         WHERE m.deleted_at IS NULL AND julianday(m.created_at) >= julianday(?) AND julianday(m.created_at) < julianday(?) ORDER BY m.created_at",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Couldn't read meetings: {e}"))?;

    let mut out = Vec::with_capacity(meetings.len());
    for m in meetings {
        let id: String = m.try_get("id").unwrap_or_default();
        let created: chrono::DateTime<chrono::Utc> = match m.try_get("created_at") {
            Ok(c) => c,
            Err(_) => continue,
        };
        let summary = m
            .try_get::<Option<String>, _>("summary")
            .ok()
            .flatten()
            .and_then(|raw| crate::integrations::logic::summary_markdown_from_result(&raw));
        let lines = sqlx::query("SELECT speaker, audio_start_time, audio_end_time FROM transcripts WHERE meeting_id = ?")
            .bind(&id)
            .fetch_all(pool)
            .await
            .unwrap_or_default();
        let (mut my, mut their) = (0.0f64, 0.0f64);
        let (mut first, mut last) = (f64::MAX, 0.0f64);
        let mut voices = std::collections::HashSet::new();
        for l in &lines {
            let (Some(start), Some(end)) = (
                l.try_get::<Option<f64>, _>("audio_start_time").ok().flatten(),
                l.try_get::<Option<f64>, _>("audio_end_time").ok().flatten(),
            ) else {
                continue;
            };
            let length = (end - start).clamp(0.0, 120.0);
            first = first.min(start);
            last = last.max(end);
            let speaker = l.try_get::<Option<String>, _>("speaker").ok().flatten().unwrap_or_default();
            if speaker == "mic" {
                my += length;
            } else {
                their += length;
            }
            if !speaker.is_empty() {
                voices.insert(if speaker == "system" { "system:0".to_string() } else { speaker });
            }
        }
        let minutes = if last > first { (last - first) / 60.0 } else { 0.0 };
        let (decisions, next_steps) = summary
            .as_deref()
            .map(|md| (items_under(md, &["decision", "agreed"]), items_under(md, &["next step", "action item", "to-do", "todo", "follow-up", "follow up"])))
            .unwrap_or((0, 0));
        let could_be_async = async_reason(minutes, my, their, voices.len(), summary.is_some(), decisions, next_steps);
        out.push(MeetingStats {
            id,
            title: m.try_get::<String, _>("title").unwrap_or_default(),
            started_at: created.to_rfc3339(),
            minutes: (minutes * 10.0).round() / 10.0,
            my_talk_secs: my.round(),
            their_talk_secs: their.round(),
            speakers: voices.len(),
            decisions,
            next_steps,
            could_be_async,
        });
    }
    let total_minutes = out.iter().map(|m| m.minutes).sum::<f64>();
    let (my, all) = out.iter().fold((0.0, 0.0), |(a, b), m| (a + m.my_talk_secs, b + m.my_talk_secs + m.their_talk_secs));
    Ok(WeekReport {
        from: from.to_string(),
        to: to.to_string(),
        meetings: out,
        total_minutes,
        my_talk_share: (all > 0.0).then(|| my / all),
    })
}

/// Meetings between two instants (RFC 3339, "to" not included).
#[tauri::command]
pub async fn report_week(state: tauri::State<'_, crate::state::AppState>, from: String, to: String) -> Result<WeekReport, String> {
    let parse = |s: &str| chrono::DateTime::parse_from_rfc3339(s).map(|d| d.with_timezone(&chrono::Utc)).map_err(|_| "Pick a valid week.".to_string());
    let (from_at, to_at) = (parse(&from)?, parse(&to)?);
    if to_at <= from_at || (to_at - from_at).num_days() > 62 {
        return Err("Pick a valid week.".into());
    }
    // julianday() compares instants whatever layout a row was saved in (space or T, with or without fractions).
    let fmt = |d: chrono::DateTime<chrono::Utc>| d.format("%Y-%m-%d %H:%M:%S").to_string();
    build(state.db_manager.pool(), &fmt(from_at), &fmt(to_at)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_real_items_only() {
        let md = "## Decisions\n- Ship on Friday\n- None\n\n## Next steps\n1. Yash: send pricing\n2) Chioma: intro\n\n## Notes\n- not counted";
        assert_eq!(items_under(md, &["decision"]), 1);
        assert_eq!(items_under(md, &["next step"]), 2);
        assert_eq!(items_under("## Decisions\n- None", &["decision"]), 0);
    }

    #[test]
    fn flags_one_way_and_empty_meetings() {
        assert!(async_reason(30.0, 1500.0, 120.0, 2, true, 1, 1).unwrap().starts_with("You did 93%"));
        assert!(async_reason(30.0, 100.0, 1400.0, 2, true, 1, 1).unwrap().starts_with("One side"));
        assert_eq!(async_reason(30.0, 600.0, 700.0, 2, true, 0, 0).as_deref(), Some("No decisions or next steps came out of it."));
    }

    #[test]
    fn leaves_good_short_and_unsummarized_meetings_alone() {
        assert_eq!(async_reason(30.0, 600.0, 700.0, 2, true, 2, 1), None);
        assert_eq!(async_reason(10.0, 900.0, 10.0, 2, true, 0, 0), None);
        assert_eq!(async_reason(30.0, 600.0, 700.0, 2, false, 0, 0), None);
        // Several voices on the call: one-way talk isn't judged from Me vs Them alone.
        assert_eq!(async_reason(30.0, 100.0, 1400.0, 4, true, 1, 0), None);
    }
}
