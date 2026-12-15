// High-level client API for built-in AI summary generation
// Provides simple interface for generating text using the sidecar

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::sync::RwLock;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::engine_choice::{self, Engine, EngineSettings};
use super::models;
use super::sidecar::SidecarManager;

// ============================================================================
// Request/Response Types
// ============================================================================

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Request {
    Generate {
        prompt: String,
        max_tokens: Option<i32>,
        context_size: Option<u32>,
        model_path: Option<String>,
        // Sampling parameters
        temperature: Option<f32>,
        top_k: Option<i32>,
        top_p: Option<f32>,
        presence_penalty: Option<f32>,
        frequency_penalty: Option<f32>,
        repeat_penalty: Option<f32>,
        penalty_last_n: Option<i32>,
        stop_tokens: Option<Vec<String>>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Response {
    Response { text: String, error: Option<String> },
    Devices { gpus: Vec<GpuInfo> },
    Error { message: String },
}

#[derive(Debug, Clone, Deserialize)]
struct GpuInfo {
    name: String,
    #[allow(dead_code)]
    memory_gb: f32,
    #[allow(dead_code)]
    integrated: bool,
}

// ============================================================================
// Global Sidecar Manager
// ============================================================================

lazy_static::lazy_static! {
    static ref SIDECAR_MANAGER: Arc<Mutex<Option<Arc<SidecarManager>>>> = Arc::new(Mutex::new(None));
}

// Model path cache to avoid repeated filesystem I/O and model lookups
static MODEL_PATH_CACHE: Lazy<RwLock<HashMap<String, PathBuf>>> = Lazy::new(|| {
    RwLock::new(HashMap::new())
});

/// Initialize the global sidecar manager
pub async fn init_sidecar_manager(app_data_dir: PathBuf) -> Result<()> {
    let manager = SidecarManager::new(app_data_dir)?;
    let mut global_manager = SIDECAR_MANAGER.lock().await;
    *global_manager = Some(Arc::new(manager));
    Ok(())
}

/// Get the global sidecar manager
async fn get_sidecar_manager() -> Result<Arc<SidecarManager>> {
    let global_manager = SIDECAR_MANAGER.lock().await;
    global_manager
        .clone()
        .ok_or_else(|| anyhow!("Sidecar manager not initialized. Call init_sidecar_manager first."))
}

/// Get cached model path with read-through caching to avoid repeated filesystem I/O
fn get_cached_model_path(app_data_dir: &PathBuf, model_name: &str) -> Result<PathBuf> {
    // Try read lock first (fast path for cache hits)
    {
        let cache = MODEL_PATH_CACHE.read().unwrap();
        if let Some(path) = cache.get(model_name) {
            // Verify file still exists before returning cached path
            if path.exists() {
                return Ok(path.clone());
            }
        }
    }

    // Cache miss or file deleted - acquire write lock and update cache
    let mut cache = MODEL_PATH_CACHE.write().unwrap();

    // Double-check after acquiring write lock (another thread may have updated it)
    if let Some(path) = cache.get(model_name) {
        if path.exists() {
            return Ok(path.clone());
        }
    }

    // Resolve model path (involves model lookup + filesystem operations)
    let model_path = models::get_model_path(app_data_dir, model_name)?;

    if !model_path.exists() {
        return Err(anyhow!(
            "Model file not found: {}. Please download the model '{}' first.",
            model_path.display(),
            model_name
        ));
    }

    // Cache the validated path
    cache.insert(model_name.to_string(), model_path.clone());
    Ok(model_path)
}

// ============================================================================
// Public API
// ============================================================================

/// Generate text using built-in AI
///
/// # Arguments
/// * `app_data_dir` - Application data directory (for model resolution)
/// * `model_name` - Model name (e.g., "gemma3:1b")
/// * `system_prompt` - System instructions for the model
/// * `user_prompt` - User message/task
/// * `cancellation_token` - Optional token for cancellation
///
/// # Returns
/// Generated text
pub async fn generate_with_builtin(
    app_data_dir: &PathBuf,
    model_name: &str,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: Option<u32>,
    cancellation_token: Option<&CancellationToken>,
) -> Result<String> {
    let max_tokens = max_tokens
        .map(|m| (m as i32).clamp(64, models::DEFAULT_MAX_TOKENS))
        .unwrap_or(models::DEFAULT_MAX_TOKENS);
    // Check cancellation at start
    if let Some(token) = cancellation_token {
        if token.is_cancelled() {
            return Err(anyhow!("Generation cancelled before starting"));
        }
    }

    log::info!("Built-in AI generation request");
    log::info!("Model: {}", model_name);

    // Get model definition
    let model_def = models::get_model_by_name(model_name)
        .ok_or_else(|| anyhow!("Unknown model: {}", model_name))?;

    // Resolve model path with caching (avoids repeated filesystem I/O)
    let model_path = get_cached_model_path(app_data_dir, model_name)?;

    // Apply model-specific chat template
    let formatted_prompt =
        models::format_prompt(&model_def.template, system_prompt, user_prompt)?;

    // First summary in automatic mode: time the graphics card against the processor once (on a notes model,
    // not the tiny dictation formatting model, which would time the wrong thing and hold up a dictation).
    let is_notes_model = model_name != crate::dictation::format_model::MODEL_NAME;
    if let (true, Ok(cpu_helper)) = (is_notes_model, SidecarManager::resolve_helper_binary()) {
        if engine_choice::needs_test(app_data_dir, &cpu_helper) {
            let _test_lock = SPEED_TEST_LOCK.lock().await;
            if engine_choice::needs_test(app_data_dir, &cpu_helper) {
                if let Err(e) = run_speed_test(app_data_dir, &model_def, &model_path).await {
                    log::warn!("Summary engine speed test failed: {e}");
                }
                reset_sidecar_manager().await;
            }
        }
    }

    let manager = current_sidecar_manager(app_data_dir).await?;
    let first = generate_on(&manager, &model_def, &model_path, &formatted_prompt, max_tokens, cancellation_token).await;
    match first {
        Err(e)
            if manager.engine() == Engine::Gpu
                && !cancellation_token.map(|t| t.is_cancelled()).unwrap_or(false)
                && (engine_choice::is_engine_failure(&e.to_string()) || e.to_string().contains("timed out")) =>
        {
            log::warn!("Graphics card engine failed ({e}); retrying on the processor");
            engine_choice::record_gpu_failure(app_data_dir, &e.to_string());
            reset_sidecar_manager().await;
            let manager = current_sidecar_manager(app_data_dir).await?;
            generate_on(&manager, &model_def, &model_path, &formatted_prompt, max_tokens, cancellation_token).await
        }
        other => other,
    }
}

static SPEED_TEST_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

/// The shared manager, created on first use with the copy picked in Settings.
async fn current_sidecar_manager(app_data_dir: &PathBuf) -> Result<Arc<SidecarManager>> {
    let mut global_manager = SIDECAR_MANAGER.lock().await;
    if global_manager.is_none() {
        log::info!("Initializing sidecar manager");
        let new_manager = SidecarManager::new(app_data_dir.clone())?;
        *global_manager = Some(Arc::new(new_manager));
    }
    Ok(global_manager.clone().unwrap())
}

/// Stop the running copy so the next request starts the newly picked one.
pub async fn reset_sidecar_manager() {
    let old = SIDECAR_MANAGER.lock().await.take();
    if let Some(manager) = old {
        tokio::spawn(async move {
            if let Err(e) = manager.shutdown_gracefully().await {
                log::error!("Error stopping the summary engine: {}", e);
            }
        });
    }
}

fn generate_request(
    model_def: &models::ModelDef,
    model_path: &PathBuf,
    prompt: String,
    max_tokens: i32,
) -> Request {
    let sampling = model_def.sampling.sanitize_for_llama_helper();
    Request::Generate {
        prompt,
        max_tokens: Some(max_tokens),
        context_size: Some(model_def.context_size),
        model_path: Some(model_path.to_string_lossy().to_string()),
        temperature: Some(sampling.temperature),
        top_k: Some(sampling.top_k),
        top_p: Some(sampling.top_p),
        presence_penalty: Some(sampling.presence_penalty),
        frequency_penalty: Some(sampling.frequency_penalty),
        repeat_penalty: Some(sampling.repeat_penalty),
        penalty_last_n: Some(sampling.penalty_last_n),
        stop_tokens: Some(sampling.stop_tokens),
    }
}

fn parse_generate_response(response_json: &str) -> Result<String> {
    let response: Response = serde_json::from_str(response_json)
        .with_context(|| format!("Failed to parse response: {}", response_json))?;
    match response {
        Response::Response { text, error } => {
            if let Some(err_msg) = error {
                Err(anyhow!("Generation failed: {}", err_msg))
            } else {
                Ok(text)
            }
        }
        Response::Devices { .. } => Err(anyhow!("Unexpected devices reply from the summary engine")),
        Response::Error { message } => Err(anyhow!("Sidecar error: {}", message)),
    }
}

async fn generate_on(
    manager: &Arc<SidecarManager>,
    model_def: &models::ModelDef,
    model_path: &PathBuf,
    formatted_prompt: &str,
    max_tokens: i32,
    cancellation_token: Option<&CancellationToken>,
) -> Result<String> {
    // Ensure sidecar is running with this model
    manager.ensure_running(model_path.clone()).await?;

    // Check cancellation after sidecar startup
    if let Some(token) = cancellation_token {
        if token.is_cancelled() {
            return Err(anyhow!("Generation cancelled during sidecar startup"));
        }
    }

    let request = generate_request(
        model_def,
        model_path,
        formatted_prompt.to_string(),
        max_tokens,
    );
    let request_json = serde_json::to_string(&request)?;

    // Send request with timeout
    let timeout = Duration::from_secs(models::GENERATION_TIMEOUT_SECS);

    log::info!("Sending generation request to sidecar ({:?})", manager.engine());

    // Race between send_request and cancellation token
    let response_json = if let Some(token) = cancellation_token {
        tokio::select! {
            result = manager.send_request(request_json, timeout) => {
                result?
            }
            _ = token.cancelled() => {
                log::warn!("Generation cancelled by user, shutting down sidecar");
                // Shutdown sidecar to stop generation immediately
                if let Err(e) = manager.shutdown().await {
                    log::error!("Failed to shutdown sidecar during cancellation: {}", e);
                }
                return Err(anyhow!("Generation cancelled by user"));
            }
        }
    } else {
        manager.send_request(request_json, timeout).await?
    };

    // Check cancellation before parsing response
    if let Some(token) = cancellation_token {
        if token.is_cancelled() {
            return Err(anyhow!("Generation cancelled"));
        }
    }

    let text = parse_generate_response(&response_json)?;
    log::info!("Generation completed: {} chars", text.len());
    Ok(text)
}

// ============================================================================
// Graphics card vs processor speed test
// ============================================================================

/// About 300 words of meeting talk, sent three times over (about 1,200 tokens): reading a transcript is most of
/// the work in real notes, and a slow graphics chip only shows its weakness on a prompt of realistic length.
const SPEED_TEST_TRANSCRIPT: &str = "[00:00] Me: Thanks for making time. I wanted to go over the pilot timeline and the budget before Friday.\n\
[00:09] Them: Sure. On our side the data team can start the integration on the fourteenth, and we need the sandbox keys by the tenth.\n\
[00:21] Me: That works. I'll send the keys tomorrow along with the security questionnaire your procurement team asked for.\n\
[00:30] Them: Great. Budget is the other thing. We approved twelve thousand for the first quarter, with an option to extend to the full year if the pilot hits the targets.\n\
[00:44] Me: What targets are you thinking about?\n\
[00:47] Them: Mainly time saved per study coordinator. If we see at least five hours a week saved, finance will sign off on the extension.\n\
[00:58] Me: We can track that from week one. I'll set up a short weekly report with hours saved and open issues.\n\
[01:07] Them: Perfect. One more thing, Priya is out the week of the twenty-first, so any training needs to happen before then or after the first of the month.\n\
[01:18] Me: Let's do training on the seventeenth then. I'll send an invite to Priya and Marcus.\n\
[01:24] Them: Sounds good. Marcus will own the rollout on our side and he will be the one approving accounts.\n\
[01:31] Me: Got it. So next steps: keys and questionnaire from me tomorrow, training on the seventeenth, weekly report starting week one.\n\
[01:40] Them: Yes, and we will confirm the extension decision after the first monthly review.";

async fn timed_run(
    helper: PathBuf,
    engine: Engine,
    model_def: &models::ModelDef,
    model_path: &PathBuf,
) -> Result<(f32, Option<Vec<GpuInfo>>)> {
    let manager = Arc::new(SidecarManager::with_binary(helper, engine));
    let result = async {
        manager.ensure_running(model_path.clone()).await?;

        // The graphics copy lists the chips it can use; an empty list means it would run on the processor anyway.
        let mut gpus = None;
        if engine == Engine::Gpu {
            let reply = manager
                .send_request(serde_json::json!({"type": "devices"}).to_string(), Duration::from_secs(30))
                .await?;
            if let Ok(Response::Devices { gpus: list }) = serde_json::from_str::<Response>(&reply) {
                if list.is_empty() {
                    return Ok((f32::INFINITY, Some(list)));
                }
                gpus = Some(list);
            }
        }

        let prompt = models::format_prompt(
            &model_def.template,
            "You write short, factual meeting notes.",
            &format!("List the three next steps from this meeting as bullets.\n\n{}", SPEED_TEST_TRANSCRIPT.repeat(3)),
        )?;
        // Warm-up: loads the model, which is not what we are timing.
        let warm = generate_request(model_def, model_path, prompt.clone(), 1);
        parse_generate_response(
            &manager
                .send_request(serde_json::to_string(&warm)?, Duration::from_secs(300))
                .await?,
        )?;
        let started = std::time::Instant::now();
        let timed = generate_request(model_def, model_path, prompt, 48);
        parse_generate_response(
            &manager
                .send_request(serde_json::to_string(&timed)?, Duration::from_secs(300))
                .await?,
        )?;
        Ok((started.elapsed().as_secs_f32(), gpus))
    }
    .await;
    let _ = manager.shutdown().await;
    result
}

/// Time both copies on the same short task and remember the faster one.
pub async fn run_speed_test(
    app_data_dir: &PathBuf,
    model_def: &models::ModelDef,
    model_path: &PathBuf,
) -> Result<EngineSettings> {
    let cpu_helper = SidecarManager::resolve_helper_binary()?;
    let mut settings = engine_choice::load(app_data_dir);
    settings.tested_at = Some(chrono::Utc::now().to_rfc3339());
    settings.test_version = engine_choice::TEST_VERSION;
    settings.gpu_secs = None;
    settings.cpu_secs = None;

    let Some(gpu_helper) = engine_choice::gpu_helper_for(app_data_dir, &cpu_helper) else {
        settings.auto_pick = Some(Engine::Cpu);
        settings.gpu_name = None;
        settings.note = Some("This copy of Minuet has no graphics card engine, so summaries run on the processor.".into());
        engine_choice::save(app_data_dir, &settings);
        return Ok(settings);
    };

    log::info!("Summary engine speed test: graphics card");
    let gpu = timed_run(gpu_helper, Engine::Gpu, model_def, model_path).await;
    let (gpu_secs, gpus) = match gpu {
        Ok((secs, gpus)) => (secs, gpus.unwrap_or_default()),
        Err(e) => {
            log::warn!("Graphics card engine failed the speed test: {e}");
            settings.auto_pick = Some(Engine::Cpu);
            settings.gpu_name = None;
            settings.note = Some(
                "Minuet's graphics card engine couldn't start on this PC (updating the graphics driver can fix this), so summaries run on the processor."
                    .into(),
            );
            engine_choice::save(app_data_dir, &settings);
            return Ok(settings);
        }
    };
    settings.gpu_name = gpus.first().map(|g| g.name.clone());
    if !gpu_secs.is_finite() {
        settings.auto_pick = Some(Engine::Cpu);
        settings.note = Some("No graphics chip Minuet can use was found, so summaries run on the processor.".into());
        engine_choice::save(app_data_dir, &settings);
        return Ok(settings);
    }

    log::info!("Summary engine speed test: processor");
    let cpu_secs = match timed_run(cpu_helper, Engine::Cpu, model_def, model_path).await {
        Ok((secs, _)) => secs,
        Err(e) => {
            log::warn!("Processor engine failed the speed test: {e}");
            f32::INFINITY
        }
    };
    let pick = engine_choice::pick_from_times(gpu_secs, cpu_secs);
    settings.gpu_secs = Some(gpu_secs);
    settings.cpu_secs = cpu_secs.is_finite().then_some(cpu_secs);
    settings.auto_pick = Some(pick);
    settings.note = Some(match pick {
        Engine::Gpu if cpu_secs.is_finite() => format!(
            "The graphics card was {:.1}x faster in a short test, so summaries run there.",
            cpu_secs / gpu_secs
        ),
        Engine::Gpu => "The graphics card handled the test, so summaries run there.".to_string(),
        Engine::Cpu => "The processor was as fast as the graphics card in a short test, so summaries run on the processor.".to_string(),
    });
    log::info!("Summary engine speed test: gpu {gpu_secs:.1}s, cpu {cpu_secs:.1}s, picked {pick:?}");
    engine_choice::save(app_data_dir, &settings);
    Ok(settings)
}

/// Shutdown the global sidecar (graceful cleanup)
/// Detaches the current manager and spawns a background task to drain active requests
pub async fn shutdown_sidecar_gracefully() -> Result<()> {
    let manager_opt = {
        let mut global_manager = SIDECAR_MANAGER.lock().await;
        global_manager.take()
    };

    if let Some(manager) = manager_opt {
        log::info!("Detaching sidecar manager for graceful shutdown");

        // Spawn background task to wait for active requests and then kill
        tokio::spawn(async move {
            if let Err(e) = manager.shutdown_gracefully().await {
                log::error!("Error during graceful shutdown: {}", e);
            }
        });
    }

    Ok(())
}

/// Force shutdown the global sidecar (for app exit)
/// Directly kills the process without waiting for active requests to complete.
/// This is synchronous and blocks until the sidecar is terminated.
pub async fn force_shutdown_sidecar() -> Result<()> {
    let manager_opt = {
        let mut global_manager = SIDECAR_MANAGER.lock().await;
        global_manager.take()
    };

    if let Some(manager) = manager_opt {
        log::info!("Force shutting down sidecar for app exit");
        // Call shutdown() directly - sends shutdown command and force kills after 3s
        manager.shutdown().await?;
    }

    Ok(())
}

/// Check if sidecar is healthy
pub async fn is_sidecar_healthy() -> bool {
    if let Ok(manager) = get_sidecar_manager().await {
        manager.is_healthy()
    } else {
        false
    }
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_request_serialization() {
        let request = Request::Generate {
            prompt: "test prompt".to_string(),
            max_tokens: Some(512),
            context_size: Some(2048),
            model_path: Some("/path/to/model.gguf".to_string()),
            temperature: Some(1.0),
            top_k: Some(64),
            top_p: Some(0.95),
            presence_penalty: Some(0.3),
            frequency_penalty: Some(0.0),
            repeat_penalty: Some(1.05),
            penalty_last_n: Some(256),
            stop_tokens: Some(vec!["<end_of_turn>".to_string()]),
        };

        let json = serde_json::to_string(&request).unwrap();
        assert!(json.contains("\"type\":\"generate\""));
        assert!(json.contains("\"prompt\":\"test prompt\""));
        assert!(json.contains("\"max_tokens\":512"));
        assert!(json.contains("\"temperature\":1.0"));
        assert!(json.contains("\"presence_penalty\":0.3"));
        assert!(json.contains("\"frequency_penalty\":0.0"));
        assert!(json.contains("\"repeat_penalty\":1.05"));
        assert!(json.contains("\"penalty_last_n\":256"));
    }

    #[test]
    fn test_response_deserialization() {
        let json = r#"{"type":"response","text":"generated text","error":null}"#;
        let response: Response = serde_json::from_str(json).unwrap();

        match response {
            Response::Response { text, error } => {
                assert_eq!(text, "generated text");
                assert!(error.is_none());
            }
            _ => panic!("Wrong response type"),
        }
    }

    #[test]
    fn test_error_response_deserialization() {
        let json = r#"{"type":"error","message":"something went wrong"}"#;
        let response: Response = serde_json::from_str(json).unwrap();

        match response {
            Response::Error { message } => {
                assert_eq!(message, "something went wrong");
            }
            _ => panic!("Wrong response type"),
        }
    }
}
