//! Brings past meetings in from other note takers. The app reads and parses the exported files (Granola Markdown,
//! Otter TXT, SRT or VTT captions, plain text); this saves one parsed meeting: its date, notes and transcript lines.

use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use sqlx::Connection;
use tauri::{AppHandle, Runtime};
use uuid::Uuid;

use crate::state::AppState;

const MAX_SEGMENTS: usize = 20_000;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 500;
const MAX_NOTES: usize = 400_000;

#[derive(Debug, serde::Serialize)]
pub struct PickedFile {
    pub name: String,
    pub text: String,
}

/// Opens a file picker for exported notes and transcripts and returns their text. Files the app can't read as
/// text, or bigger than 8 MB, are skipped with a note in the list of problems.
#[tauri::command]
pub async fn import_pick_files<R: Runtime>(app: AppHandle<R>) -> Result<(Vec<PickedFile>, Vec<String>), String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose exported notes or transcripts")
            .add_filter("Notes and transcripts", &["md", "markdown", "txt", "srt", "vtt"])
            .blocking_pick_files()
    })
    .await
    .map_err(|e| format!("The file picker failed: {e}"))?;
    let Some(paths) = picked else { return Ok((Vec::new(), Vec::new())) };
    let mut files = Vec::new();
    let mut problems = Vec::new();
    for path in paths.into_iter().take(MAX_FILES) {
        let Ok(path) = path.into_path() else {
            problems.push("A selected item isn't a file on this computer.".to_string());
            continue;
        };
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        match std::fs::metadata(&path) {
            Ok(m) if m.len() > MAX_FILE_BYTES => {
                problems.push(format!("{name} is larger than 8 MB."));
                continue;
            }
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                continue;
            }
            _ => {}
        }
        match std::fs::read(&path) {
            Ok(bytes) => match String::from_utf8(bytes) {
                Ok(text) => files.push(PickedFile { name, text }),
                Err(e) => files.push(PickedFile { name, text: String::from_utf8_lossy(e.as_bytes()).into_owned() }),
            },
            Err(e) => problems.push(format!("{name}: {e}")),
        }
    }
    Ok((files, problems))
}

#[derive(Debug, Deserialize)]
pub struct ImportedSegment {
    pub text: String,
    /// Seconds from the start of the meeting, when the export has times.
    pub start_secs: Option<f64>,
    pub end_secs: Option<f64>,
    /// "mic" (Me), "system" (Them) or a person's name.
    pub speaker: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImportedMeeting {
    pub title: String,
    /// RFC 3339; falls back to now.
    pub started_at: Option<String>,
    pub notes_markdown: Option<String>,
    pub segments: Vec<ImportedSegment>,
    /// "granola", "otter", "captions" or "text", for the activity log.
    pub source: String,
}

fn clean_speaker(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    Some(s.chars().take(60).collect())
}

/// Saves one imported meeting and returns its id. Notes become the meeting's summary.
#[tauri::command]
pub async fn import_meeting<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting: ImportedMeeting,
) -> Result<String, String> {
    let title: String = meeting.title.trim().chars().take(200).collect();
    let title = if title.is_empty() { "Imported meeting".to_string() } else { title };
    let started: DateTime<Utc> = meeting
        .started_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(Utc::now);
    let notes = meeting
        .notes_markdown
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| n.chars().take(MAX_NOTES).collect::<String>());
    let segments: Vec<&ImportedSegment> = meeting.segments.iter().filter(|s| !s.text.trim().is_empty()).take(MAX_SEGMENTS).collect();
    if notes.is_none() && segments.is_empty() {
        return Err(format!("\"{title}\" has no notes or transcript to import."));
    }

    let pool = state.db_manager.pool();
    let meeting_id = format!("meeting-{}", Uuid::new_v4());
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;

    sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at, folder_path) VALUES (?, ?, ?, ?, NULL)")
        .bind(&meeting_id)
        .bind(&title)
        .bind(started)
        .bind(Utc::now())
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Couldn't save \"{title}\": {e}"))?;

    for (i, segment) in segments.iter().enumerate() {
        let start = segment.start_secs.filter(|s| s.is_finite() && *s >= 0.0).unwrap_or(i as f64);
        let end = segment.end_secs.filter(|e| e.is_finite() && *e >= start).unwrap_or(start);
        let clock = (started + Duration::milliseconds((start * 1000.0) as i64)).format("%H:%M:%S").to_string();
        sqlx::query(
            "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, duration, speaker)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(format!("transcript-{}", Uuid::new_v4()))
        .bind(&meeting_id)
        .bind(segment.text.trim())
        .bind(clock)
        .bind(start)
        .bind(end)
        .bind(end - start)
        .bind(clean_speaker(segment.speaker.as_deref()))
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Couldn't save the transcript for \"{title}\": {e}"))?;
    }

    if let Some(notes) = &notes {
        let result = serde_json::json!({ "markdown": notes, "imported_from": meeting.source }).to_string();
        let now = Utc::now();
        sqlx::query(
            "INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, start_time, end_time, result, error)
             VALUES (?, 'completed', ?, ?, ?, ?, ?, NULL)",
        )
        .bind(&meeting_id)
        .bind(now)
        .bind(now)
        .bind(now)
        .bind(now)
        .bind(result)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Couldn't save the notes for \"{title}\": {e}"))?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    crate::assistant::audit::record(
        &app,
        "meeting_imported",
        &format!("{title} from {} ({} transcript lines, notes: {})", meeting.source, segments.len(), notes.is_some()),
    );
    Ok(meeting_id)
}

#[cfg(test)]
mod tests {
    use super::clean_speaker;

    #[test]
    fn speakers_are_trimmed_and_bounded() {
        assert_eq!(clean_speaker(Some("  Chioma Okafor ")), Some("Chioma Okafor".into()));
        assert_eq!(clean_speaker(Some("   ")), None);
        assert_eq!(clean_speaker(None), None);
        assert_eq!(clean_speaker(Some(&"x".repeat(100))).map(|s| s.len()), Some(60));
    }
}
