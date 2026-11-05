//! Dictation: hold a shortcut anywhere, speak, release, and the text is typed into
//! whatever app has focus. Runs fully on device with the transcription model chosen
//! in Settings > Transcription (Whisper or Parakeet).
//!
//! Written for Minuet. The design (global shortcut, clipboard paste, non-focusable
//! overlay, VAD before transcription) follows Handy by CJ Pais (MIT). No Handy code
//! is copied; see PROVENANCE.md.
//!
//! Interaction:
//! - Hold the shortcut for 400 ms or more: push-to-talk, release to finish.
//! - Tap it: hands-free, tap again to finish.
//! - Any press while recording finishes, so a missed key-up never leaves the mic on.
//! - Paused while a meeting is being recorded.

mod capture;
mod overlay;
mod paste;
pub mod settings;

use capture::Recorder;
use serde::Serialize;
use settings::DictationSettings;
use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const HOLD_THRESHOLD: Duration = Duration::from_millis(400);
const MAX_CLIP: Duration = Duration::from_secs(180);
/// 0.3 s at 16 kHz. Anything shorter is a stray tap.
const MIN_SAMPLES: usize = 4_800;
/// Parakeet handles up to about 25 s per call, so longer speech is split.
const MAX_CHUNK_SAMPLES: usize = 16_000 * 25;
const HISTORY_LEN: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Idle,
    Starting,
    Recording,
    Transcribing,
}

struct Session {
    phase: Phase,
    id: u64,
    pressed_at: Option<Instant>,
    /// true until the key-up of the press that started this session.
    awaiting_release: bool,
    /// A stop arrived while the mic was still opening.
    stop_requested: bool,
    recorder: Option<Recorder>,
}

static SESSION: LazyLock<Mutex<Session>> = LazyLock::new(|| {
    Mutex::new(Session {
        phase: Phase::Idle,
        id: 0,
        pressed_at: None,
        awaiting_release: false,
        stop_requested: false,
        recorder: None,
    })
});

/// Serializes model loading so a warm-up and a real run never load twice.
static ENGINE_LOCK: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

static REGISTERED: Mutex<Option<String>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
static HISTORY: Mutex<VecDeque<DictationEntry>> = Mutex::new(VecDeque::new());

#[derive(Debug, Clone, Serialize)]
pub struct DictationEntry {
    pub text: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DictationStatus {
    pub phase: Phase,
    pub registered_shortcut: Option<String>,
    pub error: Option<String>,
}

fn session() -> std::sync::MutexGuard<'static, Session> {
    SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Used by the overlay to decide whether a delayed hide is still wanted.
pub(crate) fn current_session_idle(id: u64) -> bool {
    let s = session();
    s.id == id && s.phase == Phase::Idle
}

fn set_error(message: Option<String>) {
    if let Ok(mut e) = LAST_ERROR.lock() {
        *e = message;
    }
}

// ---------------------------------------------------------------------------
// Startup and settings
// ---------------------------------------------------------------------------

/// Called once from setup: creates the hidden overlay and registers the shortcut.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    overlay::ensure(app);
    let settings = settings::load(app);
    if let Err(e) = apply_settings(app, &settings) {
        log::warn!("Dictation shortcut not registered: {e}");
    }
}

fn normalize_shortcut(raw: &str) -> String {
    raw.split('+')
        .map(|part| part.trim().to_lowercase())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("+")
}

fn apply_settings<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings) -> Result<(), String> {
    let manager = app.global_shortcut();
    let mut registered = REGISTERED.lock().map_err(|_| "Shortcut state is unavailable".to_string())?;

    if let Some(previous) = registered.take() {
        if let Err(e) = manager.unregister(previous.as_str()) {
            log::warn!("Dictation: could not unregister '{previous}': {e}");
        }
    }

    if !settings.enabled {
        set_error(None);
        return Ok(());
    }

    let shortcut = normalize_shortcut(&settings.shortcut);
    shortcut
        .parse::<Shortcut>()
        .map_err(|e| format!("'{}' is not a valid shortcut: {e}", settings.shortcut))?;

    let result = manager.on_shortcut(shortcut.as_str(), |app, _shortcut, event| match event.state {
        ShortcutState::Pressed => on_press(app),
        ShortcutState::Released => on_release(app),
    });

    match result {
        Ok(()) => {
            log::info!("Dictation shortcut registered: {shortcut}");
            *registered = Some(shortcut);
            set_error(None);
            Ok(())
        }
        Err(e) => {
            let message = format!(
                "Could not use {shortcut}. Another app may already use it, so try a different shortcut. ({e})"
            );
            set_error(Some(message.clone()));
            Err(message)
        }
    }
}

// ---------------------------------------------------------------------------
// Shortcut handling. These run on the event loop, so they only flip state and
// hand real work to background tasks.
// ---------------------------------------------------------------------------

fn on_press<R: Runtime>(app: &AppHandle<R>) {
    let mut s = session();
    match s.phase {
        Phase::Idle => {
            s.id += 1;
            let id = s.id;
            if crate::audio::recording_commands::is_recording_now() {
                drop(s);
                overlay::flash(app, "Paused while a meeting records", id);
                return;
            }
            s.phase = Phase::Starting;
            s.pressed_at = Some(Instant::now());
            s.awaiting_release = true;
            s.stop_requested = false;
            drop(s);

            overlay::set(app, "listening", "");
            let app = app.clone();
            tauri::async_runtime::spawn(async move { start_session(app, id).await });
        }
        Phase::Starting => {
            s.stop_requested = true;
        }
        Phase::Recording => {
            let id = s.id;
            drop(s);
            finish(app, id);
        }
        Phase::Transcribing => {}
    }
}

fn on_release<R: Runtime>(app: &AppHandle<R>) {
    let mut s = session();
    if !s.awaiting_release {
        return;
    }
    s.awaiting_release = false;
    let held = s.pressed_at.map(|t| t.elapsed() >= HOLD_THRESHOLD).unwrap_or(false);
    if !held {
        // A tap: keep listening until the next press.
        return;
    }
    match s.phase {
        Phase::Starting => s.stop_requested = true,
        Phase::Recording => {
            let id = s.id;
            drop(s);
            finish(app, id);
        }
        _ => {}
    }
}

async fn start_session<R: Runtime>(app: AppHandle<R>, id: u64) {
    // Load the model in the background while the user speaks.
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _guard = ENGINE_LOCK.lock().await;
            if crate::audio::transcription::validate_transcription_model_ready(&app).await.is_ok() {
                let _ = crate::audio::transcription::get_or_init_transcription_engine(&app).await;
            }
        });
    }

    let preferred_mic = crate::audio::recording_preferences::load_recording_preferences(&app)
        .await
        .ok()
        .and_then(|p| p.preferred_mic_device);
    let started = tauri::async_runtime::spawn_blocking(move || Recorder::start(preferred_mic))
        .await
        .unwrap_or_else(|e| Err(format!("Microphone task failed: {e}")));

    let mut s = session();
    if s.id != id || s.phase != Phase::Starting {
        return; // A newer session took over; dropping the recorder closes the mic.
    }
    match started {
        Ok(recorder) => {
            s.recorder = Some(recorder);
            s.phase = Phase::Recording;
            let stop_now = s.stop_requested;
            drop(s);
            if stop_now {
                finish(&app, id);
                return;
            }
            // Safety net: end very long clips automatically.
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(MAX_CLIP).await;
                let still_recording = {
                    let s = session();
                    s.id == id && s.phase == Phase::Recording
                };
                if still_recording {
                    finish(&app, id);
                }
            });
        }
        Err(e) => {
            log::error!("Dictation: {e}");
            s.phase = Phase::Idle;
            drop(s);
            overlay::flash(&app, "Microphone unavailable", id);
        }
    }
}

/// Moves a recording session to transcription. Safe to call more than once.
fn finish<R: Runtime>(app: &AppHandle<R>, id: u64) {
    let recorder = {
        let mut s = session();
        if s.id != id || s.phase != Phase::Recording {
            return;
        }
        s.phase = Phase::Transcribing;
        s.awaiting_release = false;
        s.recorder.take()
    };
    let Some(recorder) = recorder else {
        session().phase = Phase::Idle;
        overlay::hide(app);
        return;
    };
    overlay::set(app, "transcribing", "");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = transcribe_and_deliver(&app, recorder).await;
        session().phase = Phase::Idle;
        match outcome {
            Ok(()) => overlay::hide(&app),
            Err(message) => overlay::flash(&app, &message, id),
        }
    });
}

// ---------------------------------------------------------------------------
// Pipeline: audio -> VAD -> model -> clean text -> paste
// ---------------------------------------------------------------------------

async fn transcribe_and_deliver<R: Runtime>(app: &AppHandle<R>, recorder: Recorder) -> Result<(), String> {
    let samples = tauri::async_runtime::spawn_blocking(move || recorder.stop())
        .await
        .map_err(|e| format!("Microphone task failed: {e}"))?
        .map_err(|e| {
            log::error!("Dictation: {e}");
            "Microphone unavailable".to_string()
        })?;

    if samples.len() < MIN_SAMPLES {
        return Err("Didn't catch that".into());
    }

    let chunks = tauri::async_runtime::spawn_blocking(move || speech_chunks(&samples))
        .await
        .map_err(|e| format!("Speech detection failed: {e}"))?;
    if chunks.is_empty() {
        return Err("Didn't catch that".into());
    }

    let engine = {
        let _guard = ENGINE_LOCK.lock().await;
        crate::audio::transcription::validate_transcription_model_ready(app)
            .await
            .map_err(|e| {
                log::warn!("Dictation: model not ready: {e}");
                "Set up a transcription model first".to_string()
            })?;
        crate::audio::transcription::get_or_init_transcription_engine(app)
            .await
            .map_err(|e| {
                log::error!("Dictation: could not load the model: {e}");
                "Could not load the transcription model".to_string()
            })?
    };

    let language = crate::get_language_preference_internal();
    let mut parts: Vec<String> = Vec::new();
    for chunk in chunks {
        let text = match &engine {
            crate::audio::transcription::TranscriptionEngine::Whisper(e) => {
                e.transcribe_audio(chunk, language.clone()).await.map_err(|e| e.to_string())
            }
            crate::audio::transcription::TranscriptionEngine::Parakeet(e) => {
                e.transcribe_audio(chunk).await.map_err(|e| e.to_string())
            }
            crate::audio::transcription::TranscriptionEngine::Provider(p) => p
                .transcribe(chunk, language.clone())
                .await
                .map(|r| r.text)
                .map_err(|e| e.to_string()),
        };
        match text {
            Ok(t) => {
                let cleaned = clean_text(&t);
                if !cleaned.is_empty() {
                    parts.push(cleaned);
                }
            }
            Err(e) => {
                log::error!("Dictation: transcription failed: {e}");
                return Err("Transcription failed".into());
            }
        }
    }

    let text = parts.join(" ");
    if text.is_empty() {
        return Err("Didn't catch that".into());
    }

    let auto_paste = settings::load(app).auto_paste;
    let to_paste = text.clone();
    tauri::async_runtime::spawn_blocking(move || paste::deliver(&to_paste, auto_paste))
        .await
        .map_err(|e| format!("Paste task failed: {e}"))?
        .map_err(|e| {
            log::error!("Dictation: {e}");
            "Copied, but could not paste".to_string()
        })?;

    let entry = DictationEntry {
        text,
        at: chrono::Local::now().to_rfc3339(),
    };
    if let Ok(mut history) = HISTORY.lock() {
        history.push_front(entry.clone());
        history.truncate(HISTORY_LEN);
    }
    let _ = app.emit("dictation-completed", &entry);
    Ok(())
}

/// Keeps only speech and groups it into pieces of at most 25 s.
fn speech_chunks(samples: &[f32]) -> Vec<Vec<f32>> {
    let segments = match crate::audio::vad::get_speech_chunks(samples, 400) {
        Ok(segments) => segments,
        Err(e) => {
            // If VAD fails, send the raw clip rather than lose the dictation.
            log::warn!("Dictation: VAD failed ({e}); using the full clip");
            return samples.chunks(MAX_CHUNK_SAMPLES).map(|c| c.to_vec()).collect();
        }
    };

    let mut chunks: Vec<Vec<f32>> = Vec::new();
    let mut current: Vec<f32> = Vec::new();
    for segment in segments {
        for piece in segment.samples.chunks(MAX_CHUNK_SAMPLES) {
            if !current.is_empty() && current.len() + piece.len() > MAX_CHUNK_SAMPLES {
                chunks.push(std::mem::take(&mut current));
            }
            current.extend_from_slice(piece);
        }
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks.retain(|c| c.len() >= 1_600);
    chunks
}

/// Trims whitespace and drops non-speech tags such as [BLANK_AUDIO] or (music).
fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth_square = 0u32;
    let mut depth_round = 0u32;
    let mut buffer = String::new();
    for ch in raw.chars() {
        match ch {
            '[' => depth_square += 1,
            ']' if depth_square > 0 => depth_square -= 1,
            '(' if depth_square == 0 => {
                depth_round += 1;
                buffer.push(ch);
            }
            ')' if depth_round > 0 => {
                depth_round -= 1;
                buffer.push(ch);
                if depth_round == 0 {
                    // Keep real parentheticals, drop all-caps or sound tags like (music).
                    let inner = buffer.trim_matches(|c| c == '(' || c == ')').trim().to_lowercase();
                    let is_tag = matches!(
                        inner.as_str(),
                        "music" | "silence" | "applause" | "laughter" | "laughs" | "inaudible" | "blank_audio" | "noise"
                    );
                    if !is_tag {
                        out.push_str(&buffer);
                    }
                    buffer.clear();
                }
            }
            _ if depth_square > 0 => {}
            _ if depth_round > 0 => buffer.push(ch),
            _ => out.push(ch),
        }
    }
    out.push_str(&buffer);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------------------
// Commands for the Settings > Dictation tab
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn dictation_get_settings<R: Runtime>(app: AppHandle<R>) -> Result<DictationSettings, String> {
    Ok(settings::load(&app))
}

#[tauri::command]
pub async fn dictation_set_settings<R: Runtime>(
    app: AppHandle<R>,
    settings: DictationSettings,
) -> Result<DictationStatus, String> {
    let mut settings = settings;
    settings.shortcut = normalize_shortcut(&settings.shortcut);
    if settings.shortcut.is_empty() {
        settings.shortcut = settings::DEFAULT_SHORTCUT.to_string();
    }
    let applied = apply_settings(&app, &settings);
    // Save even when registration fails, so the user's choice is kept; the status
    // carries the error for the UI.
    settings::save(&app, &settings)?;
    overlay::ensure(&app);
    if let Err(e) = applied {
        set_error(Some(e));
    }
    Ok(status())
}

#[tauri::command]
pub async fn dictation_get_status() -> Result<DictationStatus, String> {
    Ok(status())
}

#[tauri::command]
pub async fn dictation_get_history() -> Result<Vec<DictationEntry>, String> {
    Ok(HISTORY.lock().map(|h| h.iter().cloned().collect()).unwrap_or_default())
}

fn status() -> DictationStatus {
    DictationStatus {
        phase: session().phase,
        registered_shortcut: REGISTERED.lock().ok().and_then(|r| r.clone()),
        error: LAST_ERROR.lock().ok().and_then(|e| e.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_tags_and_spaces() {
        assert_eq!(clean_text("  [BLANK_AUDIO] hello   world (music) "), "hello world");
        assert_eq!(clean_text("send it (by Friday) please"), "send it (by Friday) please");
    }

    #[test]
    fn normalizes_shortcuts() {
        assert_eq!(normalize_shortcut(" Ctrl + Space "), "ctrl+space");
        assert_eq!(normalize_shortcut("CTRL+SHIFT+D"), "ctrl+shift+d");
    }
}
