//! The fast formatting model for dictation: Utter's cleanup model, a Qwen3-0.6B fine-tune (Apache-2.0,
//! published by Stroiko with Qwen's licence) that only adds punctuation, quotation marks, capitals, list layout
//! and spoken self-corrections. About 400 MB, a few times faster than the 2B notes model, and its output goes
//! through Utter's guard (format_guard.rs) so it can't reword anything. It runs on the same local engine
//! (llama-helper) as the notes model. Downloaded once from Utter's GitHub release, pinned by SHA-256; a file
//! that doesn't match is deleted.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use anyhow::{anyhow, Context, Result};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime};
use tokio::io::AsyncWriteExt;

pub const MODEL_NAME: &str = "minuet-format:0.6b";
pub const MODEL_FILE: &str = "utter-cleanup-v2-q4_k_m.gguf";
pub const MODEL_BYTES: u64 = 396_704_608;
pub const MODEL_SHA256: &str = "0d6c9e0b22b1d1f619b915d80d13bcd249549257526e39f93374c865d1fd3f90";
const URL: &str = "https://github.com/Stroiko/utter/releases/download/cleanup-model-v2/utter-cleanup-v2-q4_k_m.gguf";

/// Exactly the system prompt the model was trained with (Utter's formatting/client.rs).
pub const SYSTEM_PROMPT: &str =
    "Format this dictation. Add quotation marks, list layout and self-corrections where needed; otherwise return it unchanged.";
/// Longer dictations go to the notes model instead (Utter's MAX_FORMAT_CHARS).
pub const MAX_CHARS: usize = 1200;

static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static DOWNLOADED: AtomicU64 = AtomicU64::new(0);

/// Same folder as the notes models, so the local engine loads it the same way.
pub fn path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("models").join("summary").join(MODEL_FILE)
}

fn app_data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| anyhow!("no app data folder: {e}"))
}

/// On disk at the expected size (its hash was checked when it downloaded).
pub fn is_ready_in(app_data_dir: &Path) -> bool {
    std::fs::metadata(path_in(app_data_dir)).map(|m| m.is_file() && m.len() == MODEL_BYTES).unwrap_or(false)
}

pub fn is_ready<R: Runtime>(app: &AppHandle<R>) -> bool {
    app_data_dir(app).map(|d| is_ready_in(&d)).unwrap_or(false)
}

/// The max tokens for an answer: about the input plus list markers and quotes (Utter's request_body).
pub fn max_tokens_for(text: &str) -> u32 {
    let estimate = (text.chars().count() / 3 + 16) as u32;
    (estimate * 2).clamp(64, 512)
}

async fn download_into(dir: &Path) -> Result<()> {
    let target = path_in(dir);
    let parent = target.parent().expect("model path has a folder");
    tokio::fs::create_dir_all(parent).await.context("couldn't make the models folder")?;
    let partial = target.with_extension("part");

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(3600))
        .build()
        .context("couldn't start the download")?;
    let response = client.get(URL).send().await.context("couldn't reach GitHub")?;
    if !response.status().is_success() {
        return Err(anyhow!("GitHub answered {}", response.status()));
    }
    if response.content_length().is_some_and(|len| len != MODEL_BYTES) {
        return Err(anyhow!("the download isn't the expected size"));
    }

    let result: Result<()> = async {
        let mut file = tokio::fs::File::create(&partial).await.context("couldn't save the model")?;
        let mut hasher = Sha256::new();
        let mut got: u64 = 0;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.context("the download stopped")?;
            got += chunk.len() as u64;
            if got > MODEL_BYTES {
                return Err(anyhow!("the download is larger than expected"));
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.context("couldn't save the model")?;
            DOWNLOADED.store(got, Ordering::Relaxed);
        }
        file.flush().await.ok();
        drop(file);
        let hash: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if got != MODEL_BYTES || hash != MODEL_SHA256 {
            return Err(anyhow!("the downloaded model didn't match, so it was not used"));
        }
        tokio::fs::rename(&partial, &target).await.context("couldn't save the model")?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&partial).await;
    }
    result
}

#[derive(serde::Serialize)]
pub struct FormatModelStatus {
    pub ready: bool,
    pub downloading: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}

#[tauri::command]
pub async fn dictation_format_model_status<R: Runtime>(app: AppHandle<R>) -> Result<FormatModelStatus, String> {
    Ok(FormatModelStatus {
        ready: is_ready(&app),
        downloading: DOWNLOADING.load(Ordering::SeqCst),
        downloaded_bytes: DOWNLOADED.load(Ordering::Relaxed),
        total_bytes: MODEL_BYTES,
    })
}

/// Downloads the model; returns when it's ready or failed. A second call while one runs is refused.
#[tauri::command]
pub async fn dictation_format_model_download<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = app_data_dir(&app).map_err(|e| e.to_string())?;
    if is_ready_in(&dir) {
        return Ok(());
    }
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err("It's already downloading".into());
    }
    DOWNLOADED.store(0, Ordering::Relaxed);
    let result = download_into(&dir).await;
    DOWNLOADING.store(false, Ordering::SeqCst);
    match result {
        Ok(()) => {
            log::info!("Dictation formatting model ready");
            crate::assistant::audit::record(&app, "dictation_format_model_downloaded", MODEL_FILE);
            Ok(())
        }
        Err(e) => {
            log::warn!("Dictation formatting model download failed: {e:#}");
            Err(format!("Couldn't download the formatting model: {e}"))
        }
    }
}

#[tauri::command]
pub async fn dictation_format_model_remove<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = app_data_dir(&app).map_err(|e| e.to_string())?;
    match std::fs::remove_file(path_in(&dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Couldn't remove the model: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_budget_scales_with_the_dictation() {
        assert_eq!(max_tokens_for("hi"), 64);
        assert_eq!(max_tokens_for(&"word ".repeat(200)), 512);
        let mid = max_tokens_for(&"x".repeat(300));
        assert!(mid > 64 && mid < 512);
    }

    #[test]
    fn not_ready_without_the_file() {
        let dir = std::env::temp_dir().join(format!("minuet-format-{}", std::process::id()));
        assert!(!is_ready_in(&dir));
        assert!(path_in(&dir).ends_with(MODEL_FILE));
    }
}
