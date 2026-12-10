use crate::database::repositories::{meeting::MeetingsRepository, setting::SettingsRepository};
use crate::integrations::logic::{load_meeting, MeetingExport};
use crate::state::AppState;
use crate::summary::llm_client::{generate_summary, LLMProvider};
use crate::summary::processor::clean_llm_markdown_detailed;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

/// Long prompts (a month of meetings) are cut to this many characters before they go to the model.
const MAX_PROMPT_CHARS: usize = 400_000;
/// Calendar feeds larger than this are refused (a year of iCal for a busy calendar is a few MB).
const MAX_FETCH_BYTES: usize = 8 * 1024 * 1024;

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).collect()
}

#[derive(Serialize)]
pub struct AssistantReply {
    pub text: String,
    pub provider: String,
    pub model: String,
}

/// Runs one completion with the summary model from Settings. Errors are plain sentences for the UI.
#[tauri::command]
pub async fn assistant_complete<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    system: String,
    prompt: String,
    allow_cloud: Option<bool>,
) -> Result<AssistantReply, String> {
    let pool = state.db_manager.pool().clone();
    complete_with_summary_model_where(&app, &pool, &system, &prompt, None, allow_cloud.unwrap_or(true)).await
}

#[derive(Serialize, Clone)]
pub struct ModelLocation {
    pub provider: String,
    pub model: String,
    /// true when the model runs on this computer, so notes never leave it.
    pub local: bool,
}

fn endpoint_is_local(endpoint: Option<&str>) -> bool {
    let Some(endpoint) = endpoint.map(str::trim).filter(|e| !e.is_empty()) else {
        return true; // Ollama's default is localhost
    };
    let host = endpoint
        .split("://")
        .nth(1)
        .unwrap_or(endpoint)
        .split(['/', '?'])
        .next()
        .unwrap_or("");
    let host = host.rsplit_once('@').map(|(_, h)| h).unwrap_or(host);
    let host = if host.starts_with('[') {
        host.split(']').next().unwrap_or("").trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or("")
    };
    matches!(host, "localhost" | "127.0.0.1" | "::1") || host.ends_with(".localhost")
}

/// Where the summary model runs. Used to warn before notes go to a cloud provider.
pub async fn summary_model_location(pool: &sqlx::SqlitePool) -> Result<ModelLocation, String> {
    let setting = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("Couldn't read your model settings: {}", e))?
        .ok_or_else(|| "Pick a summary model in Settings first.".to_string())?;
    let provider = LLMProvider::from_str(&setting.provider)?;
    let local = match provider {
        LLMProvider::BuiltInAI => true,
        LLMProvider::Ollama => endpoint_is_local(setting.ollama_endpoint.as_deref()),
        LLMProvider::CustomOpenAI => {
            let config = SettingsRepository::get_custom_openai_config(pool).await.ok().flatten();
            config.map(|c| endpoint_is_local(Some(&c.endpoint))).unwrap_or(false)
        }
        _ => false,
    };
    Ok(ModelLocation { provider: setting.provider, model: setting.model, local })
}

#[tauri::command]
pub async fn assistant_model_location(state: tauri::State<'_, AppState>) -> Result<ModelLocation, String> {
    summary_model_location(state.db_manager.pool()).await
}

/// Shared by Ask, the agents and dictation cleanup. `timeout` cuts slow local models short.
pub async fn complete_with_summary_model<R: Runtime>(
    app: &AppHandle<R>,
    pool: &sqlx::SqlitePool,
    system: &str,
    prompt: &str,
    timeout: Option<Duration>,
) -> Result<AssistantReply, String> {
    complete_with_summary_model_where(app, pool, system, prompt, timeout, true).await
}

/// With `allow_cloud` false, Minuet Cloud is swapped for the built-in model on this computer, so Ask, agents and
/// dictation stay local unless the user allowed cloud AI for them.
pub async fn complete_with_summary_model_where<R: Runtime>(
    app: &AppHandle<R>,
    pool: &sqlx::SqlitePool,
    system: &str,
    prompt: &str,
    timeout: Option<Duration>,
    allow_cloud: bool,
) -> Result<AssistantReply, String> {
    let mut setting = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("Couldn't read your model settings: {}", e))?
        .ok_or_else(|| "Pick a summary model in Settings first.".to_string())?;
    let mut provider = LLMProvider::from_str(&setting.provider)?;
    if provider == LLMProvider::MinuetCloud && !allow_cloud {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let model = crate::summary::minuet_cloud::builtin_fallback_model(&dir)
            .ok_or_else(|| "Download a built-in model in Settings > Summary, or allow cloud AI in Settings > Privacy.".to_string())?;
        provider = LLMProvider::BuiltInAI;
        setting.provider = "builtin-ai".to_string();
        setting.model = model;
    }

    let mut model_name = setting.model.clone();
    let mut api_key = String::new();
    let mut ollama_endpoint: Option<String> = None;
    let mut custom_endpoint: Option<String> = None;
    let mut max_tokens: Option<u32> = None;
    let mut temperature: Option<f32> = None;
    let mut top_p: Option<f32> = None;

    if provider == LLMProvider::Ollama {
        ollama_endpoint = setting.ollama_endpoint.clone();
    } else if provider == LLMProvider::CustomOpenAI {
        let config = SettingsRepository::get_custom_openai_config(pool)
            .await
            .map_err(|e| format!("Couldn't read the custom model settings: {}", e))?
            .ok_or_else(|| "Finish the custom model setup in Settings first.".to_string())?;
        custom_endpoint = Some(config.endpoint);
        api_key = config.api_key.unwrap_or_default();
        model_name = config.model;
        max_tokens = config.max_tokens.map(|t| t as u32);
        temperature = config.temperature;
        top_p = config.top_p;
    } else if provider != LLMProvider::BuiltInAI && provider != LLMProvider::MinuetCloud {
        api_key = SettingsRepository::get_api_key(pool, &setting.provider)
            .await
            .map_err(|e| format!("Couldn't read the API key: {}", e))?
            .filter(|key| !key.is_empty())
            .ok_or_else(|| format!("Add your {} API key in Settings first.", setting.provider))?;
    }

    let app_data_dir = app.path().app_data_dir().ok();
    let client = reqwest::Client::new();
    let prompt = truncate_chars(prompt, MAX_PROMPT_CHARS);
    let call = generate_summary(
        &client,
        &provider,
        &model_name,
        &api_key,
        system,
        &prompt,
        ollama_endpoint.as_deref(),
        custom_endpoint.as_deref(),
        max_tokens,
        temperature,
        top_p,
        app_data_dir.as_ref(),
        None,
    );
    let completion = match timeout {
        Some(limit) => tokio::time::timeout(limit, call)
            .await
            .map_err(|_| "The model took too long to answer.".to_string())??,
        None => call.await?,
    };
    Ok(AssistantReply {
        text: clean_llm_markdown_detailed(&completion.content).markdown,
        provider: setting.provider,
        model: model_name,
    })
}

/// Deletes transcripts (not notes or summaries) of meetings older than the retention period.
#[tauri::command]
pub async fn assistant_purge_transcripts<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    older_than_days: u32,
) -> Result<u64, String> {
    if older_than_days == 0 {
        return Ok(0);
    }
    let cutoff = chrono::Utc::now() - chrono::Duration::days(older_than_days as i64);
    let pool = state.db_manager.pool();
    let removed = sqlx::query("DELETE FROM transcripts WHERE meeting_id IN (SELECT id FROM meetings WHERE created_at < ?)")
        .bind(cutoff)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't delete old transcripts: {}", e))?
        .rows_affected();
    let chunks = sqlx::query("DELETE FROM transcript_chunks WHERE meeting_id IN (SELECT id FROM meetings WHERE created_at < ?)")
        .bind(cutoff)
        .execute(pool)
        .await
        .map(|r| r.rows_affected())
        .unwrap_or(0);
    if removed + chunks > 0 {
        crate::assistant::audit::record(
            &app,
            "transcripts_auto_deleted",
            &format!("{} transcript lines from meetings older than {} days", removed, older_than_days),
        );
    }
    Ok(removed)
}

/// Deletes one line of a meeting's transcript (something said that shouldn't be kept), including the copy the
/// notes step stored. The notes are not changed here; the meeting page offers to rewrite them without it.
#[tauri::command]
pub async fn transcript_delete_line<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    transcript_id: String,
) -> Result<(), String> {
    let pool = state.db_manager.pool();
    let text: Option<String> = sqlx::query_scalar("SELECT transcript FROM transcripts WHERE id = ? AND meeting_id = ?")
        .bind(&transcript_id)
        .bind(&meeting_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("Couldn't find that line: {}", e))?;
    let Some(text) = text else { return Err("That line is no longer in the transcript.".to_string()) };
    sqlx::query("DELETE FROM transcripts WHERE id = ? AND meeting_id = ?")
        .bind(&transcript_id)
        .bind(&meeting_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't delete that line: {}", e))?;
    if text.trim().chars().count() >= 3 {
        let _ = sqlx::query("UPDATE transcript_chunks SET transcript_text = REPLACE(transcript_text, ?, '') WHERE meeting_id = ?")
            .bind(text.trim())
            .bind(&meeting_id)
            .execute(pool)
            .await;
    }
    crate::assistant::audit::record(&app, "transcript_line_deleted", &format!("1 transcript line from meeting {}", meeting_id));
    Ok(())
}

/// License texts shown under About > Open-source licenses. Bundled at build time so the app works offline.
#[tauri::command]
pub fn app_licenses() -> String {
    format!(
        "{}\n\n{}",
        include_str!("../../../../LICENSE.md"),
        include_str!("../../../../THIRD_PARTY_NOTICES.md")
    )
}

#[derive(Serialize)]
pub struct MeetingListItem {
    pub id: String,
    pub title: String,
    /// RFC 3339, UTC.
    pub started_at: String,
}

/// Every meeting, newest first, with its start time (the sidebar list has no dates).
#[tauri::command]
pub async fn assistant_list_meetings(state: tauri::State<'_, AppState>) -> Result<Vec<MeetingListItem>, String> {
    let meetings = MeetingsRepository::get_meetings(state.db_manager.pool())
        .await
        .map_err(|e| e.to_string())?;
    Ok(meetings
        .into_iter()
        .map(|m| MeetingListItem { id: m.id, title: m.title, started_at: m.created_at.0.to_rfc3339() })
        .collect())
}

/// One meeting with its summary, the user's own notes and the transcript, for Ask and the agents.
#[tauri::command]
pub async fn assistant_load_meeting(
    state: tauri::State<'_, AppState>,
    meeting_id: String,
) -> Result<Option<MeetingExport>, String> {
    load_meeting(state.db_manager.pool(), &meeting_id).await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct FetchRequest {
    pub url: String,
    pub method: Option<String>,
    pub bearer: Option<String>,
    pub body: Option<String>,
    /// Seconds to wait (default 30, at most 90). The Calla feed asks for more: it can start slowly.
    pub timeout_secs: Option<u64>,
}

#[derive(Serialize)]
pub struct FetchResponse {
    pub status: u16,
    pub body: String,
}

/// HTTPS only. Used for the Calla calendar feed and connect flow, and for iCal links.
#[tauri::command]
pub async fn assistant_fetch(request: FetchRequest) -> Result<FetchResponse, String> {
    let url = reqwest::Url::parse(request.url.trim()).map_err(|_| "That link isn't a valid web address.".to_string())?;
    if url.scheme() != "https" {
        return Err("Only https links are supported.".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(request.timeout_secs.unwrap_or(30).clamp(5, 90)))
        .user_agent("Minuet")
        .build()
        .map_err(|e| e.to_string())?;
    let method = request.method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let mut builder = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url),
        _ => return Err("Unsupported request.".to_string()),
    };
    if let Some(token) = request.bearer.filter(|t| !t.is_empty()) {
        builder = builder.bearer_auth(token);
    }
    if let Some(body) = request.body {
        builder = builder.header("Content-Type", "application/json").body(body);
    }
    let response = builder.send().await.map_err(|e| format!("Couldn't reach the server: {}", e))?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|e| format!("The download failed: {}", e))?;
    if bytes.len() > MAX_FETCH_BYTES {
        return Err("That calendar is too large to load.".to_string());
    }
    Ok(FetchResponse { status, body: String::from_utf8_lossy(&bytes).into_owned() })
}

#[cfg(test)]
mod tests {
    use super::{endpoint_is_local, truncate_chars};

    #[test]
    fn tells_local_from_cloud_endpoints() {
        assert!(endpoint_is_local(None));
        assert!(endpoint_is_local(Some("http://localhost:11434")));
        assert!(endpoint_is_local(Some("http://127.0.0.1:8080/v1")));
        assert!(endpoint_is_local(Some("http://[::1]:8080")));
        assert!(!endpoint_is_local(Some("https://api.openai.com/v1")));
        assert!(!endpoint_is_local(Some("https://localhost.evil.com/v1")));
    }

    #[test]
    fn truncates_on_character_boundaries() {
        assert_eq!(truncate_chars("héllo", 2), "hé");
        assert_eq!(truncate_chars("abc", 10), "abc");
    }
}
