//! Free cloud notes on the user's own Cloudflare account (Workers AI). Each person connects their own free account
//! with an API token made from Cloudflare's "Workers AI" template, so every install uses its own daily free
//! allowance (10,000 Neurons, about 60 one-hour meetings). Minuet talks to Cloudflare directly; nothing goes through
//! Minuet's servers. On the Workers Free plan, going over the allowance only fails for the day, it never bills.
//! If Cloudflare can't answer (offline, allowance used, key revoked), the caller writes the notes on this computer.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};
use tokio_util::sync::CancellationToken;

pub const PROVIDER: &str = "minuet-cloud";
pub const MODEL: &str = "gemma-4-26b";
const CF_MODEL: &str = "@cf/google/gemma-4-26b-a4b-it";
const API: &str = "https://api.cloudflare.com/client/v4";
const CREDS_FILE: &str = "cloud-notes.json";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(240);

/// Set when the last cloud request fell back to the built-in engine, so the notes say where they really ran.
pub static FELL_BACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Serialize, Deserialize, Default, Clone)]
struct Creds {
    token: String,
    account_id: String,
    account_name: Option<String>,
}

fn creds_path(dir: &Path) -> PathBuf {
    dir.join(CREDS_FILE)
}

fn read_creds(dir: &Path) -> Option<Creds> {
    let text = crate::security::read_secure(&creds_path(dir))?;
    serde_json::from_str::<Creds>(&text).ok().filter(|c| !c.token.is_empty() && !c.account_id.is_empty())
}

pub fn is_connected(dir: &Path) -> bool {
    read_creds(dir).is_some()
}

/// The built-in model to use when the cloud can't answer: the default one if it's downloaded, else any downloaded.
pub fn builtin_fallback_model(app_data_dir: &Path) -> Option<String> {
    use crate::summary::summary_engine::models;
    let dir = app_data_dir.to_path_buf();
    let have = |name: &str| models::get_model_path(&dir, name).map(|p| p.exists()).unwrap_or(false);
    let default = models::get_default_model().name;
    if have(&default) {
        return Some(default);
    }
    models::get_available_models().into_iter().map(|m| m.name).find(|n| have(n))
}

fn http(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(timeout)
        .user_agent(concat!("Minuet/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

/// A plain sentence from a Cloudflare error response.
pub fn cf_error(status: u16, body: &Value) -> String {
    let first = body.get("errors").and_then(Value::as_array).and_then(|a| a.first());
    let code = first.and_then(|e| e.get("code")).and_then(Value::as_i64).unwrap_or(0);
    let message = first.and_then(|e| e.get("message")).and_then(Value::as_str).unwrap_or("");
    let lower = message.to_lowercase();
    if status == 429 || code == 3036 || lower.contains("daily free allocation") || lower.contains("neurons") {
        "Today's free Cloudflare allowance is used up (it resets at midnight UTC)".to_string()
    } else if status == 401 || status == 403 || code == 10000 || code == 9109 {
        "Cloudflare didn't accept the saved key. Make a new one from the Workers AI template in Settings > Summary".to_string()
    } else if message.is_empty() {
        format!("Cloudflare answered with an error ({status})")
    } else {
        format!("Cloudflare: {message}")
    }
}

/// Text from a Workers AI chat result (OpenAI-style choices, or the older { response } shape).
pub fn ai_text(result: &Value) -> String {
    let content = result
        .pointer("/choices/0/message/content")
        .or_else(|| result.get("response"))
        .and_then(Value::as_str)
        .unwrap_or("");
    content.to_string()
}

async fn run(creds: &Creds, system: &str, prompt: &str, max_tokens: u32, timeout: Duration) -> Result<String, String> {
    let mut messages = Vec::new();
    if !system.trim().is_empty() {
        messages.push(json!({ "role": "system", "content": system }));
    }
    messages.push(json!({ "role": "user", "content": prompt }));
    let r = http(timeout)?
        .post(format!("{API}/accounts/{}/ai/run/{CF_MODEL}", creds.account_id))
        .bearer_auth(&creds.token)
        .json(&json!({
            "messages": messages,
            "max_completion_tokens": max_tokens,
            "chat_template_kwargs": { "enable_thinking": false },
        }))
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "Cloudflare took too long to answer".to_string() } else { format!("Couldn't reach Cloudflare: {e}") })?;
    let status = r.status().as_u16();
    let body: Value = r.json().await.unwrap_or(Value::Null);
    if status != 200 || body.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(cf_error(status, &body));
    }
    let text = ai_text(body.get("result").unwrap_or(&Value::Null));
    if text.trim().is_empty() {
        return Err("Cloudflare came back empty".to_string());
    }
    Ok(text)
}

#[derive(Debug)]
pub enum CloudError {
    /// Worth writing on this computer instead (not connected, network, allowance used, key revoked).
    Unavailable(String),
    Cancelled,
}

impl std::fmt::Display for CloudError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CloudError::Unavailable(m) => write!(f, "{m}"),
            CloudError::Cancelled => write!(f, "Summary generation was cancelled"),
        }
    }
}

/// Writes text with the user's Cloudflare account.
pub async fn generate(
    app_data_dir: &Path,
    system: &str,
    prompt: &str,
    max_tokens: Option<u32>,
    cancellation_token: Option<&CancellationToken>,
) -> Result<String, CloudError> {
    let creds = read_creds(app_data_dir)
        .ok_or_else(|| CloudError::Unavailable("Connect your free Cloudflare account in Settings > Summary".into()))?;
    // Long meetings get long notes; Workers AI accepts up to 8,000 output tokens for this model (checked Dec 5, 2026).
    let max_tokens = max_tokens.unwrap_or(6000).clamp(64, 8000);
    let call = async { run(&creds, system, prompt, max_tokens, REQUEST_TIMEOUT).await.map_err(CloudError::Unavailable) };
    match cancellation_token {
        Some(token) => tokio::select! {
            _ = token.cancelled() => Err(CloudError::Cancelled),
            r = call => r,
        },
        None => call.await,
    }
}

// ---------- Transcripts ----------

const CF_STT_MODEL: &str = "@cf/openai/whisper-large-v3-turbo";
const STT_TIMEOUT: Duration = Duration::from_secs(120);
const USAGE_FILE: &str = "cloud-transcript-usage.json";
/// Whisper large-v3-turbo costs 46.63 Neurons per audio minute (checked Dec 18, 2026). 150 minutes a day is about
/// 7,000 of the 10,000 free daily Neurons, which leaves room for that day's notes and stays $0 on any plan.
pub const DAILY_TRANSCRIPT_SECONDS: f64 = 150.0 * 60.0;

#[derive(Debug, Clone, PartialEq)]
pub struct CloudSegment {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// Lines Whisper invents over silence or noise; dropped when the model also says it is probably not speech.
fn likely_invented(text: &str, no_speech: f64, avg_logprob: f64, seconds: f64) -> bool {
    if no_speech > 0.6 && avg_logprob < -0.5 {
        return true;
    }
    let t = text.trim().trim_matches(|c: char| c.is_ascii_punctuation()).to_lowercase();
    (no_speech > 0.3 || seconds < 0.5) && matches!(t.as_str(), "thank you" | "thanks for watching" | "thank you for watching" | "you" | "bye")
}

pub fn parse_segments(result: &Value) -> Vec<CloudSegment> {
    let num = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
    let list = result.get("segments").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out: Vec<CloudSegment> = list
        .iter()
        .filter_map(|s| {
            let text = s.get("text").and_then(Value::as_str)?.trim().to_string();
            let start = num(s, "start")?;
            let end = num(s, "end").unwrap_or(start);
            let (no_speech, logprob) = (num(s, "no_speech_prob").unwrap_or(0.0), num(s, "avg_logprob").unwrap_or(0.0));
            if text.is_empty() || likely_invented(&text, no_speech, logprob, end - start) {
                return None;
            }
            Some(CloudSegment { start, end: end.max(start), text })
        })
        .collect();
    if out.is_empty() && list.is_empty() {
        let text = result.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let duration = result.pointer("/transcription_info/duration").and_then(Value::as_f64).unwrap_or(0.0);
        if !text.is_empty() && !likely_invented(&text, 0.5, 0.0, duration) {
            out.push(CloudSegment { start: 0.0, end: duration, text });
        }
    }
    out
}

/// 16 kHz mono 16-bit WAV in memory, the format the model reads without guessing.
pub fn wav_bytes(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&16_000u32.to_le_bytes());
    out.extend_from_slice(&32_000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

/// Transcribes one piece of audio (16 kHz mono) on the user's Cloudflare account. Times are seconds into the piece.
pub async fn transcribe(app_data_dir: &Path, samples: &[f32], language: Option<&str>, prompt: Option<&str>) -> Result<Vec<CloudSegment>, String> {
    transcribe_within(app_data_dir, samples, language, prompt, STT_TIMEOUT).await
}

/// Same, with its own time limit (live meetings can't wait two minutes for one line).
pub async fn transcribe_within(
    app_data_dir: &Path,
    samples: &[f32],
    language: Option<&str>,
    prompt: Option<&str>,
    timeout: Duration,
) -> Result<Vec<CloudSegment>, String> {
    use base64::Engine as _;
    let creds = read_creds(app_data_dir).ok_or("Connect your free Cloudflare account in Settings > Summary")?;
    let translate = language == Some("auto-translate");
    let mut body = json!({
        "audio": base64::engine::general_purpose::STANDARD.encode(wav_bytes(samples)),
        "task": if translate { "translate" } else { "transcribe" },
    });
    if let Some(lang) = language.filter(|l| !l.is_empty() && *l != "auto" && *l != "auto-translate") {
        body["language"] = json!(lang);
    }
    if let Some(p) = prompt.map(str::trim).filter(|p| !p.is_empty()) {
        body["initial_prompt"] = json!(p.chars().take(400).collect::<String>());
    }
    let r = http(timeout)?
        .post(format!("{API}/accounts/{}/ai/run/{CF_STT_MODEL}", creds.account_id))
        .bearer_auth(&creds.token)
        .json(&body)
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "Cloudflare took too long to answer".to_string() } else { format!("Couldn't reach Cloudflare: {e}") })?;
    let status = r.status().as_u16();
    let body: Value = r.json().await.unwrap_or(Value::Null);
    if status != 200 || body.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(cf_error(status, &body));
    }
    Ok(parse_segments(body.get("result").unwrap_or(&Value::Null)))
}

const TRANSCRIPT_SETTING_FILE: &str = "cloud-transcript.json";

#[derive(Serialize, Deserialize)]
struct TranscriptSetting {
    enabled: bool,
}

/// Whether meetings are transcribed on the user's Cloudflare account (on unless turned off in Settings > Summary).
pub fn transcript_setting(app_data_dir: &Path) -> bool {
    std::fs::read_to_string(app_data_dir.join(TRANSCRIPT_SETTING_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<TranscriptSetting>(&t).ok())
        .map(|s| s.enabled)
        .unwrap_or(true)
}

/// Cloudflare is connected and the transcript setting is on.
pub fn cloud_transcript_active(app_data_dir: &Path) -> bool {
    transcript_setting(app_data_dir) && is_connected(app_data_dir)
}

#[tauri::command]
pub async fn cloud_transcript_setting<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    Ok(transcript_setting(&app_dir(&app)?))
}

#[tauri::command]
pub async fn set_cloud_transcript_setting<R: tauri::Runtime>(app: tauri::AppHandle<R>, enabled: bool) -> Result<(), String> {
    let dir = app_dir(&app)?;
    std::fs::write(dir.join(TRANSCRIPT_SETTING_FILE), serde_json::to_string(&TranscriptSetting { enabled }).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Couldn't save the setting: {e}"))
}

#[derive(Serialize, Deserialize, Default)]
struct Usage {
    day: String,
    seconds: f64,
}

fn today() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

/// Counts audio against today's cloud transcript limit (UTC day, like Cloudflare's allowance), or says why not.
pub fn reserve_transcript_seconds(app_data_dir: &Path, seconds: f64) -> Result<(), String> {
    let path = app_data_dir.join(USAGE_FILE);
    let mut usage = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<Usage>(&t).ok())
        .filter(|u| u.day == today())
        .unwrap_or(Usage { day: today(), seconds: 0.0 });
    check_daily_limit(usage.seconds, seconds)?;
    usage.seconds += seconds;
    let _ = std::fs::write(&path, serde_json::to_string(&usage).unwrap_or_default());
    Ok(())
}

pub fn check_daily_limit(used: f64, wanted: f64) -> Result<(), String> {
    if used + wanted <= DAILY_TRANSCRIPT_SECONDS {
        return Ok(());
    }
    let left = ((DAILY_TRANSCRIPT_SECONDS - used).max(0.0) / 60.0).floor();
    if left < 1.0 {
        return Err("Today's 150 free minutes of cloud transcript are used up, so the rest is transcribed on this computer. They come back at midnight UTC.".to_string());
    }
    let needed = (wanted / 60.0).ceil();
    Err(format!(
        "This recording needs {} {} of cloud transcript and only {} {} left today (the free daily limit is 150). It resets at midnight UTC.",
        needed,
        if needed == 1.0 { "minute" } else { "minutes" },
        left,
        if left == 1.0 { "is" } else { "are" }
    ))
}

// ---------- Settings commands ----------

#[derive(Serialize)]
pub struct CloudNotesStatus {
    pub connected: bool,
    pub account_name: Option<String>,
    pub token_hint: Option<String>,
}

fn status_of(c: Option<&Creds>) -> CloudNotesStatus {
    CloudNotesStatus {
        connected: c.is_some(),
        account_name: c.and_then(|c| c.account_name.clone()),
        token_hint: c.map(|c| {
            let tail: String = c.token.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
            format!("…{tail}")
        }),
    }
}

fn app_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cloud_notes_status<R: Runtime>(app: AppHandle<R>) -> Result<CloudNotesStatus, String> {
    Ok(status_of(read_creds(&app_dir(&app)?).as_ref()))
}

/// Checks the token, finds the account (unless given), runs a tiny test, then saves both encrypted.
#[tauri::command]
pub async fn cloud_notes_connect<R: Runtime>(app: AppHandle<R>, token: String, account_id: Option<String>) -> Result<CloudNotesStatus, String> {
    let token = token.trim().to_string();
    if token.len() < 20 || token.chars().any(char::is_whitespace) {
        return Err("That doesn't look like a Cloudflare API token. Copy the whole token Cloudflare shows once.".into());
    }
    let client = http(Duration::from_secs(30))?;
    let (account_id, account_name) = match account_id.map(|a| a.trim().to_string()).filter(|a| !a.is_empty()) {
        Some(id) => {
            if id.len() != 32 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err("An account ID is 32 letters and numbers, from the Cloudflare dashboard.".into());
            }
            (id, None)
        }
        None => {
            let r = client
                .get(format!("{API}/accounts"))
                .query(&[("per_page", "5")])
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| format!("Couldn't reach Cloudflare: {e}"))?;
            let status = r.status().as_u16();
            let body: Value = r.json().await.unwrap_or(Value::Null);
            if status != 200 {
                return Err(cf_error(status, &body));
            }
            let first = body.pointer("/result/0").ok_or(
                "Cloudflare didn't show an account for this key. Paste your account ID too (Cloudflare dashboard, Account home, Copy account ID).",
            )?;
            let id = first.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let name = first.get("name").and_then(Value::as_str).map(str::to_string);
            (id, name)
        }
    };
    let creds = Creds { token, account_id, account_name };
    run(&creds, "", "Reply with the word ready.", 16, Duration::from_secs(60)).await?;
    let dir = app_dir(&app)?;
    let text = serde_json::to_string(&creds).map_err(|e| e.to_string())?;
    crate::security::write_secure(&creds_path(&dir), &text)?;
    crate::assistant::audit::record(&app, "cloud_notes_connected", creds.account_name.as_deref().unwrap_or("Cloudflare account"));
    Ok(status_of(Some(&creds)))
}

#[tauri::command]
pub async fn cloud_notes_disconnect<R: Runtime>(app: AppHandle<R>) -> Result<CloudNotesStatus, String> {
    let dir = app_dir(&app)?;
    let _ = std::fs::remove_file(creds_path(&dir));
    crate::assistant::audit::record(&app, "cloud_notes_disconnected", "");
    Ok(status_of(None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cloudflare_results_and_errors() {
        assert_eq!(ai_text(&json!({ "choices": [{ "message": { "content": "## Summary" } }] })), "## Summary");
        assert_eq!(ai_text(&json!({ "response": "hi" })), "hi");
        assert_eq!(ai_text(&json!({})), "");
        assert!(cf_error(429, &Value::Null).contains("allowance"));
        assert!(cf_error(400, &json!({ "errors": [{ "code": 3036, "message": "daily free allocation" }] })).contains("allowance"));
        assert!(cf_error(403, &Value::Null).contains("key"));
        assert_eq!(cf_error(500, &json!({ "errors": [{ "code": 1, "message": "Out of capacity" }] })), "Cloudflare: Out of capacity");
    }

    #[test]
    fn not_connected_without_a_saved_key() {
        let dir = std::env::temp_dir().join(format!("minuet-cloud-test-{}", std::process::id()));
        assert!(!is_connected(&dir));
        assert!(status_of(None).token_hint.is_none());
        let c = Creds { token: "abcdefghijklmnopqrstuvwxyz1234".into(), account_id: "0".repeat(32), account_name: Some("Yash".into()) };
        assert_eq!(status_of(Some(&c)).token_hint.as_deref(), Some("…1234"));
    }

    #[test]
    fn reads_cloud_transcripts_and_drops_invented_lines() {
        let result = json!({
            "text": "Hello Priya. Thank you.",
            "segments": [
                { "start": 0.0, "end": 0.7, "text": " Hello Priya.", "no_speech_prob": 0.01, "avg_logprob": -0.2 },
                { "start": 2.0, "end": 2.5, "text": " Thank you.", "no_speech_prob": 0.4, "avg_logprob": -0.3 },
                { "start": 2.6, "end": 2.66, "text": " Thank you.", "no_speech_prob": 0.0, "avg_logprob": -0.3 },
                { "start": 7.0, "end": 7.9, "text": " Thank you.", "no_speech_prob": 0.0, "avg_logprob": -0.2 },
                { "start": 3.0, "end": 4.0, "text": " Static words", "no_speech_prob": 0.9, "avg_logprob": -1.2 },
                { "start": 5.0, "end": 6.0, "text": "  ", "no_speech_prob": 0.0, "avg_logprob": 0.0 }
            ]
        });
        assert_eq!(
            parse_segments(&result),
            vec![
                CloudSegment { start: 0.0, end: 0.7, text: "Hello Priya.".into() },
                CloudSegment { start: 7.0, end: 7.9, text: "Thank you.".into() },
            ]
        );
        let plain = json!({ "text": "Next step, pricing by Friday.", "transcription_info": { "duration": 3.2 } });
        assert_eq!(parse_segments(&plain), vec![CloudSegment { start: 0.0, end: 3.2, text: "Next step, pricing by Friday.".into() }]);
        assert!(parse_segments(&json!({ "text": "Thank you." })).is_empty());
    }

    #[test]
    fn wav_header_is_16k_mono() {
        let wav = wav_bytes(&[0.0, 1.0, -1.0, 2.0]);
        assert_eq!(wav.len(), 44 + 8);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(i16::from_le_bytes([wav[46], wav[47]]), 32767);
        assert_eq!(i16::from_le_bytes([wav[50], wav[51]]), 32767, "loud samples are clipped, not wrapped");
    }

    #[test]
    fn daily_cloud_transcript_limit() {
        assert!(check_daily_limit(0.0, 60.0 * 60.0).is_ok());
        assert!(check_daily_limit(100.0 * 60.0, 50.0 * 60.0).is_ok());
        let err = check_daily_limit(120.0 * 60.0, 45.0 * 60.0).unwrap_err();
        assert!(err.contains("45 minutes") && err.contains("30 are left"), "{err}");
        let one = check_daily_limit(148.5 * 60.0, 120.0).unwrap_err();
        assert!(one.contains("needs 2 minutes of") && one.contains("only 1 is left"), "{one}");
        let single = check_daily_limit(140.0 * 60.0, 11.0 * 60.0 - 30.0).unwrap_err();
        assert!(single.contains("needs 11 minutes") && single.contains("only 10 are left"), "{single}");
        let none = check_daily_limit(150.0 * 60.0, 30.0).unwrap_err();
        assert!(none.contains("used up") && !none.contains("0 are left"), "{none}");
    }
}
