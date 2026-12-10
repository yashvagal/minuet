//! A keyboard shortcut that starts and stops meeting recording from any app, like a recorder's one button.
//! Starting brings Minuet forward (the recording starts on Home); stopping does not, so a call stays in front.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Ctrl+Alt+R (Control+Option+R on a Mac): free in browsers, Zoom, Teams and Meet, unlike Ctrl+Shift+R (hard reload).
pub const DEFAULT_SHORTCUT: &str = "ctrl+alt+r";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecorderShortcut {
    pub enabled: bool,
    pub shortcut: String,
}

impl Default for RecorderShortcut {
    fn default() -> Self {
        Self { enabled: true, shortcut: DEFAULT_SHORTCUT.to_string() }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RecorderShortcutStatus {
    pub enabled: bool,
    pub shortcut: String,
    /// The shortcut that is actually registered right now, if any.
    pub registered: Option<String>,
    pub error: Option<String>,
}

static REGISTERED: Mutex<Option<String>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

pub fn normalize(raw: &str) -> String {
    raw.split('+')
        .map(|part| part.trim().to_lowercase())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("+")
}

fn path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| format!("Could not find the app config folder: {e}"))?;
    Ok(dir.join("recorder-shortcut.json"))
}

fn load<R: Runtime>(app: &AppHandle<R>) -> RecorderShortcut {
    path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save<R: Runtime>(app: &AppHandle<R>, value: &RecorderShortcut) -> Result<(), String> {
    let p = path(app)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {parent:?}: {e}"))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(&p, text).map_err(|e| format!("Could not save the shortcut: {e}"))
}

fn set_error(message: Option<String>) {
    if let Ok(mut e) = LAST_ERROR.lock() {
        *e = message;
    }
}

fn apply<R: Runtime>(app: &AppHandle<R>, value: &RecorderShortcut) -> Result<(), String> {
    let manager = app.global_shortcut();
    let mut registered = REGISTERED.lock().map_err(|_| "Shortcut state is unavailable".to_string())?;
    if let Some(previous) = registered.take() {
        if let Err(e) = manager.unregister(previous.as_str()) {
            log::warn!("Recorder shortcut: could not unregister '{previous}': {e}");
        }
    }
    if !value.enabled {
        set_error(None);
        return Ok(());
    }
    let shortcut = normalize(&value.shortcut);
    if let Err(e) = shortcut.parse::<Shortcut>() {
        let message = format!("'{}' is not a valid shortcut: {e}", value.shortcut);
        set_error(Some(message.clone()));
        return Err(message);
    }
    let result = manager.on_shortcut(shortcut.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            crate::tray::shortcut_toggle_recording(app);
        }
    });
    match result {
        Ok(()) => {
            log::info!("Recorder shortcut registered: {shortcut}");
            *registered = Some(shortcut);
            set_error(None);
            Ok(())
        }
        Err(e) => {
            let message = format!("Could not use {shortcut}. Another app (or dictation) may already use it, so try a different one. ({e})");
            set_error(Some(message.clone()));
            Err(message)
        }
    }
}

/// Called once from setup.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let value = load(app);
    if let Err(e) = apply(app, &value) {
        log::warn!("Recorder shortcut not registered: {e}");
    }
}

fn status<R: Runtime>(app: &AppHandle<R>) -> RecorderShortcutStatus {
    let value = load(app);
    RecorderShortcutStatus {
        enabled: value.enabled,
        shortcut: value.shortcut,
        registered: REGISTERED.lock().ok().and_then(|r| r.clone()),
        error: LAST_ERROR.lock().ok().and_then(|e| e.clone()),
    }
}

#[tauri::command]
pub fn recorder_shortcut_get<R: Runtime>(app: AppHandle<R>) -> RecorderShortcutStatus {
    status(&app)
}

#[tauri::command]
pub fn recorder_shortcut_set<R: Runtime>(app: AppHandle<R>, enabled: bool, shortcut: String) -> RecorderShortcutStatus {
    let value = RecorderShortcut { enabled, shortcut: normalize(&shortcut) };
    if let Err(e) = save(&app, &value) {
        set_error(Some(e));
        return status(&app);
    }
    let _ = apply(&app, &value);
    status(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcut_parses_and_normalizes() {
        assert!(DEFAULT_SHORTCUT.parse::<Shortcut>().is_ok());
        assert_eq!(normalize(" Ctrl + Alt + R "), "ctrl+alt+r");
        assert_eq!(RecorderShortcut::default().shortcut, "ctrl+alt+r");
    }
}
