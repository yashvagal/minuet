// audio/transcription/cloud_provider.rs
//
// Live meeting transcription on the user's own Cloudflare account (Workers AI Whisper large-v3-turbo). No speech
// model is loaded on the computer while it works, which is most of Minuet's memory during a call. When the cloud
// can't answer (offline, the free daily limit, a bad key) it switches to the on-device model for the rest of the
// meeting, loading it only then, so no speech is lost.

use super::provider::{TranscriptResult, TranscriptionError, TranscriptionProvider};
use super::engine::TranscriptionEngine;
use crate::summary::minuet_cloud;
use async_trait::async_trait;
use log::{info, warn};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// One request at a time; a line that takes longer than this goes to the on-device model instead.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
/// Longest piece sent in one request (a minute of 16 kHz WAV is about 2.5 MB of base64).
const MAX_PIECE_SAMPLES: usize = 55 * 16_000;
/// After this many failures in a row the meeting continues on the device.
const FAILURES_BEFORE_LOCAL: u32 = 2;
/// Text kept from the lines before, so Whisper follows the conversation and spells names the same way.
const CONTEXT_CHARS: usize = 220;

/// The provider of the meeting being recorded, if it is a cloud one; read when the recording stops.
static CURRENT: Mutex<Option<Arc<dyn CloudLiveStats>>> = Mutex::new(None);

pub trait CloudLiveStats: Send + Sync {
    /// Seconds of speech the cloud transcribed and whether any line was transcribed on the device.
    fn stats(&self) -> (f64, bool);
}

/// True while the meeting being recorded is transcribed by the cloud (it hasn't moved to the device).
pub fn current_is_cloud() -> bool {
    CURRENT.lock().map(|c| c.as_ref().map(|p| !p.stats().1).unwrap_or(false)).unwrap_or(false)
}

/// Takes the stats of the meeting that just stopped: (cloud seconds, used the device).
pub fn take_current_stats() -> Option<(f64, bool)> {
    CURRENT.lock().ok().and_then(|mut c| c.take()).map(|p| p.stats())
}

pub struct CloudLiveProvider<R: Runtime> {
    app: AppHandle<R>,
    dir: PathBuf,
    base_prompt: Option<String>,
    context: Mutex<String>,
    on_device: AtomicBool,
    failures: AtomicU32,
    cloud_ms: AtomicU64,
    used_device: AtomicBool,
    local: tokio::sync::Mutex<Option<TranscriptionEngine>>,
}

impl<R: Runtime> CloudLiveProvider<R> {
    pub fn start(app: AppHandle<R>, dir: PathBuf, base_prompt: Option<String>) -> Arc<Self> {
        let provider = Arc::new(Self {
            app,
            dir,
            base_prompt,
            context: Mutex::new(String::new()),
            on_device: AtomicBool::new(false),
            failures: AtomicU32::new(0),
            cloud_ms: AtomicU64::new(0),
            used_device: AtomicBool::new(false),
            local: tokio::sync::Mutex::new(None),
        });
        if let Ok(mut current) = CURRENT.lock() {
            *current = Some(provider.clone() as Arc<dyn CloudLiveStats>);
        }
        provider
    }

    fn prompt(&self) -> Option<String> {
        let context = self.context.lock().map(|c| c.clone()).unwrap_or_default();
        let joined = [self.base_prompt.clone().unwrap_or_default(), context].join(" ").trim().to_string();
        (!joined.is_empty()).then_some(joined)
    }

    fn remember(&self, text: &str) {
        if let Ok(mut context) = self.context.lock() {
            context.push(' ');
            context.push_str(text.trim());
            *context = tail_chars(&context, CONTEXT_CHARS);
        }
    }

    fn switch_to_device(&self, why: &str) {
        if self.on_device.swap(true, Ordering::SeqCst) {
            return;
        }
        warn!("Live transcript moves to this computer: {}", why);
        let _ = self.app.emit(
            "transcription-notice",
            serde_json::json!({
                "title": "Transcribing on this computer for the rest of this meeting",
                "message": why,
            }),
        );
    }

    async fn in_cloud(&self, audio: &[f32], language: Option<&str>) -> Result<String, String> {
        let prompt = self.prompt();
        let mut lines = Vec::new();
        for piece in audio.chunks(MAX_PIECE_SAMPLES) {
            let found = minuet_cloud::transcribe_within(&self.dir, piece, language, prompt.as_deref(), REQUEST_TIMEOUT).await?;
            lines.extend(found.into_iter().map(|s| s.text));
        }
        Ok(lines.join(" "))
    }

    async fn on_this_computer(&self, audio: Vec<f32>, language: Option<String>) -> Result<String, TranscriptionError> {
        let mut local = self.local.lock().await;
        if local.is_none() {
            crate::audio::transcription::validate_transcription_model_ready(&self.app)
                .await
                .map_err(TranscriptionError::EngineFailed)?;
            let engine = crate::audio::transcription::get_or_init_transcription_engine(&self.app)
                .await
                .map_err(TranscriptionError::EngineFailed)?;
            *local = Some(engine);
        }
        self.used_device.store(true, Ordering::SeqCst);
        crate::audio::common::touch_engine_use();
        match local.as_ref() {
            Some(TranscriptionEngine::Whisper(e)) => e
                .transcribe_audio_with_confidence(audio, language)
                .await
                .map(|(text, _, _)| text)
                .map_err(|e| TranscriptionError::EngineFailed(e.to_string())),
            Some(TranscriptionEngine::Parakeet(e)) => {
                e.transcribe_audio(audio).await.map_err(|e| TranscriptionError::EngineFailed(e.to_string()))
            }
            Some(TranscriptionEngine::Provider(p)) => p.transcribe(audio, language).await.map(|r| r.text),
            None => Err(TranscriptionError::ModelNotLoaded),
        }
    }
}

impl<R: Runtime> CloudLiveStats for CloudLiveProvider<R> {
    fn stats(&self) -> (f64, bool) {
        (self.cloud_ms.load(Ordering::SeqCst) as f64 / 1000.0, self.used_device.load(Ordering::SeqCst))
    }
}

/// Whether a failure is worth one more try (a blip) or means the cloud is out for this meeting.
fn lasting_failure(error: &str) -> bool {
    let e = error.to_lowercase();
    ["left today", "used up", "allowance", "key", "connect your", "didn't accept", "permission"].iter().any(|w| e.contains(w))
}

fn tail_chars(text: &str, max: usize) -> String {
    let count = text.chars().count();
    let tail: String = text.chars().skip(count.saturating_sub(max)).collect();
    // Start at a word, not in the middle of one.
    match (count > max, tail.find(' ')) {
        (true, Some(i)) => tail[i + 1..].to_string(),
        _ => tail.trim().to_string(),
    }
}

#[async_trait]
impl<R: Runtime> TranscriptionProvider for CloudLiveProvider<R> {
    async fn transcribe(&self, audio: Vec<f32>, language: Option<String>) -> Result<TranscriptResult, TranscriptionError> {
        if audio.len() < 1_600 {
            return Err(TranscriptionError::AudioTooShort { samples: audio.len(), minimum: 1_600 });
        }
        if !self.on_device.load(Ordering::SeqCst) {
            if let Err(e) = minuet_cloud::reserve_transcript_seconds(&self.dir, audio.len() as f64 / 16_000.0) {
                self.switch_to_device(&e);
            }
        }
        if !self.on_device.load(Ordering::SeqCst) {
            let mut tries = 0;
            loop {
                match self.in_cloud(&audio, language.as_deref()).await {
                    Ok(text) => {
                        self.failures.store(0, Ordering::SeqCst);
                        self.cloud_ms.fetch_add((audio.len() / 16) as u64, Ordering::SeqCst);
                        self.remember(&text);
                        return Ok(TranscriptResult { text: text.trim().to_string(), confidence: None, is_partial: false });
                    }
                    Err(e) if lasting_failure(&e) => {
                        self.switch_to_device(&e);
                        break;
                    }
                    Err(e) => {
                        tries += 1;
                        let failures = self.failures.fetch_add(1, Ordering::SeqCst) + 1;
                        warn!("Cloud transcript line failed ({}), try {}", e, tries);
                        if failures >= FAILURES_BEFORE_LOCAL * 2 {
                            self.switch_to_device(&format!("Cloudflare isn't answering ({e})."));
                            break;
                        }
                        if tries >= FAILURES_BEFORE_LOCAL {
                            break; // this line goes to the device; the next one tries the cloud again
                        }
                    }
                }
            }
        }
        let text = self.on_this_computer(audio, language).await?;
        Ok(TranscriptResult { text: text.trim().to_string(), confidence: None, is_partial: false })
    }

    async fn is_model_loaded(&self) -> bool {
        true
    }

    async fn get_current_model(&self) -> Option<String> {
        Some(if self.on_device.load(Ordering::SeqCst) { "on this computer" } else { "whisper-large-v3-turbo on Cloudflare" }.to_string())
    }

    fn provider_name(&self) -> &'static str {
        "Cloudflare Whisper"
    }
}

/// The meeting's speech goes to Cloudflare when it's connected and the setting is on.
pub fn meeting_uses_cloud<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.path().app_data_dir().map(|dir| minuet_cloud::cloud_transcript_active(&dir)).unwrap_or(false)
}

/// Names and terms that help Whisper spell this meeting's people and products.
pub fn base_prompt(meeting_name: Option<&str>) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(name) = meeting_name.map(str::trim).filter(|n| !n.is_empty() && !crate::summary::service::is_placeholder_title(n)) {
        parts.push(format!("Meeting: {name}."));
    }
    let terms = crate::parakeet_engine::vocabulary::current_terms();
    if !terms.is_empty() {
        parts.push(format!("Names and terms: {}.", terms.into_iter().take(30).collect::<Vec<_>>().join(", ")));
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// Written into the meeting folder when a recording stops, so the after-meeting pass knows it isn't needed.
pub const SOURCE_FILE: &str = "transcript-source.json";

pub fn write_source(folder: &std::path::Path, cloud_seconds: f64, used_device: bool) {
    let body = serde_json::json!({ "cloud_seconds": cloud_seconds, "used_device": used_device });
    if let Err(e) = std::fs::write(folder.join(SOURCE_FILE), body.to_string()) {
        warn!("Couldn't note how the transcript was made: {}", e);
    } else {
        info!("Live transcript: {:.0}s in the cloud, on this computer too: {}", cloud_seconds, used_device);
    }
}

/// True when the live transcript came entirely from the cloud model.
pub fn transcribed_in_cloud(folder: &std::path::Path) -> bool {
    std::fs::read_to_string(folder.join(SOURCE_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .map(|v| {
            v.get("used_device").and_then(|b| b.as_bool()) == Some(false)
                && v.get("cloud_seconds").and_then(|s| s.as_f64()).unwrap_or(0.0) > 0.0
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_keeps_the_last_words() {
        assert_eq!(tail_chars("short", 220), "short");
        let long = "alpha beta gamma delta epsilon";
        assert_eq!(tail_chars(long, 12), "epsilon");
        assert_eq!(tail_chars(long, 14), "delta epsilon");
    }

    #[test]
    fn lasting_failures_move_the_meeting_to_the_device() {
        assert!(lasting_failure("This recording needs 3 minutes of cloud transcript and 0 are left today"));
        assert!(lasting_failure(&crate::summary::minuet_cloud::check_daily_limit(150.0 * 60.0, 30.0).unwrap_err()));
        assert!(lasting_failure(&crate::summary::minuet_cloud::check_daily_limit(149.0 * 60.0, 120.0).unwrap_err()));
        assert!(lasting_failure("You've used today's free Cloudflare allowance"));
        assert!(!lasting_failure("Couldn't reach Cloudflare: connection reset"));
        assert!(!lasting_failure("Cloudflare took too long to answer"));
    }

    #[test]
    fn source_file_says_whether_the_pass_is_needed() {
        let dir = std::env::temp_dir().join(format!("minuet-src-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!transcribed_in_cloud(&dir));
        write_source(&dir, 120.0, false);
        assert!(transcribed_in_cloud(&dir));
        write_source(&dir, 120.0, true);
        assert!(!transcribed_in_cloud(&dir));
        write_source(&dir, 0.0, false);
        assert!(!transcribed_in_cloud(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
