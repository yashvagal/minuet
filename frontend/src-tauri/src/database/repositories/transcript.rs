use crate::api::{TranscriptSearchResult, TranscriptSegment};
use chrono::Utc;
use sqlx::{Connection, Error as SqlxError, SqlitePool};
use tracing::{error, info};
use uuid::Uuid;

pub struct TranscriptsRepository;

/// Labels the live pipeline produces: "mic", "system", or "system:N" (a voice told apart by speaker names).
fn valid_live_speaker(s: &str) -> bool {
    s == "mic" || s == "system" || s.strip_prefix("system:").map(|n| !n.is_empty() && n.len() <= 2 && n.bytes().all(|b| b.is_ascii_digit())).unwrap_or(false)
}

fn valid_name(s: &str) -> bool {
    let t = s.trim();
    !t.is_empty() && t.chars().count() <= 60 && !t.chars().any(|c| c.is_control())
}

/// The meeting is saved when the recording stops, so its start is the save time minus how far into the recording
/// the last line ended. Exports and the meeting list then show when the meeting began, not when it ended.
fn started_at(now: chrono::DateTime<Utc>, transcripts: &[TranscriptSegment]) -> chrono::DateTime<Utc> {
    let last_end = transcripts
        .iter()
        .filter_map(|t| t.audio_end_time)
        .filter(|s| s.is_finite() && *s > 0.0 && *s < 24.0 * 3600.0)
        .fold(0.0f64, f64::max);
    now - chrono::Duration::milliseconds((last_end * 1000.0) as i64)
}

impl TranscriptsRepository {
    /// Saves a new meeting and its associated transcript segments.
    /// This function uses a transaction to ensure that either both the meeting
    /// and all its transcripts are saved, or none of them are.
    pub async fn save_transcript(
        pool: &SqlitePool,
        meeting_title: &str,
        transcripts: &[TranscriptSegment],
        folder_path: Option<String>,
    ) -> Result<String, SqlxError> {
        Self::save_with_speakers(pool, meeting_title, transcripts, folder_path, false).await
    }

    /// Saves a meeting whose lines already carry people's names (Rondo live captions know exactly who spoke), so
    /// a speaker may be "mic", a live label, or a plain name.
    pub async fn save_named_transcript(
        pool: &SqlitePool,
        meeting_title: &str,
        transcripts: &[TranscriptSegment],
    ) -> Result<String, SqlxError> {
        Self::save_with_speakers(pool, meeting_title, transcripts, None, true).await
    }

    async fn save_with_speakers(
        pool: &SqlitePool,
        meeting_title: &str,
        transcripts: &[TranscriptSegment],
        folder_path: Option<String>,
        allow_names: bool,
    ) -> Result<String, SqlxError> {
        let meeting_id = format!("meeting-{}", Uuid::new_v4());

        let mut conn = pool.acquire().await?;
        let mut transaction = conn.begin().await?;

        let now = Utc::now();
        let started = started_at(now, transcripts);

        // 1. Create the new meeting
        let result = sqlx::query(
            "INSERT INTO meetings (id, title, created_at, updated_at, folder_path) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&meeting_id)
        .bind(meeting_title)
        .bind(started)
        .bind(now)
        .bind(&folder_path)
        .execute(&mut *transaction)
        .await;

        if let Err(e) = result {
            error!("Failed to create meeting '{}': {}", meeting_title, e);
            transaction.rollback().await?;
            return Err(e);
        }

        info!("Successfully created meeting with id: {}", meeting_id);

        // 2. Save each transcript segment with audio timing fields
        for segment in transcripts {
            let transcript_id = format!("transcript-{}", Uuid::new_v4());
            let result = sqlx::query(
                "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, duration, speaker)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            )
            .bind(&transcript_id)
            .bind(&meeting_id)
            .bind(&segment.text)
            .bind(&segment.timestamp)
            .bind(segment.audio_start_time)
            .bind(segment.audio_end_time)
            .bind(segment.duration)
            .bind(segment.speaker.as_deref().filter(|s| valid_live_speaker(s) || (allow_names && valid_name(s))))
            .execute(&mut *transaction)
            .await;

            if let Err(e) = result {
                error!(
                    "Failed to save transcript segment for meeting {}: {}",
                    meeting_id, e
                );
                transaction.rollback().await?;
                return Err(e);
            }
        }

        info!(
            "Successfully saved {} transcript segments for meeting {}",
            transcripts.len(),
            meeting_id
        );

        // Commit the transaction
        transaction.commit().await?;

        Ok(meeting_id)
    }

    /// Adds a resumed recording to an existing meeting: its segments go after the last one (audio times shifted
    /// past the end, plus a second), and its voices are numbered after the meeting's own so a new "Speaker 1" isn't
    /// mixed up with a person already named there.
    pub async fn append_transcript(
        pool: &SqlitePool,
        meeting_id: &str,
        transcripts: &[TranscriptSegment],
    ) -> Result<usize, SqlxError> {
        let mut conn = pool.acquire().await?;
        let mut transaction = conn.begin().await?;

        let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM meetings WHERE id = ? AND deleted_at IS NULL")
            .bind(meeting_id)
            .fetch_optional(&mut *transaction)
            .await?;
        if exists.is_none() {
            transaction.rollback().await?;
            return Err(SqlxError::RowNotFound);
        }

        let (last_end,): (Option<f64>,) = sqlx::query_as(
            "SELECT MAX(COALESCE(audio_end_time, audio_start_time)) FROM transcripts WHERE meeting_id = ?",
        )
        .bind(meeting_id)
        .fetch_one(&mut *transaction)
        .await?;
        let speakers: Vec<(Option<String>,)> = sqlx::query_as("SELECT DISTINCT speaker FROM transcripts WHERE meeting_id = ?")
            .bind(meeting_id)
            .fetch_all(&mut *transaction)
            .await?;
        let voice_offset = speakers
            .iter()
            .filter_map(|(s,)| s.as_deref()?.strip_prefix("system:")?.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        let shift = last_end.map(|end| end + 1.0).unwrap_or(0.0);

        for segment in transcripts {
            let speaker = segment.speaker.as_deref().filter(|s| valid_live_speaker(s)).map(|s| {
                match s.strip_prefix("system:").and_then(|n| n.parse::<u32>().ok()) {
                    Some(n) if n + voice_offset <= 99 => format!("system:{}", n + voice_offset),
                    Some(_) => "system".to_string(),
                    None => s.to_string(),
                }
            });
            sqlx::query(
                "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, duration, speaker)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(format!("transcript-{}", Uuid::new_v4()))
            .bind(meeting_id)
            .bind(&segment.text)
            .bind(&segment.timestamp)
            .bind(segment.audio_start_time.map(|t| t + shift))
            .bind(segment.audio_end_time.map(|t| t + shift))
            .bind(segment.duration)
            .bind(speaker)
            .execute(&mut *transaction)
            .await?;
        }

        sqlx::query("UPDATE meetings SET updated_at = ? WHERE id = ?")
            .bind(Utc::now())
            .bind(meeting_id)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        info!("Appended {} transcript segments to meeting {}", transcripts.len(), meeting_id);
        Ok(transcripts.len())
    }

    /// Searches for a query string within the transcripts.
    /// It returns a list of matching transcripts with context.
    pub async fn search_transcripts(
        pool: &SqlitePool,
        query: &str,
    ) -> Result<Vec<TranscriptSearchResult>, SqlxError> {
        if query.trim().is_empty() {
            return Ok(Vec::new());
        }

        let search_query = format!("%{}%", query.to_lowercase());

        let rows = sqlx::query_as::<_, (String, String, String, String)>(
            "SELECT m.id, m.title, t.transcript, t.timestamp
             FROM meetings m
             JOIN transcripts t ON m.id = t.meeting_id
             WHERE LOWER(t.transcript) LIKE ? AND m.deleted_at IS NULL",
        )
        .bind(&search_query)
        .fetch_all(pool)
        .await?;

        let results = rows
            .into_iter()
            .map(|(id, title, transcript, timestamp)| {
                let match_context = Self::get_match_context(&transcript, query);
                TranscriptSearchResult {
                    id,
                    title,
                    match_context,
                    timestamp,
                }
            })
            .collect();

        Ok(results)
    }

    /// Helper function to extract a snippet of text around the first match of a query.
    fn get_match_context(transcript: &str, query: &str) -> String {
        let transcript_lower = transcript.to_lowercase();
        let query_lower = query.to_lowercase();

        match transcript_lower.find(&query_lower) {
            Some(match_index) => {
                let start_index = match_index.saturating_sub(100);
                let end_index = (match_index + query.len() + 100).min(transcript.len());

                let mut context = String::new();
                if start_index > 0 {
                    context.push_str("...");
                }
                context.push_str(&transcript[start_index..end_index]);
                if end_index < transcript.len() {
                    context.push_str("...");
                }
                context
            }
            None => transcript.chars().take(200).collect(), // Fallback to the start of the transcript
        }
    }
}

#[cfg(test)]
mod append_tests {
    use super::*;

    fn seg(text: &str, start: f64, end: f64, speaker: &str) -> TranscriptSegment {
        TranscriptSegment {
            id: String::new(),
            text: text.into(),
            timestamp: "2026-12-09T19:00:00Z".into(),
            audio_start_time: Some(start),
            audio_end_time: Some(end),
            duration: Some(end - start),
            speaker: Some(speaker.into()),
        }
    }

    #[tokio::test]
    async fn rondo_calls_keep_peoples_names_but_ordinary_saves_do_not() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE meetings (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, folder_path TEXT, deleted_at TEXT)")
            .execute(&pool).await.unwrap();
        sqlx::query("CREATE TABLE transcripts (id TEXT PRIMARY KEY, meeting_id TEXT, transcript TEXT, timestamp TEXT, audio_start_time REAL, audio_end_time REAL, duration REAL, speaker TEXT)")
            .execute(&pool).await.unwrap();
        let lines = [seg("hi", 0.0, 1.0, "mic"), seg("hey", 1.0, 2.0, "Gokul"), seg("x", 2.0, 3.0, "bad\nname")];
        let named = TranscriptsRepository::save_named_transcript(&pool, "Rondo call", &lines).await.unwrap();
        let plain = TranscriptsRepository::save_transcript(&pool, "Local", &lines, None).await.unwrap();
        let speakers = |id: String| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, Option<String>>("SELECT speaker FROM transcripts WHERE meeting_id = ? ORDER BY audio_start_time")
                    .bind(id).fetch_all(&pool).await.unwrap()
            }
        };
        assert_eq!(speakers(named).await, vec![Some("mic".into()), Some("Gokul".into()), None]);
        assert_eq!(speakers(plain).await, vec![Some("mic".into()), None, None]);
    }

    #[test]
    fn a_meeting_starts_when_its_recording_began() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T18:53:00Z").unwrap().with_timezone(&Utc);
        let lines = [seg("a", 0.0, 5.0, "mic"), seg("b", 2860.0, 2880.0, "system")];
        assert_eq!(started_at(now, &lines).to_rfc3339(), "2026-12-09T18:05:00+00:00");
        assert_eq!(started_at(now, &[]), now);
        assert_eq!(started_at(now, &[seg("bad", 0.0, f64::NAN, "mic")]), now);
    }

    #[tokio::test]
    async fn resumed_recording_goes_after_the_meeting_with_new_voice_numbers() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE meetings (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, folder_path TEXT, deleted_at TEXT)")
            .execute(&pool).await.unwrap();
        sqlx::query("CREATE TABLE transcripts (id TEXT PRIMARY KEY, meeting_id TEXT, transcript TEXT, timestamp TEXT, audio_start_time REAL, audio_end_time REAL, duration REAL, speaker TEXT)")
            .execute(&pool).await.unwrap();

        let id = TranscriptsRepository::save_transcript(&pool, "Steve call", &[seg("hi", 0.0, 2.0, "mic"), seg("hello", 2.0, 600.0, "system:2")], None)
            .await.unwrap();
        let added = TranscriptsRepository::append_transcript(&pool, &id, &[seg("back", 0.0, 3.0, "system:1"), seg("me again", 3.0, 5.0, "mic")])
            .await.unwrap();
        assert_eq!(added, 2);

        let rows: Vec<(String, f64, Option<String>)> =
            sqlx::query_as("SELECT transcript, audio_start_time, speaker FROM transcripts WHERE meeting_id = ? ORDER BY audio_start_time")
                .bind(&id).fetch_all(&pool).await.unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[2], ("back".to_string(), 601.0, Some("system:3".to_string())));
        assert_eq!(rows[3].2.as_deref(), Some("mic"));

        assert!(TranscriptsRepository::append_transcript(&pool, "meeting-missing", &[seg("x", 0.0, 1.0, "mic")]).await.is_err());
    }
}
