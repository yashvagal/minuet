//! Tauri commands for Settings > Connections, plus the hooks that send a meeting after its summary is saved.

use super::logic::{self, Cairn, IntegrationSettings, SendReport, Sync};
use crate::state::AppState;
use serde::Serialize;
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, Runtime};

/// One send or settings change at a time, so two meetings finishing together don't both create the Cairn database.
fn lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| format!("Can't find the app data folder: {}", e))
}

fn save(dir: &std::path::Path, s: &IntegrationSettings) -> Result<(), String> {
    logic::save_settings(dir, s).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct CairnView {
    pub enabled: bool,
    pub token_hint: Option<String>,
    pub workspace: Option<String>,
    pub include_transcript: bool,
    pub base_url: String,
    pub has_database: bool,
}

#[derive(Serialize)]
pub struct SyncView {
    pub enabled: bool,
    pub key_hint: Option<String>,
    pub include_transcript: bool,
    pub base_url: String,
    pub connector_url: String,
}

#[derive(Serialize)]
pub struct ConnectionsView {
    pub cairn: CairnView,
    pub sync: SyncView,
}

fn view(s: &IntegrationSettings) -> ConnectionsView {
    let cairn_base = logic::clean_base_url(s.cairn.base_url.as_deref(), logic::DEFAULT_CAIRN_URL).unwrap_or_else(|_| logic::DEFAULT_CAIRN_URL.into());
    let sync_base = logic::clean_base_url(s.sync.base_url.as_deref(), logic::DEFAULT_SYNC_URL).unwrap_or_else(|_| logic::DEFAULT_SYNC_URL.into());
    ConnectionsView {
        cairn: CairnView {
            enabled: s.cairn.enabled,
            token_hint: logic::mask(&s.cairn.token),
            workspace: s.cairn.workspace.clone(),
            include_transcript: s.cairn.include_transcript,
            base_url: cairn_base,
            has_database: s.cairn.database_id.is_some(),
        },
        sync: SyncView {
            enabled: s.sync.enabled,
            key_hint: logic::mask(&s.sync.key),
            include_transcript: s.sync.include_transcript,
            connector_url: format!("{}/mcp", sync_base),
            base_url: sync_base,
        },
    }
}

#[tauri::command]
pub async fn integrations_get_settings<R: Runtime>(app: AppHandle<R>) -> Result<ConnectionsView, String> {
    Ok(view(&logic::load_settings(&data_dir(&app)?)))
}

/// `token`: None keeps the saved key, "" removes it, anything else replaces it.
#[tauri::command]
pub async fn integrations_save_cairn<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
    token: Option<String>,
    workspace: Option<String>,
    include_transcript: bool,
) -> Result<ConnectionsView, String> {
    let _g = lock().lock().await;
    let dir = data_dir(&app)?;
    let mut s = logic::load_settings(&dir);
    let workspace = workspace.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
    if let Some(t) = token {
        let t = t.trim().to_string();
        if t.is_empty() {
            s.cairn.token = None;
        } else if !logic::valid_cairn_token(&t) {
            return Err("That doesn't look like a Cairn API key. It starts with ck_ and is 51 characters long.".into());
        } else {
            if s.cairn.token.as_deref() != Some(t.as_str()) {
                s.cairn.database_id = None;
            }
            s.cairn.token = Some(t);
        }
    }
    if s.cairn.workspace != workspace {
        s.cairn.database_id = None;
    }
    s.cairn.workspace = workspace;
    s.cairn.include_transcript = include_transcript;
    s.cairn.enabled = enabled && s.cairn.token.is_some();
    save(&dir, &s)?;
    Ok(view(&s))
}

/// Checks the saved Cairn key. Returns the names of a few databases it can see.
#[tauri::command]
pub async fn integrations_test_cairn<R: Runtime>(app: AppHandle<R>) -> Result<Vec<String>, String> {
    let s = logic::load_settings(&data_dir(&app)?);
    let c = Cairn::new(&s.cairn).map_err(|e| e.to_string())?;
    c.test().await.map_err(|e| e.to_string())
}

/// Shares one meeting's notes as a read-only web page on Minuet Sync and returns the link. Makes a sync key the
/// first time without turning on meeting sync: only the notes passed here leave this computer.
#[tauri::command]
pub async fn share_meeting_link<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
    title: String,
    date: Option<String>,
    markdown: String,
) -> Result<String, String> {
    if markdown.trim().is_empty() {
        return Err("There are no notes to share yet.".into());
    }
    let dir = data_dir(&app)?;
    let s = {
        let _g = lock().lock().await;
        let mut s = logic::load_settings(&dir);
        if s.sync.key.as_deref().map(logic::valid_sync_key) != Some(true) {
            let key = Sync::new(&s.sync).map_err(|e| e.to_string())?.create_account().await.map_err(|e| e.to_string())?;
            s.sync.key = Some(key);
            save(&dir, &s)?;
        }
        s
    };
    let url = Sync::new(&s.sync)
        .map_err(|e| e.to_string())?
        .put_share(&meeting_id, &title, date.as_deref(), &markdown)
        .await
        .map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, "notes_shared_as_link", &format!("notes of meeting {} shared as a web link", meeting_id));
    Ok(url)
}

#[tauri::command]
pub async fn unshare_meeting_link<R: Runtime>(app: AppHandle<R>, meeting_id: String) -> Result<(), String> {
    let s = logic::load_settings(&data_dir(&app)?);
    if s.sync.key.is_none() {
        return Ok(());
    }
    Sync::new(&s.sync).map_err(|e| e.to_string())?.delete_share(&meeting_id).await.map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, "notes_link_stopped", &format!("stopped sharing meeting {}", meeting_id));
    Ok(())
}

/// Shares a folder: a page listing meetings already shared with share_meeting_link (their links in share_urls).
#[tauri::command]
pub async fn share_folder_link<R: Runtime>(app: AppHandle<R>, folder_key: String, title: String, share_urls: Vec<String>) -> Result<String, String> {
    let s = logic::load_settings(&data_dir(&app)?);
    if s.sync.key.is_none() {
        return Err("Share a meeting first, then the folder.".into());
    }
    let url = Sync::new(&s.sync)
        .map_err(|e| e.to_string())?
        .put_share_set(&folder_key, &title, &share_urls)
        .await
        .map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, "folder_shared_as_link", &format!("folder {} shared as a web link ({} meetings)", folder_key, share_urls.len()));
    Ok(url)
}

#[tauri::command]
pub async fn unshare_folder_link<R: Runtime>(app: AppHandle<R>, folder_key: String) -> Result<(), String> {
    let s = logic::load_settings(&data_dir(&app)?);
    if s.sync.key.is_none() {
        return Ok(());
    }
    Sync::new(&s.sync).map_err(|e| e.to_string())?.delete_share_set(&folder_key).await.map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, "folder_link_stopped", &format!("stopped sharing folder {}", folder_key));
    Ok(())
}

/// Turns Minuet Sync on, making a sync account the first time.
#[tauri::command]
pub async fn integrations_enable_sync<R: Runtime>(app: AppHandle<R>, include_transcript: bool) -> Result<ConnectionsView, String> {
    let _g = lock().lock().await;
    let dir = data_dir(&app)?;
    let mut s = logic::load_settings(&dir);
    if s.sync.key.as_deref().map(logic::valid_sync_key) != Some(true) {
        let key = Sync::new(&s.sync).map_err(|e| e.to_string())?.create_account().await.map_err(|e| e.to_string())?;
        s.sync.key = Some(key);
    }
    s.sync.enabled = true;
    s.sync.include_transcript = include_transcript;
    save(&dir, &s)?;
    Ok(view(&s))
}

#[tauri::command]
pub async fn integrations_set_sync_options<R: Runtime>(app: AppHandle<R>, enabled: bool, include_transcript: bool) -> Result<ConnectionsView, String> {
    let _g = lock().lock().await;
    let dir = data_dir(&app)?;
    let mut s = logic::load_settings(&dir);
    s.sync.enabled = enabled && s.sync.key.is_some();
    s.sync.include_transcript = include_transcript;
    save(&dir, &s)?;
    Ok(view(&s))
}

/// The full sync key, for pasting into Claude's connector settings. Only ever shown on this computer.
#[tauri::command]
pub async fn integrations_reveal_sync_key<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    logic::load_settings(&data_dir(&app)?).sync.key.ok_or_else(|| "Turn on Minuet Sync first.".into())
}

/// Deletes every synced meeting and the sync account on the server, then forgets the key here.
#[tauri::command]
pub async fn integrations_delete_sync<R: Runtime>(app: AppHandle<R>) -> Result<ConnectionsView, String> {
    let _g = lock().lock().await;
    let dir = data_dir(&app)?;
    let mut s = logic::load_settings(&dir);
    if s.sync.key.is_some() {
        Sync::new(&s.sync).map_err(|e| e.to_string())?.delete_account().await.map_err(|e| e.to_string())?;
    }
    s.sync.key = None;
    s.sync.enabled = false;
    save(&dir, &s)?;
    Ok(view(&s))
}

/// Sends the daily brief to Minuet Sync when Sync is on. Returns false (and does nothing) when it's off.
#[tauri::command]
pub async fn integrations_send_brief<R: Runtime>(app: AppHandle<R>, day: String, text: String) -> Result<bool, String> {
    let valid_day = day.len() == 10 && chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").is_ok();
    if !valid_day {
        return Err("The brief needs a date like 2026-12-02.".into());
    }
    let s = logic::load_settings(&data_dir(&app)?);
    if !s.sync.enabled || s.sync.key.is_none() {
        return Ok(false);
    }
    Sync::new(&s.sync).map_err(|e| e.to_string())?.put_brief(&day, &text).await.map_err(|e| e.to_string())?;
    Ok(true)
}

async fn send_one(dir: &std::path::Path, pool: &SqlitePool, meeting_id: &str) -> Result<SendReport, String> {
    let _g = lock().lock().await;
    let mut s = logic::load_settings(dir);
    let (report, new_db) = logic::send_meeting(pool, &s, meeting_id).await.map_err(|e| e.to_string())?;
    if let Some(db) = new_db {
        s.cairn.database_id = Some(db);
        save(dir, &s)?;
    }
    Ok(report)
}

/// Sends (or re-sends) one meeting to everything that is turned on.
#[tauri::command]
pub async fn integrations_send_meeting<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
) -> Result<SendReport, String> {
    send_one(&data_dir(&app)?, state.db_manager.pool(), &meeting_id).await
}

#[derive(Serialize)]
pub struct SendAllReport {
    pub total: usize,
    pub sent: usize,
    pub failed: usize,
    pub last_error: Option<String>,
}

/// Sends every past meeting, oldest first. Meetings already in Cairn get their columns updated, not duplicated.
#[tauri::command]
pub async fn integrations_send_all<R: Runtime>(app: AppHandle<R>, state: tauri::State<'_, AppState>) -> Result<SendAllReport, String> {
    let dir = data_dir(&app)?;
    let pool = state.db_manager.pool().clone();
    let ids = logic::all_meeting_ids(&pool).await.map_err(|e| e.to_string())?;
    let mut out = SendAllReport { total: ids.len(), sent: 0, failed: 0, last_error: None };
    for id in ids {
        match send_one(&dir, &pool, &id).await {
            Ok(r) => {
                let err = [r.cairn.as_deref(), r.sync.as_deref()].into_iter().flatten().find(|x| x.starts_with("error"));
                if let Some(e) = err {
                    out.failed += 1;
                    out.last_error = Some(e.to_string());
                } else {
                    out.sent += 1;
                }
            }
            Err(e) => {
                out.failed += 1;
                out.last_error = Some(e);
            }
        }
    }
    Ok(out)
}

/// Called after a summary is saved. Runs in the background and never blocks or fails the summary.
pub fn spawn_after_summary<R: Runtime>(app: &AppHandle<R>, pool: SqlitePool, meeting_id: String) {
    let Ok(dir) = data_dir(app) else { return };
    let s = logic::load_settings(&dir);
    if !s.cairn.enabled && !s.sync.enabled {
        return;
    }
    tauri::async_runtime::spawn(async move {
        match send_one(&dir, &pool, &meeting_id).await {
            Ok(r) => log::info!("integrations: meeting {} sent (cairn: {:?}, sync: {:?})", meeting_id, r.cairn, r.sync),
            Err(e) => log::warn!("integrations: meeting {} not sent: {}", meeting_id, e),
        }
    });
}

/// Called after a meeting is deleted, so it also leaves Minuet Sync (and Claude). Cairn rows are left for the user.
pub fn spawn_after_delete<R: Runtime>(app: &AppHandle<R>, meeting_id: String) {
    let Ok(dir) = data_dir(app) else { return };
    let s = logic::load_settings(&dir);
    if s.sync.key.is_none() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let res = async { Sync::new(&s.sync)?.delete_meeting(&meeting_id).await }.await;
        if let Err(e) = res {
            log::warn!("integrations: couldn't remove meeting {} from Minuet Sync: {}", meeting_id, e);
        }
    });
}
