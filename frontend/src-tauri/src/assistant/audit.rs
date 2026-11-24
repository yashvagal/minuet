//! Activity log: an append-only record of sensitive actions (exports, deletions, settings changes,
//! anything sent to a cloud model). Each line carries the hash of the line before it, so an edit made
//! outside the app shows up as a broken chain. The app offers no way to edit or delete entries.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

static LOCK: Mutex<()> = Mutex::new(());
const GENESIS: &str = "minuet-activity-log-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub at: String,
    pub event: String,
    pub detail: String,
    pub prev: String,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuditView {
    pub entries: Vec<AuditEntry>,
    pub total: usize,
    /// false when a line was changed or removed outside the app.
    pub intact: bool,
}

fn log_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("activity-log.jsonl"))
        .map_err(|e| format!("Could not find the app data folder: {e}"))
}

fn hash_of(prev: &str, at: &str, event: &str, detail: &str) -> String {
    let mut hasher = Sha256::new();
    for part in [prev, at, event, detail] {
        hasher.update(part.as_bytes());
        hasher.update([0u8]);
    }
    format!("{:x}", hasher.finalize())
}

fn read_all(path: &PathBuf) -> Vec<AuditEntry> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(crate::security::open_line)
        .filter_map(|line| serde_json::from_str::<AuditEntry>(&line).ok())
        .collect()
}

fn chain_intact(entries: &[AuditEntry]) -> bool {
    let mut prev = GENESIS.to_string();
    for entry in entries {
        if entry.prev != prev || entry.hash != hash_of(&entry.prev, &entry.at, &entry.event, &entry.detail) {
            return false;
        }
        prev = entry.hash.clone();
    }
    true
}

/// Never fails the caller: a logging problem is written to the app log instead.
pub fn record<R: Runtime>(app: &AppHandle<R>, event: &str, detail: &str) {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = match log_path(app) {
        Ok(p) => p,
        Err(e) => {
            log::warn!("Activity log: {e}");
            return;
        }
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let prev = read_all(&path).last().map(|e| e.hash.clone()).unwrap_or_else(|| GENESIS.to_string());
    let at = chrono::Utc::now().to_rfc3339();
    let event = event.chars().take(80).collect::<String>();
    let detail = detail.chars().take(500).collect::<String>();
    let entry = AuditEntry { hash: hash_of(&prev, &at, &event, &detail), at, event, detail, prev };
    let line = match serde_json::to_string(&entry).map_err(|e| e.to_string()).and_then(|l| crate::security::seal_line(&l)) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("Activity log: {e}");
            return;
        }
    };
    let result = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| writeln!(file, "{line}"));
    if let Err(e) = result {
        log::warn!("Activity log not written: {e}");
    }
}

#[tauri::command]
pub async fn audit_record<R: Runtime>(app: AppHandle<R>, event: String, detail: String) -> Result<(), String> {
    record(&app, &event, &detail);
    Ok(())
}

#[tauri::command]
pub async fn audit_list<R: Runtime>(app: AppHandle<R>, limit: Option<usize>) -> Result<AuditView, String> {
    let path = log_path(&app)?;
    let all = {
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        read_all(&path)
    };
    let intact = chain_intact(&all);
    let total = all.len();
    let entries = all.into_iter().rev().take(limit.unwrap_or(200)).collect();
    Ok(AuditView { entries, total, intact })
}

/// The whole log as CSV, for an auditor or a backup.
#[tauri::command]
pub async fn audit_export_csv<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    let path = log_path(&app)?;
    let all = {
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        read_all(&path)
    };
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let mut csv = String::from("time_utc,event,detail,previous_hash,hash\n");
    for e in &all {
        csv.push_str(&format!("{},{},{},{},{}\n", quote(&e.at), quote(&e.event), quote(&e.detail), e.prev, e.hash));
    }
    record(&app, "activity_log_exported", &format!("{} entries", all.len()));
    Ok(csv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_tampering() {
        let mut prev = GENESIS.to_string();
        let mut entries = Vec::new();
        for (i, event) in ["export", "delete"].iter().enumerate() {
            let at = format!("2026-11-24T00:00:0{i}Z");
            let hash = hash_of(&prev, &at, event, "x");
            entries.push(AuditEntry { at, event: event.to_string(), detail: "x".into(), prev: prev.clone(), hash: hash.clone() });
            prev = hash;
        }
        assert!(chain_intact(&entries));
        entries[0].detail = "changed".into();
        assert!(!chain_intact(&entries));
    }
}
