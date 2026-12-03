//! "Written in 1 min 42 s on the graphics card": how long a meeting's notes took and what made them, shown
//! under the notes so slow machines are easy to spot.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use crate::database::repositories::summary::SummaryProcessesRepository;
use crate::summary::summary_engine::{engine_choice, models, sidecar::SidecarManager};

/// What made the notes: where they ran ("graphics card", "processor", "Apple GPU", a cloud service) and the model.
pub fn describe(provider: &str, model: &str, app_data_dir: Option<&Path>) -> Value {
    let lower = provider.to_lowercase();
    let builtin = matches!(lower.as_str(), "builtin-ai" | "local-llama" | "localllama");
    let (engine, chip) = if builtin {
        if cfg!(target_os = "macos") {
            ("apple_gpu".to_string(), None)
        } else {
            match (app_data_dir, SidecarManager::resolve_helper_binary()) {
                (Some(dir), Ok(cpu_helper)) => match engine_choice::choose(dir, &cpu_helper).1 {
                    engine_choice::Engine::Gpu => ("gpu".to_string(), engine_choice::load(dir).gpu_name),
                    engine_choice::Engine::Cpu => ("cpu".to_string(), None),
                },
                _ => ("cpu".to_string(), None),
            }
        }
    } else if lower == "ollama" {
        ("ollama".to_string(), None)
    } else {
        ("cloud".to_string(), None)
    };
    let model_label = if builtin {
        models::get_model_by_name(model).map(|m| m.display_name).unwrap_or_else(|| model.to_string())
    } else {
        model.to_string()
    };
    json!({ "engine": engine, "chip": chip, "provider": provider, "model": model_label })
}

#[derive(Serialize)]
pub struct SummaryRun {
    pub seconds: f64,
    pub parts: i64,
    /// "gpu" | "cpu" | "apple_gpu" | "ollama" | "cloud" | null for notes made before this was recorded.
    pub engine: Option<String>,
    pub chip: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub finished_at: Option<String>,
}

#[tauri::command]
pub async fn summary_run_info(state: tauri::State<'_, crate::state::AppState>, meeting_id: String) -> Result<Option<SummaryRun>, String> {
    let Some((seconds, parts, metadata, finished_at)) = SummaryProcessesRepository::run_info(state.db_manager.pool(), &meeting_id)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if seconds <= 0.0 {
        return Ok(None);
    }
    let meta: Value = metadata.as_deref().and_then(|m| serde_json::from_str(m).ok()).unwrap_or(Value::Null);
    let text = |key: &str| meta.get(key).and_then(|v| v.as_str()).map(str::to_string);
    Ok(Some(SummaryRun {
        seconds,
        parts,
        engine: text("engine"),
        chip: text("chip"),
        provider: text("provider"),
        model: text("model"),
        finished_at,
    }))
}

#[derive(Serialize)]
pub struct BuildInfo {
    pub commit: &'static str,
    /// Seconds since 1970 (UTC) when this copy was built.
    pub built_at: u64,
}

/// Which build this is, for Settings > About.
#[tauri::command]
pub fn app_build_info() -> BuildInfo {
    BuildInfo {
        commit: env!("MINUET_BUILD_COMMIT"),
        built_at: env!("MINUET_BUILD_TIME").parse().unwrap_or(0),
    }
}

/// Agents wait while a meeting is recording or its notes are being written, so the notes always go first.
#[tauri::command]
pub async fn summary_engine_busy() -> Result<bool, String> {
    Ok(crate::summary::service::SummaryService::any_running() || crate::audio::recording_commands::is_recording_now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_and_ollama_are_named_without_touching_the_engine() {
        assert_eq!(describe("claude", "claude-sonnet", None)["engine"], "cloud");
        assert_eq!(describe("ollama", "llama3", None)["engine"], "ollama");
        assert_eq!(describe("claude", "claude-sonnet", None)["model"], "claude-sonnet");
    }

    #[test]
    fn builtin_model_uses_its_display_name() {
        let info = describe("builtin-ai", "qwen3.5:2b", None);
        assert_eq!(info["model"], "Qwen 3.5 2B (Balanced)");
    }
}
