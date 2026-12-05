//! Speaker names: the setting, the voice model download, and the per-recording speaker groups.
//! Call audio ("Them") is labelled system:1, system:2 ... as voices are told apart; the app shows them as
//! Speaker 1, Speaker 2 until they are named (from the calendar invite or by the user), and naming rewrites the
//! label in the meeting's transcript. Voice fingerprints are kept in memory for one recording only.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::diarization::{SpeakerClusters, VoiceModel, MIN_SECONDS, MODEL_BYTES, MODEL_FILE, MODEL_SHA256, MODEL_URL};

/// Cosine similarity needed to count two stretches as the same voice (WeSpeaker scores same-speaker pairs well above this).
const SAME_VOICE: f32 = 0.5;

#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    enabled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: true }
    }
}

#[derive(Serialize)]
pub struct SpeakerNamesStatus {
    pub enabled: bool,
    pub model_ready: bool,
    pub downloading: bool,
    pub model_mb: u64,
}

static MODEL: Lazy<Mutex<Option<Arc<Mutex<VoiceModel>>>>> = Lazy::new(|| Mutex::new(None));
static CLUSTERS: Lazy<Mutex<SpeakerClusters>> = Lazy::new(|| Mutex::new(SpeakerClusters::new(SAME_VOICE)));
static DOWNLOADING: Lazy<Mutex<bool>> = Lazy::new(|| Mutex::new(false));
static ENABLED: Lazy<Mutex<Option<bool>>> = Lazy::new(|| Mutex::new(None));
/// Voices expected on the next or current recording (other people on the calendar invite), and when it was set.
static EXPECTED: Lazy<Mutex<Option<(usize, std::time::Instant)>>> = Lazy::new(|| Mutex::new(None));
/// Whether the last recording's voices were already tidied into a meeting.
static TIDIED: Lazy<Mutex<bool>> = Lazy::new(|| Mutex::new(true));
/// Voices more alike than this after a recording are one person (a little below SAME_VOICE, since averaged
/// centroids of one speaker drift apart less than single stretches do).
const MERGE_VOICES: f32 = 0.42;

fn models_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("models").join("speaker")).map_err(|e| e.to_string())
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("speaker-names.json")).map_err(|e| e.to_string())
}

fn load_settings<R: Runtime>(app: &AppHandle<R>) -> Settings {
    settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    let mut cached = ENABLED.lock().unwrap_or_else(|p| p.into_inner());
    *cached.get_or_insert_with(|| load_settings(app).enabled)
}

fn model_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(models_dir(app)?.join(MODEL_FILE))
}

fn model_ready<R: Runtime>(app: &AppHandle<R>) -> bool {
    model_path(app).map(|p| p.metadata().map(|m| m.len() == MODEL_BYTES).unwrap_or(false)).unwrap_or(false)
}

/// The loaded model, loading it the first time it's needed. None when off or not downloaded.
fn model<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<Mutex<VoiceModel>>> {
    if !enabled(app) || !model_ready(app) {
        return None;
    }
    let mut slot = MODEL.lock().unwrap_or_else(|p| p.into_inner());
    if slot.is_none() {
        // The ONNX runtime library can fail to load on an odd PC; never let that take the recording down.
        let loaded = model_path(app).and_then(|p| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| VoiceModel::load(&p)))
                .unwrap_or_else(|_| Err("the ONNX runtime couldn't start".into()))
        });
        match loaded {
            Ok(m) => *slot = Some(Arc::new(Mutex::new(m))),
            Err(e) => {
                log::warn!("Speaker names off for now: {e}");
                return None;
            }
        }
    }
    slot.clone()
}

/// New recording: forget the previous call's voices.
pub fn reset_session() {
    let mut clusters = SpeakerClusters::new(SAME_VOICE);
    // A count set just before this recording started (from the calendar) applies to it.
    if let Some((count, at)) = EXPECTED.lock().unwrap_or_else(|p| p.into_inner()).take() {
        if at.elapsed().as_secs() < 120 {
            clusters.set_max(count);
        }
    }
    *CLUSTERS.lock().unwrap_or_else(|p| p.into_inner()) = clusters;
    *TIDIED.lock().unwrap_or_else(|p| p.into_inner()) = false;
}

/// The calendar says how many other people are on this call: cap the voices to that many.
#[tauri::command]
pub async fn speaker_expect_voices(count: usize) -> Result<(), String> {
    let count = count.clamp(1, super::diarization::MAX_SPEAKERS);
    *EXPECTED.lock().unwrap_or_else(|p| p.into_inner()) = Some((count, std::time::Instant::now()));
    CLUSTERS.lock().unwrap_or_else(|p| p.into_inner()).set_max(count);
    Ok(())
}

/// After the last recording is saved as `meeting_id`: folds voices that are really one person into one label
/// and renumbers them, using the voice groups still in memory from that recording. Runs once per recording.
/// `expected` is the number of other people on the invite, when known. Returns how many labels changed.
#[tauri::command]
pub async fn speaker_tidy_voices(
    state: tauri::State<'_, crate::state::AppState>,
    meeting_id: String,
    expected: Option<usize>,
) -> Result<usize, String> {
    let plan = {
        let mut tidied = TIDIED.lock().unwrap_or_else(|p| p.into_inner());
        if *tidied {
            return Ok(0);
        }
        *tidied = true;
        CLUSTERS.lock().unwrap_or_else(|p| p.into_inner()).merge_plan(MERGE_VOICES, expected)
    };
    if plan.is_empty() {
        return Ok(0);
    }
    // Two steps so a label being renumbered never collides with one not yet moved.
    let pool = state.db_manager.pool();
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for (from, _) in &plan {
        sqlx::query("UPDATE transcripts SET speaker = ? WHERE meeting_id = ? AND speaker = ?")
            .bind(format!("tidy:{from}"))
            .bind(&meeting_id)
            .bind(format!("system:{from}"))
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }
    for (from, to) in &plan {
        sqlx::query("UPDATE transcripts SET speaker = ? WHERE meeting_id = ? AND speaker = ?")
            .bind(format!("system:{to}"))
            .bind(&meeting_id)
            .bind(format!("tidy:{from}"))
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    log::info!("Speaker voices tidied: {} labels folded or renumbered", plan.len());
    Ok(plan.len())
}

/// The label for a stretch of call audio: "system:N" once voices can be told apart, plain "system" otherwise.
pub async fn label_for_call_audio<R: Runtime>(app: &AppHandle<R>, samples: &[f32], start_secs: f64, end_secs: f64) -> String {
    let Some(model) = model(app) else { return "system".into() };
    let long_enough = samples.len() as f32 >= MIN_SECONDS * 16_000.0;
    let embedding = if long_enough {
        let samples = samples.to_vec();
        tauri::async_runtime::spawn_blocking(move || {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| model.lock().unwrap_or_else(|p| p.into_inner()).embed(&samples)))
                .unwrap_or_else(|_| Err("the voice model stopped".into()))
        })
            .await
            .ok()
            .and_then(|r| r.map_err(|e| log::warn!("{e}")).ok())
            .flatten()
    } else {
        None
    };
    let mut clusters = CLUSTERS.lock().unwrap_or_else(|p| p.into_inner());
    let speaker = match embedding {
        Some(e) => Some(clusters.assign(&e, end_secs)),
        None => clusters.carry_over(start_secs, end_secs),
    };
    match speaker {
        Some(n) => format!("system:{n}"),
        None => "system".into(),
    }
}

#[tauri::command]
pub async fn speaker_names_get<R: Runtime>(app: AppHandle<R>) -> Result<SpeakerNamesStatus, String> {
    Ok(SpeakerNamesStatus {
        enabled: enabled(&app),
        model_ready: model_ready(&app),
        downloading: *DOWNLOADING.lock().unwrap_or_else(|p| p.into_inner()),
        model_mb: MODEL_BYTES / 1_000_000,
    })
}

#[tauri::command]
pub async fn speaker_names_set<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<SpeakerNamesStatus, String> {
    let path = settings_path(&app)?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, serde_json::to_string(&Settings { enabled }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    *ENABLED.lock().unwrap_or_else(|p| p.into_inner()) = Some(enabled);
    if !enabled {
        *MODEL.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    speaker_names_get(app).await
}

/// Downloads the 26 MB voice model (checked against its SHA-256) and reports progress as "speaker-model-progress".
#[tauri::command]
pub async fn speaker_names_download<R: Runtime>(app: AppHandle<R>) -> Result<SpeakerNamesStatus, String> {
    if model_ready(&app) {
        return speaker_names_get(app).await;
    }
    let already_running = {
        let mut busy = DOWNLOADING.lock().unwrap_or_else(|p| p.into_inner());
        let was = *busy;
        *busy = true;
        was
    };
    if already_running {
        return speaker_names_get(app).await;
    }
    let result = download(&app).await;
    *DOWNLOADING.lock().unwrap_or_else(|p| p.into_inner()) = false;
    result?;
    speaker_names_get(app).await
}

async fn download<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let dir = models_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let partial = dir.join(format!("{MODEL_FILE}.part"));
    let response = reqwest::Client::new()
        .get(MODEL_URL)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Couldn't download the voice model: {e}"))?;
    let mut file = std::fs::File::create(&partial).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut last_percent = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("The voice model download stopped: {e}"))?;
        std::io::Write::write_all(&mut file, &chunk).map_err(|e| e.to_string())?;
        hasher.update(&chunk);
        received += chunk.len() as u64;
        let percent = (received * 100 / MODEL_BYTES).min(100);
        if percent != last_percent {
            last_percent = percent;
            let _ = app.emit("speaker-model-progress", percent);
        }
    }
    drop(file);
    let digest = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>();
    if digest != MODEL_SHA256 {
        let _ = std::fs::remove_file(&partial);
        return Err("The voice model download was damaged. Try again.".into());
    }
    std::fs::rename(&partial, model_path(app)?).map_err(|e| e.to_string())?;
    log::info!("Speaker names: voice model downloaded");
    Ok(())
}

/// At startup: fetch the model in the background when speaker names are on and it isn't here yet.
pub fn prefetch<R: Runtime>(app: &AppHandle<R>) {
    if !enabled(app) || model_ready(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        if let Err(e) = speaker_names_download(app).await {
            log::warn!("Speaker names model prefetch: {e}");
        }
    });
}

/// Names one speaker in a meeting's transcript (or renames a name), for every line they said.
#[tauri::command]
pub async fn transcripts_rename_speaker(
    state: tauri::State<'_, crate::state::AppState>,
    meeting_id: String,
    from: String,
    to: String,
) -> Result<u64, String> {
    let to: String = to.trim().chars().take(60).collect();
    if to.is_empty() || from.trim().is_empty() {
        return Err("Give the speaker a name.".into());
    }
    if from == "mic" {
        return Err("Your own lines stay as Me.".into());
    }
    let to = match to.to_lowercase().as_str() {
        "me" => "mic".to_string(),
        "them" => "system".to_string(),
        _ => to,
    };
    let done = sqlx::query("UPDATE transcripts SET speaker = ? WHERE meeting_id = ? AND speaker = ?")
        .bind(&to)
        .bind(&meeting_id)
        .bind(&from)
        .execute(state.db_manager.pool())
        .await
        .map_err(|e| format!("Couldn't rename the speaker: {e}"))?;
    Ok(done.rows_affected())
}
