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
//! - A second shortcut is edit by voice: select text, hold it, say what to change.
//!
//! After transcription: snippets, filler and spoken-punctuation cleanup, dictionary spellings,
//! then an optional polish with the summary model (corrections, lists, the focused app's tone).
//! Polish and edit by voice use a cloud model only when the user allows it.

mod capture;
pub mod corrections;
mod focus;
pub mod format_guard;
pub mod format_model;
mod pieces;
pub mod history;
pub mod meeting_context;
mod overlay;
mod paste;
pub mod settings;
pub mod text;

use capture::Recorder;
use history::DictationEntry;
use serde::Serialize;
use settings::DictationSettings;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const HOLD_THRESHOLD: Duration = Duration::from_millis(400);
const MAX_CLIP: Duration = Duration::from_secs(180);
/// 0.3 s at 16 kHz. Anything shorter is a stray tap.
const MIN_SAMPLES: usize = 4_800;
/// Parakeet handles up to about 25 s per call, so longer speech is split.
const MAX_CHUNK_SAMPLES: usize = 16_000 * 25;
const POLISH_TIMEOUT: Duration = Duration::from_secs(12);
/// The fast formatting model answers in well under a second on most PCs once loaded; the first use after a
/// while also loads it (about 400 MB), so it gets a little longer before the cleaned text is pasted instead.
const FORMAT_TIMEOUT: Duration = Duration::from_secs(6);
const EDIT_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Dictate,
    Edit,
}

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
    mode: Mode,
    /// Program that had focus when the shortcut was pressed, for the per-app tone.
    app_name: Option<String>,
    recording_since: Option<Instant>,
}

static SESSION: LazyLock<Mutex<Session>> = LazyLock::new(|| {
    Mutex::new(Session {
        phase: Phase::Idle,
        id: 0,
        pressed_at: None,
        awaiting_release: false,
        stop_requested: false,
        recorder: None,
        mode: Mode::Dictate,
        app_name: None,
        recording_since: None,
    })
});

/// Pieces of the current dictation already transcribed while the user talks (see pieces.rs).
struct PieceState {
    id: u64,
    rate: u32,
    /// How far the transcribed pieces reach, in microphone samples.
    committed_native: usize,
    texts: Vec<String>,
}

static PIECES: LazyLock<tokio::sync::Mutex<PieceState>> =
    LazyLock::new(|| tokio::sync::Mutex::new(PieceState { id: 0, rate: 16_000, committed_native: 0, texts: Vec::new() }));

/// Serializes model loading so a warm-up and a real run never load twice.
static ENGINE_LOCK: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

static REGISTERED: Mutex<Vec<(String, Mode)>> = Mutex::new(Vec::new());
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
pub struct DictationStatus {
    pub phase: Phase,
    pub registered_shortcut: Option<String>,
    pub registered_edit_shortcut: Option<String>,
    pub error: Option<String>,
}

fn session() -> std::sync::MutexGuard<'static, Session> {
    SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// No dictation is being recorded or transcribed (the speech model may be released).
pub(crate) fn is_idle() -> bool {
    session().phase == Phase::Idle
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

    for (previous, _) in registered.drain(..) {
        if let Err(e) = manager.unregister(previous.as_str()) {
            log::warn!("Dictation: could not unregister '{previous}': {e}");
        }
    }

    if !settings.enabled {
        set_error(None);
        return Ok(());
    }

    let mut wanted = vec![(normalize_shortcut(&settings.shortcut), Mode::Dictate, settings.shortcut.clone())];
    if settings.edit_enabled {
        let edit = normalize_shortcut(&settings.edit_shortcut);
        if !edit.is_empty() && edit != wanted[0].0 {
            wanted.push((edit, Mode::Edit, settings.edit_shortcut.clone()));
        }
    }

    let mut errors: Vec<String> = Vec::new();
    for (shortcut, mode, original) in wanted {
        if let Err(e) = shortcut.parse::<Shortcut>() {
            errors.push(format!("'{original}' is not a valid shortcut: {e}"));
            continue;
        }
        let result = manager.on_shortcut(shortcut.as_str(), move |app, _shortcut, event| match event.state {
            ShortcutState::Pressed => on_press(app, mode),
            ShortcutState::Released => on_release(app),
        });
        match result {
            Ok(()) => {
                log::info!("Dictation shortcut registered: {shortcut}");
                registered.push((shortcut, mode));
            }
            Err(e) => errors.push(format!(
                "Could not use {shortcut}. Another app may already use it, so try a different shortcut. ({e})"
            )),
        }
    }

    if errors.is_empty() {
        set_error(None);
        Ok(())
    } else {
        let message = errors.join(" ");
        set_error(Some(message.clone()));
        Err(message)
    }
}

// ---------------------------------------------------------------------------
// Shortcut handling. These run on the event loop, so they only flip state and
// hand real work to background tasks.
// ---------------------------------------------------------------------------

fn on_press<R: Runtime>(app: &AppHandle<R>, mode: Mode) {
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
            s.mode = mode;
            s.app_name = focus::focused_app_name();
            s.recording_since = None;
            drop(s);

            let label = if mode == Mode::Edit { "Say the change" } else { "" };
            overlay::set(app, "listening", label);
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
    // Load the formatting model too, so it answers right away at release.
    if session().mode == Mode::Dictate {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { warm_format_model(&app).await });
    }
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
            if s.mode == Mode::Dictate {
                let live = recorder.live();
                let app = app.clone();
                tauri::async_runtime::spawn(async move { transcribe_pieces_while_recording(app, id, live).await });
            }
            s.recorder = Some(recorder);
            s.phase = Phase::Recording;
            s.recording_since = Some(Instant::now());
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
    let (recorder, context) = {
        let mut s = session();
        if s.id != id || s.phase != Phase::Recording {
            return;
        }
        s.phase = Phase::Transcribing;
        s.awaiting_release = false;
        let context = SessionContext {
            id,
            mode: s.mode,
            app_name: s.app_name.clone(),
            seconds: s.recording_since.map(|t| t.elapsed().as_secs_f32()).unwrap_or(0.0),
        };
        (s.recorder.take(), context)
    };
    let Some(recorder) = recorder else {
        session().phase = Phase::Idle;
        overlay::hide(app);
        return;
    };
    overlay::set(app, "transcribing", "");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = transcribe_and_deliver(&app, recorder, context).await;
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

struct SessionContext {
    id: u64,
    mode: Mode,
    app_name: Option<String>,
    seconds: f32,
}

async fn transcribe_and_deliver<R: Runtime>(app: &AppHandle<R>, recorder: Recorder, context: SessionContext) -> Result<(), String> {
    let mut samples = tauri::async_runtime::spawn_blocking(move || recorder.stop())
        .await
        .map_err(|e| format!("Microphone task failed: {e}"))?
        .map_err(|e| {
            log::error!("Dictation: {e}");
            "Microphone unavailable".to_string()
        })?;

    if samples.len() < MIN_SAMPLES {
        return Err("Didn't catch that".into());
    }

    // The whole dictation's audio, kept in memory for the correction watch (to hear a fix again), then dropped.
    let full_audio = std::sync::Arc::new(samples.clone());
    // Pieces already transcribed while recording (waits for one still in progress); only the rest is left.
    let (mut parts, done_16k) = {
        let mut p = PIECES.lock().await;
        if p.id == context.id {
            p.id = 0;
            (std::mem::take(&mut p.texts), pieces::to_16k(p.committed_native, p.rate))
        } else {
            (Vec::new(), 0)
        }
    };
    if done_16k > 0 {
        samples.drain(..done_16k.min(samples.len()));
        log::info!("Dictation: {} piece(s) were transcribed while recording", parts.len());
    }

    let settings = settings::load(app);
    if settings.whisper_mode {
        text::boost_quiet_audio(&mut samples);
    }

    let chunks = tauri::async_runtime::spawn_blocking(move || speech_chunks(&samples))
        .await
        .map_err(|e| format!("Speech detection failed: {e}"))?;
    if chunks.is_empty() && parts.is_empty() {
        return Err("Didn't catch that".into());
    }
    if !chunks.is_empty() {
        let rest = transcribe_chunks(app, chunks).await?;
        if !rest.is_empty() {
            parts.push(rest);
        }
    }

    let raw = parts.join(" ");
    if raw.is_empty() {
        return Err("Didn't catch that".into());
    }

    let (text, kind, polished) = match context.mode {
        Mode::Edit => (edit_by_voice(app, &settings, &raw).await?, "edit", true),
        Mode::Dictate => {
            if let Some(snippet) = text::match_snippet(&raw, &settings.snippets) {
                (snippet.text.clone(), "snippet", false)
            } else {
                let (text, polished) = finish_dictation(app, &settings, &raw, context.app_name.as_deref()).await;
                (text, "dictation", polished)
            }
        }
    };
    if text.trim().is_empty() {
        return Err("Didn't catch that".into());
    }

    let auto_paste = settings.auto_paste || context.mode == Mode::Edit;
    let to_paste = text.clone();
    let target_pid = focus::focused_pid();
    tauri::async_runtime::spawn_blocking(move || paste::deliver(&to_paste, auto_paste))
        .await
        .map_err(|e| format!("Paste task failed: {e}"))?
        .map_err(|e| {
            log::error!("Dictation: {e}");
            "Copied, but could not paste".to_string()
        })?;

    let entry = DictationEntry {
        id: uuid::Uuid::new_v4().to_string(),
        words: text.split_whitespace().count(),
        text,
        raw,
        at: chrono::Local::now().to_rfc3339(),
        app: context.app_name,
        kind: kind.to_string(),
        seconds: context.seconds,
        polished,
    };
    // Watch the field for a word the user fixes (Windows; not for snippets or edits, which aren't heard text).
    corrections::watch::cancel();
    if settings.auto_learn && auto_paste && kind == "dictation" {
        if let Some(target_pid) = target_pid {
            corrections::watch::start(app, corrections::watch::WatchRequest { pasted: entry.text.clone(), samples: full_audio, target_pid });
        }
    }
    history::add(app, entry.clone());
    let _ = app.emit("dictation-completed", &entry);
    Ok(())
}

/// While a dictation records, transcribes the parts that have ended in a pause (see pieces.rs).
async fn transcribe_pieces_while_recording<R: Runtime>(app: AppHandle<R>, id: u64, live: capture::LiveAudio) {
    let rate = live.rate;
    {
        let mut p = PIECES.lock().await;
        *p = PieceState { id, rate, committed_native: 0, texts: Vec::new() };
    }
    let whisper_mode = settings::load(&app).whisper_mode;
    loop {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        {
            let s = session();
            if s.id != id || s.phase != Phase::Recording {
                return;
            }
        }
        let mut p = PIECES.lock().await;
        if p.id != id {
            return;
        }
        let native = live.since(p.committed_native);
        if (native.len() as f32) < rate as f32 * pieces::MIN_NEW_SECONDS {
            continue;
        }
        let prepared = tauri::async_runtime::spawn_blocking(move || -> Option<(usize, Vec<Vec<f32>>)> {
            let mut audio = crate::audio::audio_processing::resample(&native, rate, 16_000).ok()?;
            if whisper_mode {
                text::boost_quiet_audio(&mut audio);
            }
            let segments = crate::audio::vad::get_speech_chunks(&audio, 400).ok()?;
            let ranges: Vec<(f64, f64)> = segments.iter().map(|s| (s.start_timestamp_ms, s.end_timestamp_ms)).collect();
            let cut_ms = pieces::pick_cut(&ranges, audio.len() as f64 / 16.0)?;
            let cut = ((cut_ms * 16.0) as usize).min(audio.len());
            Some((cut, speech_chunks(&audio[..cut])))
        })
        .await
        .ok()
        .flatten();
        let Some((cut, chunks)) = prepared else { continue };
        if !chunks.is_empty() {
            match transcribe_chunks(&app, chunks).await {
                Ok(text) if !text.is_empty() => p.texts.push(text),
                Ok(_) => {}
                Err(e) => {
                    // Release transcribes this audio instead.
                    log::warn!("Dictation: a piece couldn't be transcribed while recording ({e})");
                    return;
                }
            }
        }
        p.committed_native += pieces::to_native(cut, rate);
    }
}

async fn transcribe_chunks<R: Runtime>(app: &AppHandle<R>, chunks: Vec<Vec<f32>>) -> Result<String, String> {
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

    crate::audio::common::touch_engine_use();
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
    Ok(parts.join(" "))
}

/// The summary model's database pool and whether it may be used for this dictation.
async fn polish_model<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings) -> Result<sqlx::SqlitePool, String> {
    let state = app
        .try_state::<crate::state::AppState>()
        .ok_or_else(|| "Minuet is still starting".to_string())?;
    let pool = state.db_manager.pool().clone();
    let location = crate::assistant::summary_model_location(&pool).await?;
    // Minuet Cloud is swapped for the built-in model when cloud AI isn't allowed for dictation.
    let on_cloud = !location.local && !(location.provider == crate::summary::minuet_cloud::PROVIDER && !settings.allow_cloud_ai);
    if !location.local && !settings.allow_cloud_ai && location.provider != crate::summary::minuet_cloud::PROVIDER {
        return Err("Your summary model is a cloud service. Pick a local model, or allow cloud AI in Settings > Dictation.".into());
    }
    if on_cloud {
        crate::assistant::audit::record(app, "dictation_sent_to_cloud", &format!("provider {}", location.provider));
    }
    Ok(pool)
}

/// Cleanup rules, dictionary, then the AI polish when allowed. Falls back to the rule result on any problem.
async fn finish_dictation<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings, raw: &str, app_name: Option<&str>) -> (String, bool) {
    let mut text = if settings.cleanup { text::rule_cleanup(raw) } else { raw.to_string() };
    text = text::apply_dictionary(&text, &settings.dictionary);

    let style = text::style_for_app(settings, app_name);
    let worth_polishing = text.split_whitespace().count() >= 4 || style != "as_spoken";
    if !settings.ai_polish || !worth_polishing {
        return (text, false);
    }
    // No tone to apply: the fast formatting model lays the text out (punctuation, quotes, lists, "no wait"
    // corrections) in a fraction of the notes model's time, and its guard refuses any rewording.
    if style == "as_spoken" && uses_format_model(app, settings, &text).await {
        overlay::set(app, "transcribing", "Formatting");
        return match format_with_small_model(app, &text).await {
            Some(formatted) => (text::apply_dictionary(&formatted, &settings.dictionary), true),
            None => (text, false),
        };
    }
    let pool = match polish_model(app, settings).await {
        Ok(pool) => pool,
        Err(e) => {
            log::info!("Dictation polish skipped: {e}");
            return (text, false);
        }
    };
    overlay::set(app, "transcribing", "Polishing");
    let system = text::polish_system_prompt(&style, &settings.dictionary, app_name);
    match crate::assistant::complete_with_summary_model_where(app, &pool, &system, &text, Some(POLISH_TIMEOUT), settings.allow_cloud_ai).await {
        Ok(reply) => {
            let polished = text::sanitize_model_output(&reply.text);
            if text::polish_is_plausible(&text, &polished) {
                (text::apply_dictionary(&polished, &settings.dictionary), true)
            } else {
                log::warn!("Dictation polish result looked wrong; using the cleaned text");
                (text, false)
            }
        }
        Err(e) => {
            log::warn!("Dictation polish failed: {e}");
            (text, false)
        }
    }
}

/// The fast formatting model applies: it's downloaded, the dictation is short enough, and the local engine isn't
/// writing meeting notes (switching models then would hold the notes up).
async fn uses_format_model<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings, text: &str) -> bool {
    settings.fast_formatting
        && text.chars().count() <= format_model::MAX_CHARS
        && format_model::is_ready(app)
        && !crate::summary::service::SummaryService::any_running()
}

/// The formatted dictation, or None when the model didn't answer in time or its answer changed the words.
async fn format_with_small_model<R: Runtime>(app: &AppHandle<R>, text: &str) -> Option<String> {
    let dir = app.path().app_data_dir().ok()?;
    let started = Instant::now();
    let run = crate::summary::summary_engine::generate_with_builtin(
        &dir,
        format_model::MODEL_NAME,
        format_model::SYSTEM_PROMPT,
        text,
        Some(format_model::max_tokens_for(text)),
        None,
    );
    let reply = match tokio::time::timeout(FORMAT_TIMEOUT, run).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(e)) => {
            log::warn!("Dictation formatting failed: {e}");
            return None;
        }
        Err(_) => {
            log::warn!("Dictation formatting took longer than {} s; pasting the cleaned text", FORMAT_TIMEOUT.as_secs());
            return None;
        }
    };
    let out = text::sanitize_model_output(&reply);
    let out = out.trim();
    log::info!("Dictation formatting answered in {} ms", started.elapsed().as_millis());
    if out.is_empty() || out == text {
        return None;
    }
    if !format_guard::check(text, out) {
        log::info!("Dictation formatting changed the words; pasting the cleaned text");
        return None;
    }
    Some(out.to_string())
}

/// A tiny request so the formatting model is loaded by the time the user lets go.
async fn warm_format_model<R: Runtime>(app: &AppHandle<R>) {
    let settings = settings::load(app);
    if !settings.ai_polish || !uses_format_model(app, &settings, "").await {
        return;
    }
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = crate::summary::summary_engine::generate_with_builtin(&dir, format_model::MODEL_NAME, format_model::SYSTEM_PROMPT, "ok", Some(8), None).await;
    }
}

/// Edit by voice: rewrite the selected text (or write new text) from a spoken instruction.
async fn edit_by_voice<R: Runtime>(app: &AppHandle<R>, settings: &DictationSettings, raw: &str) -> Result<String, String> {
    let instruction = text::apply_dictionary(&text::rule_cleanup(raw), &settings.dictionary);
    let pool = polish_model(app, settings).await?;
    // Wait for the user's fingers to leave the shortcut keys, or the copy would include Shift.
    tokio::time::sleep(Duration::from_millis(250)).await;
    let selection = tauri::async_runtime::spawn_blocking(paste::copy_selection)
        .await
        .map_err(|e| format!("Copy task failed: {e}"))??;
    let meetings = if settings.use_meeting_notes {
        let candidates = meeting_context::load_candidates(&pool).await;
        let query = format!("{instruction}\n{}", selection.as_deref().unwrap_or(""));
        meeting_context::pick(&query, &candidates)
    } else {
        None
    };
    let label = match (meetings.is_some(), selection.is_some()) {
        (true, _) => "Writing from your notes",
        (false, true) => "Editing",
        (false, false) => "Writing",
    };
    overlay::set(app, "transcribing", label);
    let system = text::edit_system_prompt(&settings.dictionary, selection.is_some(), meetings.is_some());
    let prompt = text::edit_user_prompt(&instruction, selection.as_deref(), meetings.as_deref());
    let reply = crate::assistant::complete_with_summary_model_where(app, &pool, &system, &prompt, Some(EDIT_TIMEOUT), settings.allow_cloud_ai)
        .await
        .map_err(|e| {
            log::warn!("Edit by voice failed: {e}");
            "Couldn't make that edit".to_string()
        })?;
    let out = text::sanitize_model_output(&reply.text);
    if out.is_empty() {
        return Err("Couldn't make that edit".into());
    }
    Ok(text::apply_dictionary(&out, &settings.dictionary))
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
    settings.edit_shortcut = normalize_shortcut(&settings.edit_shortcut);
    if settings.edit_shortcut.is_empty() {
        settings.edit_shortcut = settings::DEFAULT_EDIT_SHORTCUT.to_string();
    }
    if !settings::STYLES.contains(&settings.default_style.as_str()) {
        settings.default_style = "as_spoken".to_string();
    }
    settings.app_styles.retain(|rule| !rule.app.trim().is_empty() && settings::STYLES.contains(&rule.style.as_str()));
    settings.dictionary.retain(|entry| !entry.term.trim().is_empty());
    settings.snippets.retain(|snippet| !snippet.trigger.trim().is_empty() && !snippet.text.trim().is_empty());

    let previous = settings::load(&app);
    if previous.allow_cloud_ai != settings.allow_cloud_ai {
        crate::assistant::audit::record(
            &app,
            "setting_changed",
            &format!("dictation cloud AI {}", if settings.allow_cloud_ai { "allowed" } else { "turned off" }),
        );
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
pub async fn dictation_get_history<R: Runtime>(app: AppHandle<R>, limit: Option<usize>) -> Result<Vec<DictationEntry>, String> {
    Ok(history::list(&app, limit.unwrap_or(50)))
}

#[tauri::command]
pub async fn dictation_get_stats<R: Runtime>(app: AppHandle<R>) -> Result<history::DictationStats, String> {
    Ok(history::stats(&app))
}

#[derive(Debug, Clone, Serialize)]
pub struct CorrectionResult {
    pub entry_id: String,
    pub learned: Vec<String>,
}

/// Adds spellings Minuet learned outside dictation (names from calendar invites, fixes made in notes) to the
/// dictionary, when auto-learn is on. Returns the terms that were new.
#[tauri::command]
pub async fn dictionary_learn<R: Runtime>(app: AppHandle<R>, entries: Vec<settings::DictionaryEntry>, source: String) -> Result<Vec<String>, String> {
    let mut settings = settings::load(&app);
    if !settings.auto_learn {
        return Ok(Vec::new());
    }
    let entries: Vec<settings::DictionaryEntry> = entries
        .into_iter()
        .filter_map(|mut e| {
            e.term = e.term.trim().chars().take(60).collect();
            e.sounds_like = e
                .sounds_like
                .into_iter()
                .map(|h| h.trim().chars().take(60).collect::<String>())
                .filter(|h| !h.is_empty() && !h.eq_ignore_ascii_case(&e.term))
                .take(8)
                .collect();
            (e.term.chars().count() >= 2).then_some(e)
        })
        .take(40)
        .collect();
    let before: Vec<(String, usize)> = settings.dictionary.iter().map(|d| (d.term.to_lowercase(), d.sounds_like.len())).collect();
    let added = text::merge_dictionary(&mut settings.dictionary, entries);
    let after: Vec<(String, usize)> = settings.dictionary.iter().map(|d| (d.term.to_lowercase(), d.sounds_like.len())).collect();
    if before != after {
        settings::save(&app, &settings)?;
        let source: String = source.chars().take(40).collect();
        crate::assistant::audit::record(&app, "dictionary_learned", &format!("{source}: {}", if added.is_empty() { "spellings updated".to_string() } else { added.join(", ") }));
    }
    Ok(added)
}

/// Saves a corrected dictation and, when auto-learn is on, adds the fixed spellings to the dictionary.
#[tauri::command]
pub async fn dictation_correct<R: Runtime>(app: AppHandle<R>, id: String, text: String) -> Result<CorrectionResult, String> {
    let previous = history::update_text(&app, &id, &text).ok_or_else(|| "That dictation is no longer in your history.".to_string())?;
    let mut settings = settings::load(&app);
    let mut learned = Vec::new();
    if settings.auto_learn {
        let found = text::learn_from_correction(&previous.text, &text);
        learned = text::merge_dictionary(&mut settings.dictionary, found);
        if !learned.is_empty() {
            settings::save(&app, &settings)?;
        }
    }
    Ok(CorrectionResult { entry_id: id, learned })
}

#[tauri::command]
pub async fn dictation_clear_history<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    history::clear(&app);
    crate::assistant::audit::record(&app, "dictation_history_cleared", "");
    Ok(())
}

#[tauri::command]
pub async fn dictation_set_privacy<R: Runtime>(app: AppHandle<R>, keep_history: bool, retention_days: u32) -> Result<(), String> {
    history::set_privacy(&app, keep_history, retention_days);
    crate::assistant::audit::record(
        &app,
        "setting_changed",
        &format!("dictation history {}, kept {} days", if keep_history { "on" } else { "off" }, retention_days),
    );
    Ok(())
}

fn status() -> DictationStatus {
    let registered = REGISTERED.lock().ok().map(|r| r.clone()).unwrap_or_default();
    DictationStatus {
        phase: session().phase,
        registered_shortcut: registered.iter().find(|(_, m)| *m == Mode::Dictate).map(|(s, _)| s.clone()),
        registered_edit_shortcut: registered.iter().find(|(_, m)| *m == Mode::Edit).map(|(s, _)| s.clone()),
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

#[cfg(test)]
mod pieces_eval {
    //! Simulates a long dictation with the real speech model: pieces cut while "recording" vs the whole clip at
    //! release. MINUET_PARAKEET_DIR and MINUET_EVAL_DIR as in parakeet_engine's boost_eval;
    //! cargo test --lib pieces_eval -- --ignored --nocapture
    use super::*;

    #[test]
    #[ignore]
    fn pieces_match_the_whole_clip() {
        let (Ok(model_dir), Ok(eval_dir)) = (std::env::var("MINUET_PARAKEET_DIR"), std::env::var("MINUET_EVAL_DIR")) else { return };
        let mut model = crate::parakeet_engine::model::ParakeetModel::new(&model_dir, true).expect("model");
        let mut clip: Vec<f32> = Vec::new();
        let mut names: Vec<_> = std::fs::read_dir(&eval_dir).unwrap().filter_map(|e| e.ok()).map(|e| e.path())
            .filter(|p| p.to_string_lossy().ends_with("_en-us.f32")).collect();
        names.sort();
        for (i, p) in names.iter().enumerate() {
            let b = std::fs::read(p).unwrap();
            clip.extend(b.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
            // Short and long pauses, like real speech.
            clip.extend(std::iter::repeat(0.0f32).take(if i % 3 == 2 { 14_000 } else { 5_000 }));
        }
        let total_s = clip.len() as f32 / 16_000.0;
        let mut transcribe = |chunks: Vec<Vec<f32>>, model: &mut crate::parakeet_engine::model::ParakeetModel| -> String {
            chunks.into_iter().map(|c| model.transcribe_samples(c).unwrap().text.trim().to_string()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ")
        };

        // Whole clip at release (today's behaviour).
        let whole = transcribe(speech_chunks(&clip), &mut model);

        // Pieces: the buffer grows 1.5 s at a time; same steps as transcribe_pieces_while_recording.
        let rate = 16_000u32;
        let mut committed = 0usize;
        let mut parts: Vec<String> = Vec::new();
        let step = (rate as f32 * 1.5) as usize;
        let mut recorded = 0usize;
        while recorded < clip.len() {
            recorded = (recorded + step).min(clip.len());
            let native = &clip[committed..recorded];
            if (native.len() as f32) < rate as f32 * pieces::MIN_NEW_SECONDS { continue; }
            let segs = crate::audio::vad::get_speech_chunks(native, 400).unwrap();
            let ranges: Vec<(f64, f64)> = segs.iter().map(|s| (s.start_timestamp_ms, s.end_timestamp_ms)).collect();
            let Some(cut_ms) = pieces::pick_cut(&ranges, native.len() as f64 / 16.0) else { continue };
            let cut = ((cut_ms * 16.0) as usize).min(native.len());
            let t = transcribe(speech_chunks(&native[..cut]), &mut model);
            if !t.is_empty() { parts.push(t); }
            committed += pieces::to_native(cut, rate);
        }
        let left_s = (clip.len() - committed) as f32 / 16_000.0;
        let started = std::time::Instant::now();
        let rest = transcribe(speech_chunks(&clip[committed..]), &mut model);
        let rest_ms = started.elapsed().as_millis();
        if !rest.is_empty() { parts.push(rest); }
        let started = std::time::Instant::now();
        let _ = transcribe(speech_chunks(&clip), &mut model);
        let whole_ms = started.elapsed().as_millis();
        let pieced = parts.join(" ");
        println!("clip {total_s:.1} s, {} pieces while recording, {left_s:.1} s left at release", parts.len() - 1);
        println!("wait at release: {rest_ms} ms with pieces vs {whole_ms} ms whole");
        println!("whole:  {whole}\npieces: {pieced}");
        let words = |s: &str| s.split_whitespace().count();
        println!("words: whole {} pieces {}", words(&whole), words(&pieced));
    }
}

#[cfg(test)]
mod format_eval {
    //! Runs the fast formatting model on sample dictations through the real local engine.
    //! MINUET_LLAMA_HELPER=<llama-helper binary> MINUET_FORMAT_MODEL=<utter-cleanup-v2-q4_k_m.gguf>
    //! cargo test --lib format_eval -- --ignored --nocapture
    use super::*;

    // Written the way Parakeet writes them (it adds its own capitals and punctuation).
    const SAMPLES: &[&str] = &[
        "Send the report to Maria on Tuesday. No wait, Wednesday.",
        "Things I need from the store, milk, eggs, bread and coffee.",
        "She told me I will be there at five, and then she hung up.",
        "First, update the docs. Second, fix the login bug. Third, ship the release.",
        "Let's meet at 3 PM tomorrow to go over the Q4 numbers.",
        "Can you ask Gokul if the Ventrium deck is ready? Actually, ask Shoale instead.",
        "Hey team, quick update on the pilot. We finished the site visits on Monday. The data export from Medidata is about 80% done, and we should have the first report to the sponsor by the end of next week. Let me know if anything is blocking you.",
        "The meeting is at 10. Actually, make that 11 in the big conference room.",
        "My to-do list for today is call the bank, email Yulia about the contract, and book the flight to Boston.",
        "He said, the demo went great, and they want a proposal by Friday.",
    ];

    #[tokio::test]
    #[ignore]
    async fn format_samples() {
        let (Ok(_), Ok(model)) = (std::env::var("MINUET_LLAMA_HELPER"), std::env::var("MINUET_FORMAT_MODEL")) else { return };
        let dir = std::env::temp_dir().join(format!("minuet-format-eval-{}", std::process::id()));
        let target = format_model::path_in(&dir);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        let _ = std::fs::remove_file(&target);
        std::os::unix::fs::symlink(&model, &target).unwrap();
        // MINUET_FORMAT_CASES: a JSON-lines file of {"cat","in","exp"} (exp null = unchanged) to score.
        if let Ok(path) = std::env::var("MINUET_FORMAT_CASES") {
            let (mut right, mut total, mut harmful) = (0, 0, 0);
            for line in std::fs::read_to_string(path).unwrap().lines() {
                let v: serde_json::Value = serde_json::from_str(line).unwrap();
                let input = v["in"].as_str().unwrap();
                let expected = v["exp"].as_str().unwrap_or(input);
                let reply = crate::summary::summary_engine::generate_with_builtin(&dir, format_model::MODEL_NAME, format_model::SYSTEM_PROMPT, input, Some(format_model::max_tokens_for(input)), None).await.unwrap_or_default();
                let out = text::sanitize_model_output(&reply).trim().to_string();
                // What would be pasted: the model's answer if the guard lets it through, else the input.
                let pasted = if !out.is_empty() && format_guard::check(input, &out) { out.clone() } else { input.to_string() };
                total += 1;
                if pasted == expected { right += 1 } else if pasted != input { harmful += 1; println!("WRONG [{}] {input}\n   got: {pasted}", v["cat"]) } else { println!("miss  [{}] {input}", v["cat"]) }
            }
            println!("pasted text right {right}/{total}, changed wrongly {harmful}");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        for text in SAMPLES {
            let started = Instant::now();
            let reply = crate::summary::summary_engine::generate_with_builtin(&dir, format_model::MODEL_NAME, format_model::SYSTEM_PROMPT, text, Some(format_model::max_tokens_for(text)), None).await;
            let ms = started.elapsed().as_millis();
            match reply {
                Ok(r) => {
                    let out = text::sanitize_model_output(&r);
                    let out = out.trim();
                    let ok = format_guard::check(text, out);
                    println!("[{ms} ms] guard {}\n  in:  {text}\n  out: {}", if ok { "ok" } else { "REJECTED" }, out.replace('\n', "\n       "));
                }
                Err(e) => println!("[{ms} ms] error {e}\n  in: {text}"),
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
