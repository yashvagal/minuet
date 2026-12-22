//! Start Minuet with Windows, hidden in the tray, so the meeting card can appear before a meeting even
//! when the user never opened the app that day (Granola runs the same way). On by default the first time
//! the installed app runs; Settings > General turns it off. Launches from login carry `--minimized`.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_autostart::ManagerExt;

pub const MINIMIZED_ARG: &str = "--minimized";

#[derive(Default, Serialize, Deserialize)]
struct AutostartState {
    /// Set once the first-run default was applied, so turning it off sticks.
    configured: bool,
}

fn state_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("autostart.json"))
}

pub fn launched_minimized() -> bool {
    std::env::args().any(|a| a == MINIMIZED_ARG) || crate::distribution::launched_at_startup()
}

/// Called from setup: applies the on-by-default choice once, and keeps the window hidden for login launches.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    if launched_minimized() {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        // Once the page has loaded, a window that stayed in the tray keeps its memory low.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let hidden = app.get_webview_window("main").map(|w| !w.is_visible().unwrap_or(true)).unwrap_or(false);
            if hidden {
                crate::webview_memory::set_low(&app, true);
            }
        });
    }
    // Development builds never register themselves to start at login. The Store copy's startup task is on
    // from its manifest (Windows switches it on after the first launch), so there's nothing to write.
    if cfg!(debug_assertions) || crate::distribution::is_packaged() {
        return;
    }
    let Some(path) = state_path(app) else { return };
    let state: AutostartState = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if state.configured {
        return;
    }
    match app.autolaunch().enable() {
        Ok(()) => log::info!("Start with Windows turned on (first run)"),
        Err(e) => log::warn!("Could not turn on start with Windows: {e}"),
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, serde_json::to_string(&AutostartState { configured: true }).unwrap_or_default());
}

#[tauri::command]
pub async fn autostart_get<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    if crate::distribution::is_packaged() {
        return crate::distribution::startup_task_enabled();
    }
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn autostart_set<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<bool, String> {
    if crate::distribution::is_packaged() {
        return crate::distribution::set_startup_task(enabled);
    }
    let manager = app.autolaunch();
    if enabled { manager.enable() } else { manager.disable() }.map_err(|e| format!("Could not change start with Windows: {e}"))?;
    manager.is_enabled().map_err(|e| e.to_string())
}
