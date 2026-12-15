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

/// Edit by voice: select text, hold this, say what to change.
#[cfg(target_os = "macos")]
pub const DEFAULT_EDIT_SHORTCUT: &str = "alt+shift+space";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_EDIT_SHORTCUT: &str = "ctrl+shift+space";

/// A word or name to always spell one way, plus what the model tends to hear instead.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DictionaryEntry {
    pub term: String,
    pub sounds_like: Vec<String>,
}

/// Say the trigger on its own and the text is typed instead.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Snippet {
    pub trigger: String,
    pub text: String,
}

/// Tone for one app, matched against the focused program's name (for example "slack" or "winword").
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct AppStyle {
    pub app: String,
    /// "as_spoken" | "formal" | "casual" | "very_casual" | "code"
    pub style: String,
}

pub const STYLES: &[&str] = &["as_spoken", "formal", "casual", "very_casual", "code"];

fn default_app_styles() -> Vec<AppStyle> {
    let pairs = [
        ("slack", "casual"),
        ("teams", "casual"),
        ("discord", "very_casual"),
        ("whatsapp", "very_casual"),
        ("telegram", "very_casual"),
        ("messages", "very_casual"),
        ("outlook", "formal"),
        ("thunderbird", "formal"),
        ("winword", "formal"),
        ("code", "code"),
        ("cursor", "code"),
        ("windsurf", "code"),
        ("windowsterminal", "code"),
        ("powershell", "code"),
    ];
    pairs
        .iter()
        .map(|(app, style)| AppStyle { app: app.to_string(), style: style.to_string() })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DictationSettings {
    /// Global shortcut is registered only when this is true.
    pub enabled: bool,
    /// Shortcut in global-hotkey syntax, for example "ctrl+space" or "ctrl+shift+d".
    pub shortcut: String,
    /// true: paste into the focused app. false: leave the text on the clipboard.
    pub auto_paste: bool,
    /// Removes filler words and turns spoken punctuation ("comma", "new line") into marks.
    pub cleanup: bool,
    /// Uses the summary model to apply corrections ("no wait, Friday"), lists, names and the tone.
    pub ai_polish: bool,
    /// Boosts quiet speech before transcription.
    pub whisper_mode: bool,
    pub dictionary: Vec<DictionaryEntry>,
    pub snippets: Vec<Snippet>,
    pub default_style: String,
    pub app_styles: Vec<AppStyle>,
    pub edit_enabled: bool,
    pub edit_shortcut: String,
    /// Adds new words to the dictionary when you correct a dictation in Minuet.
    pub auto_learn: bool,
    /// Allows polish and edit by voice to use a cloud summary model. Off by default: dictation stays on this computer.
    pub allow_cloud_ai: bool,
    /// Edit by voice can read your meeting notes, so replies and drafts use what was really said.
    pub use_meeting_notes: bool,
    /// The speech model leans toward dictionary words (and the meeting's names) while it listens, in
    /// dictation and in meetings. Only on Parakeet.
    pub boost_words: bool,
    /// Short dictations without an app tone are laid out by the fast formatting model (once downloaded)
    /// instead of the notes model.
    pub fast_formatting: bool,
}

impl Default for DictationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            shortcut: DEFAULT_SHORTCUT.to_string(),
            auto_paste: true,
            cleanup: true,
            ai_polish: true,
            whisper_mode: true,
            dictionary: Vec::new(),
            snippets: Vec::new(),
            default_style: "as_spoken".to_string(),
            app_styles: default_app_styles(),
            edit_enabled: true,
            edit_shortcut: DEFAULT_EDIT_SHORTCUT.to_string(),
            auto_learn: true,
            allow_cloud_ai: false,
            use_meeting_notes: true,
            boost_words: true,
            fast_formatting: true,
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
    let settings = load_file(app);
    publish_vocabulary(&settings);
    settings
}

/// Tells the speech model which words to lean toward.
fn publish_vocabulary(settings: &DictationSettings) {
    crate::parakeet_engine::vocabulary::set_dictionary(
        crate::parakeet_engine::vocabulary::dictionary_terms(&settings.dictionary),
        settings.boost_words,
    );
}

fn load_file<R: Runtime>(app: &AppHandle<R>) -> DictationSettings {
    let path = match settings_path(app) {
        Ok(p) => p,
        Err(e) => {
            log::warn!("Dictation settings: {e}; using defaults");
            return DictationSettings::default();
        }
    };
    match crate::security::read_secure(&path).ok_or(()) {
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
    crate::security::write_secure(&path, &text).map_err(|e| format!("Could not save dictation settings: {e}"))?;
    publish_vocabulary(settings);
    Ok(())
}
