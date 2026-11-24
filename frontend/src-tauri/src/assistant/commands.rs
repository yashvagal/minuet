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
) -> Result<AssistantReply, String> {
    let pool = state.db_manager.pool().clone();
    let setting = SettingsRepository::get_model_config(&pool)
        .await
        .map_err(|e| format!("Couldn't read your model settings: {}", e))?
        .ok_or_else(|| "Pick a summary model in Settings first.".to_string())?;
    let provider = LLMProvider::from_str(&setting.provider)?;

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
        let config = SettingsRepository::get_custom_openai_config(&pool)
            .await
            .map_err(|e| format!("Couldn't read the custom model settings: {}", e))?
            .ok_or_else(|| "Finish the custom model setup in Settings first.".to_string())?;
        custom_endpoint = Some(config.endpoint);
        api_key = config.api_key.unwrap_or_default();
        model_name = config.model;
        max_tokens = config.max_tokens.map(|t| t as u32);
        temperature = config.temperature;
        top_p = config.top_p;
    } else if provider != LLMProvider::BuiltInAI {
        api_key = SettingsRepository::get_api_key(&pool, &setting.provider)
            .await
            .map_err(|e| format!("Couldn't read the API key: {}", e))?
            .filter(|key| !key.is_empty())
            .ok_or_else(|| format!("Add your {} API key in Settings first.", setting.provider))?;
    }

    let app_data_dir = app.path().app_data_dir().ok();
    let client = reqwest::Client::new();
    let prompt = truncate_chars(&prompt, MAX_PROMPT_CHARS);
    let completion = generate_summary(
        &client,
        &provider,
        &model_name,
        &api_key,
        &system,
        &prompt,
        ollama_endpoint.as_deref(),
        custom_endpoint.as_deref(),
        max_tokens,
        temperature,
        top_p,
        app_data_dir.as_ref(),
        None,
    )
    .await?;
    Ok(AssistantReply {
        text: clean_llm_markdown_detailed(&completion.content).markdown,
        provider: setting.provider,
        model: model_name,
    })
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
        .timeout(Duration::from_secs(30))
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
    use super::truncate_chars;

    #[test]
    fn truncates_on_character_boundaries() {
        assert_eq!(truncate_chars("héllo", 2), "hé");
        assert_eq!(truncate_chars("abc", 10), "abc");
    }
}
