//! "Report a problem": recent warnings and errors kept in memory, a note of the last crash, and a command that
//! sends a report the user has read and okayed to the Minuet support inbox (through the Minuet Sync worker).
//!
//! Only warning and error lines are kept, never info or debug, because those can carry meeting titles or
//! transcript text. Kept lines are scrubbed of email addresses, long numbers and the user's name in file paths.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use log::{Level, LevelFilter, Log, Metadata, Record};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::json;

const KEEP_LINES: usize = 200;
const LINE_MAX: usize = 400;
const REPORT_URL: &str = "https://minuet-sync.studiko.app/v1/reports";
const CRASH_FILE: &str = "minuet-last-crash.txt";
const CRASH_MAX_AGE_DAYS: u64 = 7;

static RECENT: Lazy<Mutex<VecDeque<String>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(KEEP_LINES)));

struct Recorder {
    inner: env_logger::Logger,
}

impl Log for Recorder {
    fn enabled(&self, metadata: &Metadata) -> bool {
        self.inner.enabled(metadata) || metadata.level() <= Level::Warn
    }

    fn log(&self, record: &Record) {
        if record.level() <= Level::Warn {
            remember(format!("{} {} {}", chrono::Utc::now().format("%H:%M:%S"), record.level(), record.args()), record.target());
        }
        if self.inner.matches(record) {
            self.inner.log(record);
        }
    }

    fn flush(&self) {
        self.inner.flush();
    }
}

fn remember(line: String, target: &str) {
    let line = scrub(&format!("{line} [{target}]"));
    if let Ok(mut recent) = RECENT.lock() {
        if recent.len() == KEEP_LINES {
            recent.pop_front();
        }
        recent.push_back(line);
    }
}

/// Replaces env_logger::init(): same console output, plus the in-memory record of warnings and errors and a
/// crash note. Safe to call more than once.
pub fn init_logging() {
    let inner = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).build();
    let max = inner.filter().max(LevelFilter::Warn);
    if log::set_boxed_logger(Box::new(Recorder { inner })).is_ok() {
        log::set_max_level(max);
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let what = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".into());
        let line = scrub(&format!("{} CRASH {what} at {place}", chrono::Utc::now().format("%Y-%m-%d %H:%M:%S")));
        remember(line.clone(), "panic");
        let _ = std::fs::write(crash_path(), line);
        previous(info);
    }));
}

fn crash_path() -> PathBuf {
    std::env::temp_dir().join(CRASH_FILE)
}

fn last_crash() -> Option<String> {
    let path = crash_path();
    let age = std::fs::metadata(&path).ok()?.modified().ok()?.elapsed().ok()?;
    if age > Duration::from_secs(CRASH_MAX_AGE_DAYS * 86_400) {
        return None;
    }
    std::fs::read_to_string(path).ok().map(|s| s.chars().take(LINE_MAX).collect())
}

static EMAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}").unwrap());
static LONG_NUMBER: Lazy<Regex> = Lazy::new(|| Regex::new(r"\d{7,}").unwrap());
static HOME_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)([\\/](?:Users|home)[\\/])[^\\/\s:]+").unwrap());
static SECRET: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(bearer\s+|mk_|sk-|key=|token=)[A-Za-z0-9._\-]{6,}").unwrap());

/// Removes what could identify someone or unlock something: email addresses, long numbers (phones, accounts),
/// the account name in home folder paths, and anything shaped like a key or token.
pub fn scrub(line: &str) -> String {
    let line = SECRET.replace_all(line, "${1}[hidden]");
    let line = EMAIL.replace_all(&line, "[email]");
    let line = HOME_PATH.replace_all(&line, "${1}[you]");
    let line = LONG_NUMBER.replace_all(&line, "[number]");
    let mut line = line.into_owned();
    if line.chars().count() > LINE_MAX {
        line = line.chars().take(LINE_MAX).collect::<String>() + "...";
    }
    line
}

#[derive(Serialize, Clone)]
pub struct ReportPreview {
    pub version: String,
    pub commit: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
    pub cpu: String,
    pub memory_gb: u64,
    pub lines: Vec<String>,
    pub last_crash: Option<String>,
}

fn preview() -> ReportPreview {
    use sysinfo::System;
    let mut sys = System::new();
    sys.refresh_memory();
    sys.refresh_cpu_all();
    let cpu = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    ReportPreview {
        version: env!("CARGO_PKG_VERSION").to_string(),
        commit: env!("MINUET_BUILD_COMMIT").to_string(),
        os: std::env::consts::OS.to_string(),
        os_version: System::long_os_version().unwrap_or_default(),
        arch: std::env::consts::ARCH.to_string(),
        cpu,
        memory_gb: sys.total_memory() / (1024 * 1024 * 1024),
        lines: RECENT.lock().map(|r| r.iter().cloned().collect()).unwrap_or_default(),
        last_crash: last_crash(),
    }
}

/// Exactly what a report would send besides the user's own words, so Minuet can show it before sending.
#[tauri::command]
pub fn problem_report_preview() -> ReportPreview {
    preview()
}

static EMAIL_SHAPE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$").unwrap());

/// Sends the report. Returns the report's short ID to quote in follow-ups.
#[tauri::command]
pub async fn problem_report_send(
    description: String,
    email: Option<String>,
    include_details: bool,
    page: Option<String>,
) -> Result<String, String> {
    let description = description.trim().to_string();
    if description.chars().count() < 3 {
        return Err("Write a few words about what happened.".into());
    }
    let description: String = description.chars().take(4000).collect();
    let email = email.map(|e| e.trim().to_string()).filter(|e| !e.is_empty());
    if let Some(e) = &email {
        if !EMAIL_SHAPE.is_match(e) {
            return Err("That email address doesn't look right. Fix it or leave it empty.".into());
        }
    }
    let p = preview();
    let mut body = json!({
        "description": description,
        "email": email,
        "version": p.version,
        "commit": p.commit,
        "os": p.os,
        "os_version": p.os_version,
        "arch": p.arch,
        "page": page.map(|s| scrub(&s.chars().take(120).collect::<String>())),
    });
    if include_details {
        body["cpu"] = json!(p.cpu);
        body["memory_gb"] = json!(p.memory_gb);
        body["lines"] = json!(p.lines);
        body["last_crash"] = json!(p.last_crash);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("Minuet/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(REPORT_URL)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Couldn't reach the support inbox. Check your connection, or email it instead.".to_string())?;
    let status = response.status();
    let answer: serde_json::Value = response.json().await.unwrap_or(serde_json::Value::Null);
    if !status.is_success() {
        let message = answer.get("error").and_then(|v| v.as_str()).unwrap_or("The support inbox didn't take the report.");
        return Err(message.to_string());
    }
    if include_details {
        let _ = std::fs::remove_file(crash_path());
    }
    Ok(answer.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_hides_people_and_keys() {
        let s = scrub("sync failed for jane.doe@example.com at C:\\Users\\Jane\\AppData token=abcdef123456 call 4045551234 Bearer mk_abcdefghij");
        assert!(!s.contains("jane.doe"));
        assert!(!s.contains("Jane"));
        assert!(!s.contains("abcdef123456"));
        assert!(!s.contains("4045551234"));
        assert!(!s.contains("mk_abcdefghij"));
        assert!(s.contains("[email]") && s.contains("[you]") && s.contains("[number]") && s.contains("[hidden]"));
        assert_eq!(scrub("/Users/yash/Library/x"), "/Users/[you]/Library/x");
        assert_eq!(scrub("/home/sam/.config"), "/home/[you]/.config");
    }

    #[test]
    fn long_lines_are_cut() {
        assert!(scrub(&"a".repeat(1000)).chars().count() <= LINE_MAX + 3);
    }

    #[test]
    fn only_warnings_and_errors_are_kept() {
        let logger = Recorder { inner: env_logger::Builder::new().filter_level(LevelFilter::Off).build() };
        let before = RECENT.lock().unwrap().len();
        logger.log(&Record::builder().level(Level::Info).target("t").args(format_args!("meeting Board sync")).build());
        assert_eq!(RECENT.lock().unwrap().len(), before);
        logger.log(&Record::builder().level(Level::Error).target("t").args(format_args!("disk full")).build());
        assert!(RECENT.lock().unwrap().back().unwrap().contains("ERROR disk full"));
    }
}
