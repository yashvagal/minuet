//! Sends finished meetings to Cairn and to Minuet Sync, the cloud store behind Minuet's Claude connector.
//!
//! Nothing here runs unless the user turns it on in Settings > Connections. Audio never leaves the computer:
//! only the title, date, summary, the user's notes, action items and (if chosen) the transcript text are sent.
//! This file has no Tauri imports so it can be checked and tested on its own; `commands.rs` wraps it.

use crate::database::models::MeetingModel;
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const DEFAULT_CAIRN_URL: &str = "https://cairn.studiko.app";
pub const DEFAULT_SYNC_URL: &str = "https://minuet-sync.studiko.app";
pub const CAIRN_DB_TITLE: &str = "Minuet meetings";
const SETTINGS_FILE: &str = "integrations.json";
/// Cairn turns the row body into blocks; keep it well under its limits.
const CAIRN_BODY_LIMIT: usize = 200_000;
/// Cairn text properties hold at most 10,000 characters.
const CAIRN_TEXT_LIMIT: usize = 9_000;
/// Minuet Sync accepts up to 1 MB of transcript per meeting.
const SYNC_TRANSCRIPT_LIMIT: usize = 900_000;

// ---------- settings ----------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CairnSettings {
    pub enabled: bool,
    /// A Cairn API key (ck_...) made in Cairn > Settings > Connections.
    pub token: Option<String>,
    /// Workspace name or id. Only needed for an "all my workspaces" key.
    pub workspace: Option<String>,
    /// Off by default: summary, notes and action items only.
    pub include_transcript: bool,
    pub base_url: Option<String>,
    /// The "Minuet meetings" database, remembered after the first send.
    pub database_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SyncSettings {
    pub enabled: bool,
    /// The Minuet Sync key (mk_...). Claude's connector uses the same key.
    pub key: Option<String>,
    pub include_transcript: bool,
    pub base_url: Option<String>,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self { enabled: false, key: None, include_transcript: true, base_url: None }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct IntegrationSettings {
    pub cairn: CairnSettings,
    pub sync: SyncSettings,
}

pub fn settings_path(dir: &Path) -> PathBuf {
    dir.join(SETTINGS_FILE)
}

pub fn load_settings(dir: &Path) -> IntegrationSettings {
    match crate::security::read_secure(&settings_path(dir)).ok_or(()) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_else(|e| {
            log::warn!("integrations: settings file unreadable ({}), using defaults", e);
            IntegrationSettings::default()
        }),
        Err(_) => IntegrationSettings::default(),
    }
}

pub fn save_settings(dir: &Path, s: &IntegrationSettings) -> Result<()> {
    std::fs::create_dir_all(dir).context("creating app data folder")?;
    let path = settings_path(dir);
    let text = serde_json::to_string_pretty(s)?;
    crate::security::write_secure(&path, &text).map_err(|e| anyhow::anyhow!("saving connection settings: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Shows the last 4 characters of a key so the user can tell which one is saved.
pub fn mask(secret: &Option<String>) -> Option<String> {
    secret.as_ref().filter(|s| !s.is_empty()).map(|s| {
        let tail: String = s.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
        format!("…{}", tail)
    })
}

pub fn valid_cairn_token(t: &str) -> bool {
    t.len() == 51 && t.starts_with("ck_") && t[3..].chars().all(|c| c.is_ascii_hexdigit())
}

pub fn valid_sync_key(k: &str) -> bool {
    k.len() == 51 && k.starts_with("mk_") && k[3..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Only https, except localhost for development.
pub fn clean_base_url(raw: Option<&str>, default: &str) -> Result<String> {
    let s = raw.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(default).trim_end_matches('/').to_string();
    let ok = s.starts_with("https://") || s.starts_with("http://localhost") || s.starts_with("http://127.0.0.1");
    if !ok {
        bail!("The address must start with https://");
    }
    Ok(s)
}

// ---------- the meeting as it is sent ----------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TranscriptLine {
    pub at: String,
    pub speaker: Option<String>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct MeetingExport {
    pub id: String,
    pub title: String,
    /// RFC 3339, UTC.
    pub started_at: String,
    /// YYYY-MM-DD, local to the computer.
    pub date: String,
    pub duration_minutes: Option<f64>,
    pub summary_markdown: Option<String>,
    pub notes_markdown: Option<String>,
    pub action_items: Vec<String>,
    pub transcript: Vec<TranscriptLine>,
}

pub async fn load_meeting(pool: &SqlitePool, meeting_id: &str) -> Result<Option<MeetingExport>> {
    let meeting = sqlx::query_as::<_, MeetingModel>("SELECT * FROM meetings WHERE id = ?")
        .bind(meeting_id)
        .fetch_optional(pool)
        .await?;
    let Some(meeting) = meeting else { return Ok(None) };

    let summary_raw: Option<String> = sqlx::query("SELECT result FROM summary_processes WHERE meeting_id = ?")
        .bind(meeting_id)
        .fetch_optional(pool)
        .await?
        .and_then(|r| r.try_get::<Option<String>, _>("result").ok().flatten());
    let summary_markdown = summary_raw.as_deref().and_then(summary_markdown_from_result);

    // meeting_notes arrived in a later migration; an older database without it just has no notes.
    let notes_markdown: Option<String> = match sqlx::query("SELECT notes_markdown FROM meeting_notes WHERE meeting_id = ?")
        .bind(meeting_id)
        .fetch_optional(pool)
        .await
    {
        Ok(row) => row.and_then(|r| r.try_get::<Option<String>, _>("notes_markdown").ok().flatten()),
        Err(e) => {
            log::debug!("integrations: no meeting notes ({})", e);
            None
        }
    }
    .filter(|s| !s.trim().is_empty());

    let rows = sqlx::query(
        "SELECT transcript, timestamp, speaker, audio_end_time FROM transcripts WHERE meeting_id = ? ORDER BY COALESCE(audio_start_time, 0), timestamp",
    )
    .bind(meeting_id)
    .fetch_all(pool)
    .await?;
    let mut transcript = Vec::with_capacity(rows.len());
    let mut last_end: Option<f64> = None;
    let voices: std::collections::HashSet<String> = rows
        .iter()
        .filter_map(|r| r.try_get::<Option<String>, _>("speaker").ok().flatten())
        .filter(|s| s.starts_with("system:"))
        .collect();
    let one_voice = voices.len() <= 1;
    for r in rows {
        let text: String = r.try_get("transcript").unwrap_or_default();
        if text.trim().is_empty() {
            continue;
        }
        if let Ok(Some(end)) = r.try_get::<Option<f64>, _>("audio_end_time") {
            last_end = Some(last_end.map_or(end, |x: f64| x.max(end)));
        }
        transcript.push(TranscriptLine {
            at: r.try_get("timestamp").unwrap_or_default(),
            speaker: r.try_get::<Option<String>, _>("speaker").ok().flatten().map(|s| if one_voice && s.starts_with("system:") { "Them".to_string() } else { speaker_label(&s) }),
            text: text.trim().to_string(),
        });
    }

    let started = meeting.created_at.0;
    let action_items = summary_markdown.as_deref().map(extract_action_items).unwrap_or_default();
    Ok(Some(MeetingExport {
        id: meeting.id,
        title: if meeting.title.trim().is_empty() { "Untitled meeting".into() } else { meeting.title },
        started_at: started.to_rfc3339(),
        date: started.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string(),
        duration_minutes: last_end.map(|s| (s / 60.0 * 10.0).round() / 10.0),
        summary_markdown,
        notes_markdown,
        action_items,
        transcript,
    }))
}

fn speaker_label(raw: &str) -> String {
    match raw {
        "mic" => "Me".into(),
        "system" => "Them".into(),
        other => match other.strip_prefix("system:") {
            Some(n) => format!("Speaker {n}"),
            None => other.to_string(),
        },
    }
}

/// The saved summary is JSON with a "markdown" field (an edited summary keeps it too). Older rows may be plain text.
pub fn summary_markdown_from_result(raw: &str) -> Option<String> {
    let md = match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(o)) => o.get("markdown").and_then(Value::as_str).map(str::to_string),
        Ok(Value::String(s)) => Some(s),
        Ok(_) => None,
        Err(_) => Some(raw.to_string()),
    }?;
    let md = md.trim().to_string();
    (!md.is_empty()).then_some(md)
}

/// Pulls the items under an "Action items" / "Next steps" / "To-do" heading (bullets, numbers, checkboxes or a table).
pub fn extract_action_items(md: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut inside = false;
    let mut section_level = 0usize;
    let mut table_header_seen = false;
    // Indent of the section's top-level bullets; deeper bullets are the reason or detail under a task, not tasks.
    let mut top_indent: Option<usize> = None;
    for line in md.lines() {
        let t = line.trim();
        let is_heading = t.starts_with('#') || (t.starts_with("**") && t.ends_with("**") && t.len() > 4);
        if is_heading {
            let level = if t.starts_with('#') { t.chars().take_while(|&c| c == '#').count() } else { 7 };
            let h = t.trim_start_matches('#').trim_matches('*').trim().to_lowercase();
            let is_tasks = h.contains("action item") || h.contains("next step") || h.contains("to-do") || h.contains("todo") || h.contains("follow-up") || h.contains("follow up");
            if is_tasks {
                inside = true;
                section_level = level;
            } else if inside && level > section_level {
                // A per-person sub-heading inside Next steps (for example `### Yash`) stays in the section.
            } else {
                inside = false;
            }
            table_header_seen = false;
            top_indent = None;
            continue;
        }
        if !inside || t.is_empty() {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if !t.starts_with('|') {
            match top_indent {
                Some(top) if indent > top => continue,
                Some(_) => {}
                None => top_indent = Some(indent),
            }
        }
        if t.starts_with('|') {
            let cells: Vec<&str> = t.trim_matches('|').split('|').map(str::trim).collect();
            if cells.iter().all(|c| c.chars().all(|ch| ch == '-' || ch == ':' || ch == ' ')) {
                continue; // separator row
            }
            if !table_header_seen {
                table_header_seen = true;
                continue;
            }
            let joined = cells.into_iter().filter(|c| !c.is_empty()).collect::<Vec<_>>().join(" - ");
            if !joined.is_empty() {
                out.push(clean_inline(&joined));
            }
            continue;
        }
        let item = t
            .strip_prefix("- [ ] ")
            .or_else(|| t.strip_prefix("- [x] "))
            .or_else(|| t.strip_prefix("- [X] "))
            .or_else(|| t.strip_prefix("* [ ] "))
            .or_else(|| t.strip_prefix("- "))
            .or_else(|| t.strip_prefix("* "))
            .or_else(|| t.strip_prefix("• "))
            .or_else(|| {
                let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
                if digits > 0 && (t[digits..].starts_with(". ") || t[digits..].starts_with(") ")) {
                    Some(&t[digits + 2..])
                } else {
                    None
                }
            });
        if let Some(item) = item {
            let item = clean_inline(item);
            if !item.is_empty() && !item.eq_ignore_ascii_case("none") && !item.eq_ignore_ascii_case("n/a") {
                out.push(item);
            }
        }
    }
    out.truncate(100);
    out
}

fn clean_inline(s: &str) -> String {
    s.replace("**", "").replace("__", "").trim().to_string()
}

fn truncate_chars(s: &str, max: usize) -> (String, bool) {
    if s.chars().count() <= max {
        return (s.to_string(), false);
    }
    (s.chars().take(max).collect(), true)
}

pub fn transcript_text(lines: &[TranscriptLine]) -> String {
    let mut out = String::new();
    let mut last_speaker: Option<&str> = None;
    for l in lines {
        match l.speaker.as_deref() {
            Some(sp) if last_speaker != Some(sp) => {
                out.push_str(&format!("\n{}: ", sp));
                last_speaker = Some(sp);
            }
            Some(_) => out.push(' '),
            None => {
                if !out.is_empty() {
                    out.push(' ');
                }
            }
        }
        out.push_str(&l.text);
    }
    out.trim().to_string()
}

/// The row page in Cairn: summary, the user's notes, action items as to-dos, then (optionally) the transcript.
pub fn cairn_body(m: &MeetingExport, include_transcript: bool) -> String {
    let mut b = String::new();
    if let Some(s) = &m.summary_markdown {
        b.push_str("# Summary\n");
        b.push_str(s);
        b.push_str("\n\n");
    }
    if let Some(n) = &m.notes_markdown {
        b.push_str("# My notes\n");
        b.push_str(n);
        b.push_str("\n\n");
    }
    if !m.action_items.is_empty() {
        b.push_str("# Action items\n");
        for a in &m.action_items {
            b.push_str(&format!("- [ ] {}\n", a));
        }
        b.push('\n');
    }
    if include_transcript && !m.transcript.is_empty() {
        b.push_str("# Transcript\n");
        // One paragraph per speaker turn.
        b.push_str(&transcript_text(&m.transcript));
        b.push('\n');
    }
    if b.trim().is_empty() {
        b.push_str("No summary yet.\n");
    }
    let (body, cut) = truncate_chars(&b, CAIRN_BODY_LIMIT);
    if cut {
        format!("{}\n\n(Cut here: the full transcript is in Minuet.)\n", body)
    } else {
        body
    }
}

// ---------- Cairn ----------

fn http() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("Minuet/", env!("CARGO_PKG_VERSION")))
        .build()?)
}

async fn read_json(resp: reqwest::Response, what: &str) -> Result<Value> {
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = body.get("error").and_then(Value::as_str).unwrap_or("no details");
        return Err(anyhow!("{} failed ({}): {}", what, status.as_u16(), msg));
    }
    Ok(body)
}

pub struct Cairn {
    http: reqwest::Client,
    base: String,
    token: String,
    workspace: Option<String>,
}

impl Cairn {
    pub fn new(s: &CairnSettings) -> Result<Self> {
        let token = s.token.clone().filter(|t| valid_cairn_token(t)).ok_or_else(|| anyhow!("Add a Cairn API key (it starts with ck_)."))?;
        Ok(Self {
            http: http()?,
            base: clean_base_url(s.base_url.as_deref(), DEFAULT_CAIRN_URL)?,
            token,
            workspace: s.workspace.clone().map(|w| w.trim().to_string()).filter(|w| !w.is_empty()),
        })
    }

    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut r = self.http.request(method, format!("{}{}", self.base, path)).bearer_auth(&self.token);
        if let Some(w) = &self.workspace {
            r = r.header("X-Cairn-Workspace", w);
        }
        r
    }

    /// Finds the "Minuet meetings" database, or makes it.
    pub async fn ensure_database(&self, remembered: Option<&str>) -> Result<String> {
        let list = read_json(self.req(reqwest::Method::GET, "/v1/databases").send().await?, "Reading Cairn databases").await?;
        let dbs = list.get("databases").and_then(Value::as_array).cloned().unwrap_or_default();
        let id_of = |d: &Value| d.get("id").and_then(Value::as_str).map(str::to_string);
        if let Some(want) = remembered {
            if let Some(id) = dbs.iter().filter_map(id_of).find(|id| id == want) {
                return Ok(id);
            }
        }
        if let Some(id) = dbs.iter().find(|d| d.get("title").and_then(Value::as_str) == Some(CAIRN_DB_TITLE)).and_then(id_of) {
            return Ok(id);
        }
        let made = read_json(
            self.req(reqwest::Method::POST, "/v1/databases")
                .json(&json!({
                    "title": CAIRN_DB_TITLE,
                    "properties": [
                        {"name": "Meeting"},
                        {"name": "Date", "type": "date"},
                        {"name": "Minutes", "type": "number"},
                        {"name": "Action items", "type": "text"},
                        {"name": "Minuet ID", "type": "text"}
                    ]
                }))
                .send()
                .await?,
            "Making the Minuet meetings database in Cairn",
        )
        .await?;
        id_of(&made).ok_or_else(|| anyhow!("Cairn did not return the new database id"))
    }

    async fn find_row(&self, db: &str, meeting_id: &str) -> Result<Option<String>> {
        let r = read_json(
            self.req(reqwest::Method::GET, &format!("/v1/databases/{}/rows", db))
                .query(&[("Minuet ID", meeting_id), ("limit", "1")])
                .send()
                .await?,
            "Looking up the meeting in Cairn",
        )
        .await?;
        Ok(r.get("rows").and_then(Value::as_array).and_then(|a| a.first()).and_then(|x| x.get("id")).and_then(Value::as_str).map(str::to_string))
    }

    /// Adds the meeting as a row, or updates its columns if it was sent before. Returns (row id, url).
    pub async fn send(&self, db: &str, m: &MeetingExport, include_transcript: bool) -> Result<(String, Option<String>)> {
        let (items, _) = truncate_chars(&m.action_items.iter().map(|a| format!("• {}", a)).collect::<Vec<_>>().join("\n"), CAIRN_TEXT_LIMIT);
        let props = json!({
            "Meeting": m.title,
            "Date": m.date,
            "Minutes": m.duration_minutes,
            "Action items": items,
            "Minuet ID": m.id,
        });
        if let Some(row) = self.find_row(db, &m.id).await? {
            let r = read_json(
                self.req(reqwest::Method::PATCH, &format!("/v1/rows/{}", row)).json(&json!({ "properties": props })).send().await?,
                "Updating the meeting in Cairn",
            )
            .await?;
            return Ok((row, r.get("url").and_then(Value::as_str).map(str::to_string)));
        }
        let r = read_json(
            self.req(reqwest::Method::POST, &format!("/v1/databases/{}/rows", db))
                .json(&json!({ "properties": props, "text": cairn_body(m, include_transcript) }))
                .send()
                .await?,
            "Adding the meeting to Cairn",
        )
        .await?;
        let id = r.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("Cairn did not return the row id"))?.to_string();
        Ok((id, r.get("url").and_then(Value::as_str).map(str::to_string)))
    }

    /// Checks the key and returns the workspaces it reaches.
    pub async fn test(&self) -> Result<Vec<String>> {
        let list = read_json(self.req(reqwest::Method::GET, "/v1/databases").send().await?, "Connecting to Cairn").await?;
        Ok(list
            .get("databases")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|d| d.get("title").and_then(Value::as_str).map(str::to_string)).take(10).collect())
            .unwrap_or_default())
    }
}

// ---------- Minuet Sync ----------

pub struct Sync {
    http: reqwest::Client,
    base: String,
    key: Option<String>,
}

impl Sync {
    pub fn new(s: &SyncSettings) -> Result<Self> {
        Ok(Self { http: http()?, base: clean_base_url(s.base_url.as_deref(), DEFAULT_SYNC_URL)?, key: s.key.clone().filter(|k| valid_sync_key(k)) })
    }

    fn key(&self) -> Result<&str> {
        self.key.as_deref().ok_or_else(|| anyhow!("Turn on Minuet Sync first."))
    }

    /// Makes a new sync account and returns its key. No email or password: the key is the account.
    pub async fn create_account(&self) -> Result<String> {
        let r = read_json(self.http.post(format!("{}/v1/accounts", self.base)).json(&json!({})).send().await?, "Turning on Minuet Sync").await?;
        let key = r.get("key").and_then(Value::as_str).filter(|k| valid_sync_key(k)).ok_or_else(|| anyhow!("Minuet Sync did not return a key"))?;
        Ok(key.to_string())
    }

    pub async fn delete_account(&self) -> Result<()> {
        read_json(self.http.delete(format!("{}/v1/accounts", self.base)).bearer_auth(self.key()?).send().await?, "Deleting Minuet Sync data").await?;
        Ok(())
    }

    pub async fn send(&self, m: &MeetingExport, include_transcript: bool) -> Result<()> {
        let transcript = if include_transcript {
            let (t, cut) = truncate_chars(&transcript_text(&m.transcript), SYNC_TRANSCRIPT_LIMIT);
            if cut { format!("{}\n(Cut here: the full transcript is in Minuet.)", t) } else { t }
        } else {
            String::new()
        };
        let body = json!({
            "title": m.title,
            "started_at": m.started_at,
            "date": m.date,
            "duration_minutes": m.duration_minutes,
            "summary": m.summary_markdown,
            "notes": m.notes_markdown,
            "action_items": m.action_items,
            "transcript": transcript,
        });
        read_json(
            self.http.put(format!("{}/v1/meetings/{}", self.base, urlencode(&m.id))).bearer_auth(self.key()?).json(&body).send().await?,
            "Syncing the meeting",
        )
        .await?;
        Ok(())
    }

    /// Stores today's daily brief so Claude can read it with get_daily_brief.
    pub async fn put_brief(&self, day: &str, text: &str) -> Result<()> {
        read_json(
            self.http.put(format!("{}/v1/briefs/{}", self.base, urlencode(day))).bearer_auth(self.key()?).json(&json!({ "text": text })).send().await?,
            "Syncing the daily brief",
        )
        .await?;
        Ok(())
    }

    pub async fn delete_meeting(&self, meeting_id: &str) -> Result<()> {
        read_json(
            self.http.delete(format!("{}/v1/meetings/{}", self.base, urlencode(meeting_id))).bearer_auth(self.key()?).send().await?,
            "Removing the meeting from Minuet Sync",
        )
        .await?;
        Ok(())
    }

    /// Publishes a read-only web page of one meeting's notes (never the transcript) and returns its link.
    pub async fn put_share(&self, meeting_id: &str, title: &str, date: Option<&str>, markdown: &str) -> Result<String> {
        let r = read_json(
            self.http
                .put(format!("{}/v1/shares/{}", self.base, urlencode(meeting_id)))
                .bearer_auth(self.key()?)
                .json(&json!({ "title": title, "date": date, "markdown": markdown }))
                .send()
                .await?,
            "Sharing the notes",
        )
        .await?;
        let url = r.get("url").and_then(Value::as_str).ok_or_else(|| anyhow!("Minuet Sync did not return a link"))?;
        if !url.starts_with(&format!("{}/s/", self.base)) {
            return Err(anyhow!("Minuet Sync returned an unexpected link"));
        }
        Ok(url.to_string())
    }

    pub async fn delete_share(&self, meeting_id: &str) -> Result<()> {
        read_json(
            self.http.delete(format!("{}/v1/shares/{}", self.base, urlencode(meeting_id))).bearer_auth(self.key()?).send().await?,
            "Stopping the shared link",
        )
        .await?;
        Ok(())
    }

    /// Publishes (or updates) a page listing several shared meetings, from their /s/ links. Returns its /c/ link.
    pub async fn put_share_set(&self, key: &str, title: &str, share_urls: &[String]) -> Result<String> {
        let prefix = format!("{}/s/", self.base);
        let ids: Vec<&str> = share_urls.iter().filter_map(|u| u.strip_prefix(prefix.as_str())).collect();
        if ids.is_empty() {
            return Err(anyhow!("There are no shared meetings to list."));
        }
        let r = read_json(
            self.http
                .put(format!("{}/v1/share-sets/{}", self.base, urlencode(key)))
                .bearer_auth(self.key()?)
                .json(&json!({ "title": title, "shares": ids }))
                .send()
                .await?,
            "Sharing the folder",
        )
        .await?;
        let url = r.get("url").and_then(Value::as_str).ok_or_else(|| anyhow!("Minuet Sync did not return a link"))?;
        if !url.starts_with(&format!("{}/c/", self.base)) {
            return Err(anyhow!("Minuet Sync returned an unexpected link"));
        }
        Ok(url.to_string())
    }

    pub async fn delete_share_set(&self, key: &str) -> Result<()> {
        read_json(
            self.http.delete(format!("{}/v1/share-sets/{}", self.base, urlencode(key))).bearer_auth(self.key()?).send().await?,
            "Stopping the shared folder",
        )
        .await?;
        Ok(())
    }

    pub fn connector_url(&self) -> String {
        format!("{}/mcp", self.base)
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{:02X}", b),
        })
        .collect()
}

// ---------- what runs after a summary is saved ----------

#[derive(Clone, Debug, Default, Serialize)]
pub struct SendReport {
    pub cairn: Option<String>,
    pub sync: Option<String>,
    pub cairn_url: Option<String>,
}

/// Sends one meeting everywhere that is turned on. Errors are reported, not raised, so one failing target
/// doesn't stop the other. Returns the report and, if Cairn made a new database, its id to remember.
pub async fn send_meeting(pool: &SqlitePool, settings: &IntegrationSettings, meeting_id: &str) -> Result<(SendReport, Option<String>)> {
    let mut report = SendReport::default();
    let mut new_db = None;
    if !settings.cairn.enabled && !settings.sync.enabled {
        return Ok((report, None));
    }
    let m = load_meeting(pool, meeting_id).await?.ok_or_else(|| anyhow!("Meeting not found"))?;

    if settings.cairn.enabled {
        let res: Result<(String, Option<String>)> = async {
            let c = Cairn::new(&settings.cairn)?;
            let db = c.ensure_database(settings.cairn.database_id.as_deref()).await?;
            if settings.cairn.database_id.as_deref() != Some(db.as_str()) {
                new_db = Some(db.clone());
            }
            c.send(&db, &m, settings.cairn.include_transcript).await
        }
        .await;
        match res {
            Ok((_, url)) => {
                report.cairn = Some("sent".into());
                report.cairn_url = url;
            }
            Err(e) => {
                log::warn!("integrations: Cairn send failed for {}: {}", meeting_id, e);
                report.cairn = Some(format!("error: {}", e));
            }
        }
    }

    if settings.sync.enabled {
        let res = async { Sync::new(&settings.sync)?.send(&m, settings.sync.include_transcript).await }.await;
        report.sync = Some(match res {
            Ok(()) => "sent".into(),
            Err(e) => {
                log::warn!("integrations: Minuet Sync failed for {}: {}", meeting_id, e);
                format!("error: {}", e)
            }
        });
    }
    Ok((report, new_db))
}

pub async fn all_meeting_ids(pool: &SqlitePool) -> Result<Vec<String>> {
    let rows = sqlx::query("SELECT id FROM meetings WHERE deleted_at IS NULL ORDER BY created_at ASC").fetch_all(pool).await?;
    Ok(rows.into_iter().filter_map(|r| r.try_get::<String, _>("id").ok()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_items_from_bullets_and_checkboxes() {
        let md = "## Summary\nWe talked.\n\n## Action Items\n- [ ] **Yash** to send the deck\n* Mike books the venue\n1. Follow up with Kurt\n- None\n\n## Decisions\n- Ship Friday";
        assert_eq!(extract_action_items(md), vec!["Yash to send the deck", "Mike books the venue", "Follow up with Kurt"]);
    }

    #[test]
    fn action_items_skip_the_reason_lines_under_each_task() {
        let md = "## Next steps\n- **Yash**: send Gokul the Twilio credits form (Friday)\n  - To unblock the pilot\n    - more detail\n- **David**: intro to Phase Forward\n## Notes\n- not a task\n";
        assert_eq!(extract_action_items(md), vec!["Yash: send Gokul the Twilio credits form (Friday)", "David: intro to Phase Forward"]);
        let by_person = "## Next steps\n### Yash\n- Send the deck\n  - why\n### Lisa\n- Book a demo\n## Decisions\n- Go\n";
        assert_eq!(extract_action_items(by_person), vec!["Send the deck", "Book a demo"]);
    }

    #[test]
    fn action_items_from_table() {
        let md = "**Action Items**\n| Owner | Task | Due |\n|---|---|---|\n| Yash | Send deck | Fri |\n| | Book room | |\n\n# Notes\n- not this";
        assert_eq!(extract_action_items(md), vec!["Yash - Send deck - Fri", "Book room"]);
    }

    #[test]
    fn summary_markdown_shapes() {
        assert_eq!(summary_markdown_from_result(r##"{"markdown":"# Hi\nThere"}"##).as_deref(), Some("# Hi\nThere"));
        assert_eq!(summary_markdown_from_result("plain text").as_deref(), Some("plain text"));
        assert_eq!(summary_markdown_from_result(r#"{"other":1}"#), None);
        assert_eq!(summary_markdown_from_result(r#"{"markdown":"   "}"#), None);
    }

    #[test]
    fn keys_and_urls() {
        assert!(valid_cairn_token(&format!("ck_{}", "a".repeat(48))));
        assert!(!valid_cairn_token("ck_short"));
        assert!(valid_sync_key(&format!("mk_{}", "0".repeat(48))));
        assert!(!valid_sync_key(&format!("ck_{}", "0".repeat(48))));
        assert_eq!(clean_base_url(None, DEFAULT_SYNC_URL).unwrap(), DEFAULT_SYNC_URL);
        assert_eq!(clean_base_url(Some("https://x.test/"), DEFAULT_SYNC_URL).unwrap(), "https://x.test");
        assert!(clean_base_url(Some("http://evil.test"), DEFAULT_SYNC_URL).is_err());
        assert_eq!(mask(&Some("mk_abcdef1234".into())).as_deref(), Some("…1234"));
        assert_eq!(urlencode("a b/c"), "a%20b%2Fc");
    }

    #[test]
    fn transcript_and_body() {
        let m = MeetingExport {
            id: "m1".into(),
            title: "Standup".into(),
            started_at: "2026-11-21T15:00:00+00:00".into(),
            date: "2026-11-21".into(),
            duration_minutes: Some(12.5),
            summary_markdown: Some("Short summary".into()),
            notes_markdown: None,
            action_items: vec!["Send deck".into()],
            transcript: vec![
                TranscriptLine { at: "0".into(), speaker: Some("Me".into()), text: "Hi".into() },
                TranscriptLine { at: "1".into(), speaker: Some("Me".into()), text: "all".into() },
                TranscriptLine { at: "2".into(), speaker: Some("Them".into()), text: "Hello".into() },
            ],
        };
        assert_eq!(transcript_text(&m.transcript), "Me: Hi all\nThem: Hello");
        let without = cairn_body(&m, false);
        assert!(without.contains("# Summary") && without.contains("- [ ] Send deck") && !without.contains("Transcript"));
        assert!(cairn_body(&m, true).contains("Them: Hello"));
    }

    #[test]
    fn settings_round_trip() {
        let dir = std::env::temp_dir().join(format!("minuet-int-{}", std::process::id()));
        let mut s = IntegrationSettings::default();
        assert!(s.sync.include_transcript && !s.cairn.include_transcript);
        s.cairn.enabled = true;
        s.cairn.token = Some(format!("ck_{}", "b".repeat(48)));
        save_settings(&dir, &s).unwrap();
        assert_eq!(load_settings(&dir), s);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn loads_a_meeting_from_the_real_schema() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
        let mut files: Vec<_> = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations")).unwrap().map(|e| e.unwrap().path()).collect();
        files.sort();
        for f in files {
            sqlx::raw_sql(&std::fs::read_to_string(&f).unwrap()).execute(&pool).await.unwrap();
        }
        let now = chrono::Utc::now();
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES ('m1', 'Standup', ?, ?)").bind(now).bind(now).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, speaker) VALUES ('t1','m1','Hello there','00:00',0.0,90.0,'mic'), ('t2','m1','Hi','00:02',2.0,150.0,'system')").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result) VALUES ('m1','completed',?,?,?)")
            .bind(now)
            .bind(now)
            .bind(r#"{"markdown":"Talked.\n\n## Action Items\n- Send deck"}"#)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO meeting_notes (meeting_id, notes_markdown, created_at, updated_at) VALUES ('m1','my note','x','x')").execute(&pool).await.unwrap();
        let m = load_meeting(&pool, "m1").await.unwrap().unwrap();
        assert_eq!(m.title, "Standup");
        assert_eq!(m.action_items, vec!["Send deck"]);
        assert_eq!(m.notes_markdown.as_deref(), Some("my note"));
        assert_eq!(m.duration_minutes, Some(2.5));
        assert_eq!(transcript_text(&m.transcript), "Me: Hello there\nThem: Hi");
        assert!(load_meeting(&pool, "nope").await.unwrap().is_none());
        assert_eq!(all_meeting_ids(&pool).await.unwrap(), vec!["m1"]);
    }
}
