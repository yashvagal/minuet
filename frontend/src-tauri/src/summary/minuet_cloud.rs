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
}
