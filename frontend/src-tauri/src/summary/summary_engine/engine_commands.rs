// Settings > Summaries: where the built-in AI runs (automatic, graphics card or processor).

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::client::{reset_sidecar_manager, run_speed_test};
use super::engine_choice::{self, Engine, Mode};
use super::models;
use super::sidecar::SidecarManager;

#[derive(Serialize)]
pub struct EngineStatus {
    pub mode: Mode,
    /// Where the next summary will run.
    pub active: Engine,
    /// This install has the graphics card engine, or can download it.
    pub gpu_available: bool,
    /// The graphics card engine is downloading now.
    pub gpu_downloading: bool,
    /// Automatic mode has not tested yet (it will on the next summary).
    pub pending_test: bool,
    pub gpu_name: Option<String>,
    pub gpu_secs: Option<f32>,
    pub cpu_secs: Option<f32>,
    pub note: Option<String>,
    pub tested_at: Option<String>,
    /// The speed test showed local notes are slow here.
    pub slow: bool,
    pub fast_model: String,
    pub fast_model_ready: bool,
}

fn status_for(app_data_dir: &std::path::Path) -> Result<EngineStatus, String> {
    let cpu_helper = SidecarManager::resolve_helper_binary().map_err(|e| e.to_string())?;
    let settings = engine_choice::load(app_data_dir);
    let (_, active) = engine_choice::choose(app_data_dir, &cpu_helper);
    Ok(EngineStatus {
        mode: settings.mode,
        active,
        gpu_available: engine_choice::gpu_helper_for(app_data_dir, &cpu_helper).is_some() || super::gpu_download::available(),
        gpu_downloading: super::gpu_download::is_downloading(),
        pending_test: engine_choice::needs_test(app_data_dir, &cpu_helper),
        gpu_name: settings.gpu_name,
        gpu_secs: settings.gpu_secs,
        cpu_secs: settings.cpu_secs,
        note: settings.note,
        tested_at: settings.tested_at,
        slow: engine_choice::slow_pc(app_data_dir),
        fast_model: engine_choice::FAST_MODEL.to_string(),
        fast_model_ready: engine_choice::fast_model_ready(app_data_dir),
    })
}

#[tauri::command]
pub async fn summary_engine_get<R: Runtime>(app: AppHandle<R>) -> Result<EngineStatus, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    status_for(&dir)
}

#[tauri::command]
pub async fn summary_engine_set<R: Runtime>(app: AppHandle<R>, mode: Mode) -> Result<EngineStatus, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut settings = engine_choice::load(&dir);
    settings.mode = mode;
    engine_choice::save(&dir, &settings);
    reset_sidecar_manager().await;
    if let Ok(cpu_helper) = SidecarManager::resolve_helper_binary() {
        engine_choice::fetch_gpu_helper_if_useful(&dir, &cpu_helper);
    }
    status_for(&dir)
}

/// Re-run the speed test now with the best downloaded summary model.
#[tauri::command]
pub async fn summary_engine_test<R: Runtime>(app: AppHandle<R>) -> Result<EngineStatus, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let model_def = models::get_available_models()
        .into_iter()
        .filter(|m| models::get_model_path(&dir, &m.name).map(|p| p.exists()).unwrap_or(false))
        .max_by_key(|m| super::commands::summary_model_priority(&m.name))
        .ok_or_else(|| "Download a summary model first (Settings > Summaries).".to_string())?;
    let model_path = models::get_model_path(&dir, &model_def.name).map_err(|e| e.to_string())?;
    let cpu_helper = SidecarManager::resolve_helper_binary().map_err(|e| e.to_string())?;
    if engine_choice::gpu_helper_for(&dir, &cpu_helper).is_none() && super::gpu_download::available() {
        super::gpu_download::download(&dir)
            .await
            .map_err(|e| format!("Couldn't get the graphics card engine: {e}"))?;
    }
    reset_sidecar_manager().await;
    run_speed_test(&dir, &model_def, &model_path)
        .await
        .map_err(|e| format!("The speed test didn't finish: {e}"))?;
    status_for(&dir)
}
