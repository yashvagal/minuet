//! Dictation history and stats, kept in dictation-history.json in the app data folder on this computer.
//! Old entries are dropped after the retention period set in Settings > Privacy (default 30 days).

use chrono::{DateTime, Datelike, Duration as ChronoDuration, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

const MAX_ENTRIES: usize = 500;
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DictationEntry {
    pub id: String,
    /// What was pasted.
    pub text: String,
    /// What the speech model heard, before cleanup.
    pub raw: String,
    pub at: String,
    pub app: Option<String>,
    /// "dictation" | "snippet" | "edit"
    pub kind: String,
    pub words: usize,
    pub seconds: f32,
    pub polished: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct HistoryFile {
    entries: Vec<DictationEntry>,
    retention_days: u32,
    keep_history: bool,
}

impl Default for HistoryFile {
    fn default() -> Self {
        Self { entries: Vec::new(), retention_days: 30, keep_history: true }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DictationStats {
    pub total_words: usize,
    pub words_this_week: usize,
    pub sessions: usize,
    pub words_per_minute: u32,
    pub streak_days: u32,
    pub top_apps: Vec<(String, usize)>,
    pub retention_days: u32,
    pub keep_history: bool,
}

fn path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("dictation-history.json"))
}

fn read<R: Runtime>(app: &AppHandle<R>) -> HistoryFile {
    let Some(path) = path(app) else { return HistoryFile::default() };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write<R: Runtime>(app: &AppHandle<R>, file: &HistoryFile) {
    let Some(path) = path(app) else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(file) {
        if let Err(e) = std::fs::write(&path, text) {
            log::warn!("Dictation history not saved: {e}");
        }
    }
}

fn prune(file: &mut HistoryFile) {
    if file.retention_days > 0 {
        let cutoff = Local::now() - ChronoDuration::days(file.retention_days as i64);
        file.entries.retain(|e| {
            DateTime::parse_from_rfc3339(&e.at).map(|at| at.with_timezone(&Local) >= cutoff).unwrap_or(false)
        });
    }
    file.entries.truncate(MAX_ENTRIES);
}

pub fn add<R: Runtime>(app: &AppHandle<R>, entry: DictationEntry) {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut file = read(app);
    if !file.keep_history {
        return;
    }
    file.entries.insert(0, entry);
    prune(&mut file);
    write(app, &file);
}

pub fn list<R: Runtime>(app: &AppHandle<R>, limit: usize) -> Vec<DictationEntry> {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut file = read(app);
    let before = file.entries.len();
    prune(&mut file);
    if file.entries.len() != before {
        write(app, &file);
    }
    file.entries.into_iter().take(limit).collect()
}

pub fn update_text<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) -> Option<DictationEntry> {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut file = read(app);
    let entry = file.entries.iter_mut().find(|e| e.id == id)?;
    let previous = entry.clone();
    entry.text = text.to_string();
    entry.words = text.split_whitespace().count();
    write(app, &file);
    Some(previous)
}

pub fn clear<R: Runtime>(app: &AppHandle<R>) {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut file = read(app);
    file.entries.clear();
    write(app, &file);
}

pub fn set_privacy<R: Runtime>(app: &AppHandle<R>, keep_history: bool, retention_days: u32) {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut file = read(app);
    file.keep_history = keep_history;
    file.retention_days = retention_days;
    if !keep_history {
        file.entries.clear();
    }
    prune(&mut file);
    write(app, &file);
}

pub fn stats<R: Runtime>(app: &AppHandle<R>) -> DictationStats {
    let entries = list(app, MAX_ENTRIES);
    let file = {
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        read(app)
    };
    compute_stats(&entries, Local::now().date_naive(), file.retention_days, file.keep_history)
}

fn compute_stats(entries: &[DictationEntry], today: NaiveDate, retention_days: u32, keep_history: bool) -> DictationStats {
    let week_start = today - ChronoDuration::days(today.weekday().num_days_from_monday() as i64);
    let mut total_words = 0;
    let mut words_this_week = 0;
    let mut spoken_seconds = 0f32;
    let mut spoken_words = 0usize;
    let mut apps: HashMap<String, usize> = HashMap::new();
    let mut days: Vec<NaiveDate> = Vec::new();
    for entry in entries {
        total_words += entry.words;
        let Ok(at) = DateTime::parse_from_rfc3339(&entry.at) else { continue };
        let date = at.with_timezone(&Local).date_naive();
        if date >= week_start {
            words_this_week += entry.words;
        }
        if entry.kind == "dictation" && entry.seconds > 0.5 {
            spoken_seconds += entry.seconds;
            spoken_words += entry.words;
        }
        if let Some(app) = &entry.app {
            *apps.entry(app.trim_end_matches(".exe").to_string()).or_default() += entry.words;
        }
        if !days.contains(&date) {
            days.push(date);
        }
    }
    let mut streak = 0u32;
    let mut day = today;
    while days.contains(&day) {
        streak += 1;
        day -= ChronoDuration::days(1);
    }
    let mut top_apps: Vec<(String, usize)> = apps.into_iter().collect();
    top_apps.sort_by(|a, b| b.1.cmp(&a.1));
    top_apps.truncate(5);
    DictationStats {
        total_words,
        words_this_week,
        sessions: entries.len(),
        words_per_minute: if spoken_seconds > 0.0 { (spoken_words as f32 / (spoken_seconds / 60.0)).round() as u32 } else { 0 },
        streak_days: streak,
        top_apps,
        retention_days,
        keep_history,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(at: &str, words: usize, app: &str) -> DictationEntry {
        DictationEntry {
            id: at.into(),
            text: "x".into(),
            at: at.into(),
            app: Some(app.into()),
            kind: "dictation".into(),
            words,
            seconds: words as f32 / 2.0,
            ..Default::default()
        }
    }

    #[test]
    fn computes_streak_and_speed() {
        let today = Local::now().date_naive();
        let fmt = |d: NaiveDate| format!("{}T10:00:00{}", d, Local::now().format("%:z"));
        let entries = vec![
            entry(&fmt(today), 60, "slack.exe"),
            entry(&fmt(today - ChronoDuration::days(1)), 30, "outlook.exe"),
        ];
        let stats = compute_stats(&entries, today, 30, true);
        assert_eq!(stats.total_words, 90);
        assert_eq!(stats.streak_days, 2);
        assert_eq!(stats.words_per_minute, 120);
        assert_eq!(stats.top_apps[0].0, "slack");
    }
}
