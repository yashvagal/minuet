//! Dictation settings, stored as JSON in the app config folder (dictation.json).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

/// Default shortcut. Same keys Handy uses: Ctrl+Space on Windows and Linux,
/// Option+Space on macOS (Cmd+Space is Spotlight).
#[cfg(target_os = "macos")]
pub const DEFAULT_SHORTCUT: &str = "alt+space";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_SHORTCUT: &str = "ctrl+space";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DictationSettings {
    /// Global shortcut is registered only when this is true.
    pub enabled: bool,
    /// Shortcut in global-hotkey syntax, for example "ctrl+space" or "ctrl+shift+d".
    pub shortcut: String,
    /// true: paste into the focused app. false: leave the text on the clipboard.
    pub auto_paste: bool,
}

impl Default for DictationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            shortcut: DEFAULT_SHORTCUT.to_string(),
            auto_paste: true,
        }
    }
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Could not find the app config folder: {e}"))?;
    Ok(dir.join("dictation.json"))
}

pub fn load<R: Runtime>(app: &AppHandle<R>) -> DictationSettings {
    let path = match settings_path(app) {
        Ok(p) => p,
        Err(e) => {
            log::warn!("Dictation settings: {e}; using defaults");
            return DictationSettings::default();
        }
    };
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            log::warn!("Dictation settings at {path:?} are invalid ({e}); using defaults");
            DictationSettings::default()
        }),
        Err(_) => DictationSettings::default(),
    }
}

pub fn save<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {parent:?}: {e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Could not save dictation settings: {e}"))
}
