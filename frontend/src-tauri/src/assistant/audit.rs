//! Activity log: an append-only record of sensitive actions (exports, deletions, settings changes,
//! anything sent to a cloud model). Each entry carries the hash of the one before it.
//!
//! Three places hold it, so a change made outside Minuet is caught and undone:
//! - activity-log.jsonl in the app data folder (each line encrypted);
//! - the activity_log table in the encrypted database, whose triggers refuse any change or removal;
//! - a marker of the latest entry (count and hash) in the OS credential store.
//! When the file and the database disagree, the longer valid chain that matches the marker wins and
//! the file is rewritten from it. The app itself offers no way to edit or delete entries.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

static LOCK: Mutex<()> = Mutex::new(());
const GENESIS: &str = "minuet-activity-log-v1";
const ANCHOR_ACCOUNT: &str = "minuet-activity-head";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, sqlx::FromRow)]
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
    /// false when the log was changed in a way the copies could not undo.
    pub intact: bool,
    /// Entries put back into the log file from the protected copy during this check.
    pub restored: usize,
    /// What was found, in plain words, when something had been changed.
    pub note: Option<String>,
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

/// Lines that could not be opened count as damage, so they are reported rather than skipped silently.
fn read_file(path: &PathBuf) -> (Vec<AuditEntry>, usize) {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut entries = Vec::new();
    let mut unreadable = 0;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match crate::security::open_line(line).and_then(|l| serde_json::from_str::<AuditEntry>(&l).ok()) {
            Some(entry) => entries.push(entry),
            None => unreadable += 1,
        }
    }
    (entries, unreadable)
}

fn write_file(path: &PathBuf, entries: &[AuditEntry]) -> Result<(), String> {
    let mut text = String::new();
    for entry in entries {
        let line = serde_json::to_string(entry).map_err(|e| e.to_string())?;
        text.push_str(&crate::security::seal_line(&line)?);
        text.push('\n');
    }
    let tmp = path.with_extension("jsonl.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Length of the valid chain from the start (entries after the first break don't count).
fn valid_prefix(entries: &[AuditEntry]) -> usize {
    let mut prev = GENESIS.to_string();
    for (i, entry) in entries.iter().enumerate() {
        if entry.prev != prev || entry.hash != hash_of(&entry.prev, &entry.at, &entry.event, &entry.detail) {
            return i;
        }
        prev = entry.hash.clone();
    }
    entries.len()
}

#[cfg(test)]
fn chain_intact(entries: &[AuditEntry]) -> bool {
    valid_prefix(entries) == entries.len()
}

fn anchor<R: Runtime>(app: &AppHandle<R>) -> Option<(usize, String)> {
    let value = crate::security::keystore::get_value(app, ANCHOR_ACCOUNT)?;
    let (count, hash) = value.split_once(':')?;
    Some((count.parse().ok()?, hash.to_string()))
}

fn set_anchor<R: Runtime>(app: &AppHandle<R>, count: usize, hash: &str) {
    if let Err(e) = crate::security::keystore::set_value(app, ANCHOR_ACCOUNT, &format!("{count}:{hash}")) {
        log::warn!("Activity log marker not saved: {e}");
    }
}

fn pool<R: Runtime>(app: &AppHandle<R>) -> Option<SqlitePool> {
    app.try_state::<crate::state::AppState>().map(|s| s.db_manager.pool().clone())
}

async fn db_entries(pool: &SqlitePool) -> Result<Vec<AuditEntry>, sqlx::Error> {
    sqlx::query_as::<_, AuditEntry>("SELECT at, event, detail, prev, hash FROM activity_log ORDER BY seq")
        .fetch_all(pool)
        .await
}

async fn db_insert(pool: &SqlitePool, entry: &AuditEntry, seq: usize) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT OR IGNORE INTO activity_log (seq, at, event, detail, prev, hash) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(seq as i64)
        .bind(&entry.at)
        .bind(&entry.event)
        .bind(&entry.detail)
        .bind(&entry.prev)
        .bind(&entry.hash)
        .execute(pool)
        .await?;
    Ok(())
}

/// Adds the entries the database copy doesn't have yet (positions from `from` on). Only ever inserts.
async fn db_append(pool: &SqlitePool, entries: &[AuditEntry], from: usize) -> Result<(), sqlx::Error> {
    for (i, entry) in entries.iter().enumerate().skip(from) {
        db_insert(pool, entry, i + 1).await?;
    }
    Ok(())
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
    let (existing, _) = read_file(&path);
    let prev = existing.last().map(|e| e.hash.clone()).unwrap_or_else(|| GENESIS.to_string());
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
        return;
    }
    let seq = existing.len() + 1;
    set_anchor(app, seq, &entry.hash);
    if let Some(pool) = pool(app) {
        tauri::async_runtime::spawn(async move {
            if let Err(e) = db_insert(&pool, &entry, seq).await {
                log::warn!("Activity log copy not saved: {e}");
            }
        });
    }
}

/// Checks the file against the protected copy and the marker, repairs the file when it can, and
/// returns every entry. Missing copies (database not ready, no marker yet) are filled in from a valid file.
async fn check_and_load<R: Runtime>(app: &AppHandle<R>) -> Result<(Vec<AuditEntry>, bool, usize, Option<String>), String> {
    let path = log_path(app)?;
    let (file, unreadable) = {
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        read_file(&path)
    };
    let db = match pool(app) {
        Some(pool) => Some((pool.clone(), db_entries(&pool).await.map_err(|e| e.to_string())?)),
        None => None,
    };
    let marker = anchor(app);

    let db_list = db.as_ref().map(|(_, list)| list.clone()).unwrap_or_default();
    let file_valid = valid_prefix(&file);
    let db_valid = valid_prefix(&db_list);
    // Trust the longer valid chain. A database copy that is merely behind (it missed entries
    // written before the database opened) loses to the file; a cut or edited file loses to the copy.
    let best: Vec<AuditEntry> = if db_valid > file_valid { db_list[..db_valid].to_vec() } else { file[..file_valid].to_vec() };

    let mut notes = Vec::new();
    let mut intact = true;
    if let Some((count, hash)) = &marker {
        let confirmed = *count == 0 || best.get(count - 1).map(|e| &e.hash == hash).unwrap_or(false);
        if !confirmed {
            intact = false;
            notes.push(format!(
                "The log should have at least {count} entries, but only {} could be confirmed. Entries were removed outside Minuet.",
                best.len()
            ));
        }
    }

    let mut restored = 0;
    let repaired = unreadable > 0 || file != best;
    if repaired {
        restored = best.len().saturating_sub(file_valid);
        if unreadable > 0 {
            notes.push(format!("{unreadable} line(s) in the log file could not be read."));
        }
        notes.push("The log file had been changed outside Minuet. It was rebuilt from the protected copy.".into());
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        write_file(&path, &best)?;
    }
    if let Some((pool, list)) = &db {
        if db_valid < list.len() || (!list.is_empty() && !best.starts_with(&list[..db_valid])) {
            intact = false;
            notes.push("The protected copy in the database had been changed outside Minuet.".into());
        } else if best.len() > list.len() {
            db_append(pool, &best, list.len()).await.map_err(|e| e.to_string())?;
        }
    }
    if marker.as_ref().map(|(c, _)| *c < best.len()).unwrap_or(true) {
        if let Some(last) = best.last() {
            set_anchor(app, best.len(), &last.hash);
        }
    }
    let note = if notes.is_empty() { None } else { Some(notes.join(" ")) };
    if repaired {
        // Logged after the repair, so the event itself sits on the trusted chain.
        record(app, "activity_log_restored", note.as_deref().unwrap_or_default());
    }
    Ok((best, intact, restored, note))
}

#[tauri::command]
pub async fn audit_record<R: Runtime>(app: AppHandle<R>, event: String, detail: String) -> Result<(), String> {
    record(&app, &event, &detail);
    Ok(())
}

#[tauri::command]
pub async fn audit_list<R: Runtime>(app: AppHandle<R>, limit: Option<usize>) -> Result<AuditView, String> {
    let (all, intact, restored, note) = check_and_load(&app).await?;
    let total = all.len();
    let entries = all.into_iter().rev().take(limit.unwrap_or(200)).collect();
    Ok(AuditView { entries, total, intact, restored, note })
}

/// The whole log as CSV, for an auditor or a backup.
#[tauri::command]
pub async fn audit_export_csv<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    let (all, _, _, _) = check_and_load(&app).await?;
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

    fn chain(n: usize) -> Vec<AuditEntry> {
        let mut prev = GENESIS.to_string();
        let mut entries = Vec::new();
        for i in 0..n {
            let at = format!("2026-11-24T00:00:{i:02}Z");
            let hash = hash_of(&prev, &at, "export", "x");
            entries.push(AuditEntry { at, event: "export".into(), detail: "x".into(), prev: prev.clone(), hash: hash.clone() });
            prev = hash;
        }
        entries
    }

    #[test]
    fn detects_tampering() {
        let mut entries = chain(3);
        assert!(chain_intact(&entries));
        entries[1].detail = "changed".into();
        assert!(!chain_intact(&entries));
        assert_eq!(valid_prefix(&entries), 1);
    }

    #[test]
    fn database_copy_refuses_changes() {
        tauri::async_runtime::block_on(async {
            let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
            sqlx::raw_sql(include_str!("../../migrations/20261124010000_add_activity_log_copy.sql")).execute(&pool).await.unwrap();
            let entries = chain(2);
            db_append(&pool, &entries, 0).await.unwrap();
            assert_eq!(db_entries(&pool).await.unwrap(), entries);
            assert!(sqlx::query("DELETE FROM activity_log").execute(&pool).await.is_err());
            assert!(sqlx::query("UPDATE activity_log SET detail = 'y'").execute(&pool).await.is_err());
            assert_eq!(db_entries(&pool).await.unwrap().len(), 2);
        });
    }
}
