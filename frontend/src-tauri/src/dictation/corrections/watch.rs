//! Minuet's watch loop around Utter's correction logic: one watch at a time (a new dictation ends the last
//! one), on its own thread, and the "Add to dictionary" card on the meeting card window.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Runtime};

use super::diff::Correction;
use super::judge::{judge, should_verify};

pub struct WatchRequest {
    /// The text Minuet pasted.
    pub pasted: String,
    /// The dictation's audio (16 kHz), kept in memory only for this watch, to hear the fix again.
    pub samples: Arc<Vec<f32>>,
    /// The app the text was pasted into.
    pub target_pid: u32,
}

static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Words the user said "Not now" to since Minuet started (lowercase).
static DECLINED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

pub fn decline(word: &str) {
    DECLINED.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashSet::new).insert(word.to_lowercase());
}

fn declined() -> HashSet<String> {
    DECLINED.lock().unwrap_or_else(|p| p.into_inner()).clone().unwrap_or_default()
}

/// Ends any watch in progress (a new dictation, or learning turned off).
pub fn cancel() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// Starts watching the field the text was pasted into. Windows only; elsewhere this does nothing.
pub fn start<R: Runtime>(app: &AppHandle<R>, req: WatchRequest) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    #[cfg(target_os = "windows")]
    {
        let app = app.clone();
        let _ = std::thread::Builder::new().name("minuet-dictation-fixes".into()).spawn(move || {
            let superseded = move || GENERATION.load(Ordering::SeqCst) != generation;
            if let Some(c) = watch_field(&req, &superseded) {
                offer_if_real(&app, &req, c, &superseded);
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, req, generation);
    }
}

/// Waits `d`, in small steps so a newer dictation can end the watch. False when superseded.
#[cfg(target_os = "windows")]
fn pause(d: std::time::Duration, superseded: &dyn Fn() -> bool) -> bool {
    let end = std::time::Instant::now() + d;
    while std::time::Instant::now() < end {
        if superseded() {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(100).min(end - std::time::Instant::now()));
    }
    !superseded()
}

#[cfg(target_os = "windows")]
fn watch_field(req: &WatchRequest, superseded: &dyn Fn() -> bool) -> Option<Correction> {
    use super::session::{Session, Step, POLL_EVERY};
    use super::uia;
    if !uia::init_thread() {
        // COM may already be set up on this thread in another mode; UI Automation still works then.
        log::debug!("Dictation fixes: COM was already initialised on this thread");
    }
    let mut field = match uia::capture_focused(req.target_pid) {
        Ok(f) => f,
        Err(miss) => {
            log::debug!("Dictation fixes: no readable field ({miss:?})");
            return None;
        }
    };
    let mut wait = |d| {
        let _ = pause(d, superseded);
    };
    let mut session = Session::start(&mut field, &req.pasted, std::time::Instant::now(), &mut wait)?;
    loop {
        if !pause(POLL_EVERY, superseded) {
            return None;
        }
        let text = super::session::Field::read(&mut field);
        match session.observe(text.as_deref(), std::time::Instant::now()) {
            Step::Continue => {}
            Step::Done(c) => {
                log::info!("Dictation fixes: watch ended ({})", if c.is_some() { "a word was replaced" } else if session.saw_edit() { "edited, not a word fix" } else { "no edit" });
                return c;
            }
        }
    }
}

/// Checks the fix (hear it again with the new word boosted; else a name that sounds like what was heard) and
/// shows the card.
#[cfg(target_os = "windows")]
fn offer_if_real<R: Runtime>(app: &AppHandle<R>, req: &WatchRequest, c: Correction, superseded: &dyn Fn() -> bool) {
    let settings = crate::dictation::settings::load(app);
    let dictionary: Vec<String> = settings.dictionary.iter().map(|e| e.term.clone()).collect();
    if !settings.auto_learn || !should_verify(&c, &dictionary, &declined()) {
        return;
    }
    let heard = tauri::async_runtime::block_on(relisten(app, &req.samples, &c.to)).unwrap_or_else(|| req.pasted.clone());
    if superseded() {
        return;
    }
    match judge(&c, &req.pasted, &heard) {
        Some(why) => {
            log::info!("Dictation fixes: offering a word ({why})");
            let _ = tauri::async_runtime::block_on(crate::meeting_popup::show_word_suggestion(app.clone(), c.from.clone(), c.to.clone()));
        }
        None => log::info!("Dictation fixes: the fix didn't match the audio; not offered"),
    }
}

/// The dictation transcribed again with `word` boosted (Parakeet only).
#[cfg(target_os = "windows")]
async fn relisten<R: Runtime>(app: &AppHandle<R>, samples: &[f32], word: &str) -> Option<String> {
    let engine = crate::audio::transcription::get_or_init_transcription_engine(app).await.ok()?;
    let crate::audio::transcription::TranscriptionEngine::Parakeet(e) = engine else { return None };
    let mut parts = Vec::new();
    for chunk in samples.chunks(16_000 * 25) {
        parts.push(e.transcribe_audio_with(chunk.to_vec(), &[word.to_string()]).await.ok()?);
    }
    Some(parts.join(" "))
}

/// The user clicked Add on the card: the word goes into the dictionary, with what was heard as its "sounds like".
pub fn accept<R: Runtime>(app: &AppHandle<R>, from: &str, to: &str) -> Result<(), String> {
    let mut settings = crate::dictation::settings::load(app);
    let entry = crate::dictation::settings::DictionaryEntry { term: to.to_string(), sounds_like: vec![from.to_string()] };
    let added = crate::dictation::text::merge_dictionary(&mut settings.dictionary, vec![entry]);
    if !added.is_empty() {
        crate::dictation::settings::save(app, &settings)?;
        crate::assistant::audit::record(app, "dictionary_learned", &format!("{} word from a fix in another app", added.len()));
    }
    Ok(())
}
