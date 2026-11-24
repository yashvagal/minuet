//! Encrypted storage for the notes UI's workspace data (calendar, your notes, chats, agent results,
//! action items, settings). Replaces the plain workspace.json the store plugin wrote; the frontend
//! moves that data over on first run and clears the old file.

use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

static CACHE: Mutex<Option<Map<String, Value>>> = Mutex::new(None);
const MAX_BYTES: usize = 50 * 1024 * 1024;

fn path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("workspace.enc"))
        .map_err(|e| format!("Can't find the app data folder: {e}"))
}

fn load<R: Runtime>(app: &AppHandle<R>, cache: &mut Option<Map<String, Value>>) -> Result<(), String> {
    if cache.is_some() {
        return Ok(());
    }
    let map = crate::security::read_secure(&path(app)?)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    *cache = Some(map);
    Ok(())
}

fn persist<R: Runtime>(app: &AppHandle<R>, map: &Map<String, Value>) -> Result<(), String> {
    let text = serde_json::to_string(map).map_err(|e| e.to_string())?;
    if text.len() > MAX_BYTES {
        return Err("Workspace data is too large to save".into());
    }
    crate::security::write_secure(&path(app)?, &text)
}

/// Everything saved so far, as one object keyed like the frontend store.
#[tauri::command]
pub async fn workspace_load<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    let mut cache = CACHE.lock().map_err(|_| "Workspace is busy")?;
    load(&app, &mut cache)?;
    Ok(Value::Object(cache.clone().unwrap_or_default()))
}

/// Saves several keys at once (the frontend batches quick edits such as typing in the notepad).
#[tauri::command]
pub async fn workspace_save<R: Runtime>(app: AppHandle<R>, changes: Map<String, Value>) -> Result<(), String> {
    let mut cache = CACHE.lock().map_err(|_| "Workspace is busy")?;
    load(&app, &mut cache)?;
    let map = cache.get_or_insert_with(Map::new);
    for (key, value) in changes {
        if value.is_null() {
            map.remove(&key);
        } else {
            map.insert(key, value);
        }
    }
    persist(&app, map)
}
