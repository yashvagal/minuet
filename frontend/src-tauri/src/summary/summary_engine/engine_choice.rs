// Picks where the built-in AI writes summaries: the graphics card or the processor.
//
// Windows has two copies of llama-helper: the processor copy in the installer (runs on every PC) and a
// graphics-card copy built with Vulkan, downloaded on first use (gpu_download.rs) or shipped next to the app. In automatic mode Minuet runs a short
// speed test the first time it writes a summary and keeps the faster copy. If the graphics copy can't start
// (no Vulkan driver) or crashes, Minuet switches to the processor and says why in Settings. People can also
// force either one.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::sync::RwLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Gpu,
    Cpu,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Auto,
    Gpu,
    Cpu,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EngineSettings {
    #[serde(default)]
    pub mode: Mode,
    /// What the speed test picked; None until it has run.
    #[serde(default)]
    pub auto_pick: Option<Engine>,
    #[serde(default)]
    pub gpu_name: Option<String>,
    #[serde(default)]
    pub gpu_secs: Option<f32>,
    #[serde(default)]
    pub cpu_secs: Option<f32>,
    /// One plain sentence on why the pick was made, shown in Settings.
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub tested_at: Option<String>,
    /// Which version of the speed test made the pick. A newer test (a longer, more realistic prompt) runs again.
    #[serde(default)]
    pub test_version: u32,
}

/// Version 2 times a realistic length of transcript, which is where a slow graphics chip falls behind.
pub const TEST_VERSION: u32 = 2;

/// Smaller model used for the notes on each section of a meeting when this PC is slow; the final write-up keeps
/// the chosen model.
pub const FAST_MODEL: &str = "gemma3:1b";
/// A speed test slower than this (about 1,200 tokens read and 48 written) means local notes take many minutes.
const SLOW_TEST_SECS: f32 = 60.0;

/// True when the speed test showed this PC is slow at local AI (never on a Mac, where Metal is fast).
pub fn slow_pc(app_data_dir: &Path) -> bool {
    if cfg!(target_os = "macos") {
        return false;
    }
    let s = load(app_data_dir);
    let best = match (s.cpu_secs, s.gpu_secs) {
        (Some(c), Some(g)) => Some(c.min(g)),
        (c, g) => c.or(g),
    };
    best.map(|secs| secs > SLOW_TEST_SECS).unwrap_or(false)
}

pub fn fast_model_ready(app_data_dir: &Path) -> bool {
    super::models::get_model_path(&app_data_dir.to_path_buf(), FAST_MODEL).map(|p| p.exists()).unwrap_or(false)
}

/// The model for section notes: the small fast one on a slow PC once it's downloaded, else the chosen model.
pub fn section_model(app_data_dir: &Path, chosen: &str) -> String {
    if chosen != FAST_MODEL && slow_pc(app_data_dir) && fast_model_ready(app_data_dir) {
        FAST_MODEL.to_string()
    } else {
        chosen.to_string()
    }
}

const FILE_NAME: &str = "summary-engine.json";

static SETTINGS: Lazy<RwLock<Option<(PathBuf, EngineSettings)>>> = Lazy::new(|| RwLock::new(None));

/// Set when the graphics copy failed during this run, so even a forced "graphics card" setting falls back
/// to the processor until Minuet restarts.
static GPU_FAILED_THIS_RUN: AtomicBool = AtomicBool::new(false);

fn file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(FILE_NAME)
}

pub fn load(app_data_dir: &Path) -> EngineSettings {
    if let Some((dir, settings)) = SETTINGS.read().unwrap().as_ref() {
        if dir == app_data_dir {
            return settings.clone();
        }
    }
    let settings: EngineSettings = std::fs::read_to_string(file_path(app_data_dir))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    *SETTINGS.write().unwrap() = Some((app_data_dir.to_path_buf(), settings.clone()));
    settings
}

pub fn save(app_data_dir: &Path, settings: &EngineSettings) {
    *SETTINGS.write().unwrap() = Some((app_data_dir.to_path_buf(), settings.clone()));
    let _ = std::fs::create_dir_all(app_data_dir);
    match serde_json::to_string_pretty(settings) {
        Ok(text) => {
            if let Err(e) = std::fs::write(file_path(app_data_dir), text) {
                log::warn!("Could not save the summary engine choice: {e}");
            }
        }
        Err(e) => log::warn!("Could not encode the summary engine choice: {e}"),
    }
}

/// The graphics-card copy: next to the processor copy (older installers, the Store package) or downloaded.
pub fn gpu_helper_for(app_data_dir: &Path, cpu_helper: &Path) -> Option<PathBuf> {
    bundled_gpu_helper(cpu_helper).or_else(|| super::gpu_download::ready_path(app_data_dir))
}

/// Fetch the graphics card copy in the background when it could be used and isn't here yet.
pub fn fetch_gpu_helper_if_useful(app_data_dir: &Path, cpu_helper: &Path) {
    if load(app_data_dir).mode != Mode::Cpu && !GPU_FAILED_THIS_RUN.load(Ordering::SeqCst) && gpu_helper_for(app_data_dir, cpu_helper).is_none() {
        super::gpu_download::ensure_in_background(app_data_dir);
    }
}

fn bundled_gpu_helper(cpu_helper: &Path) -> Option<PathBuf> {
    if let Ok(path) = std::env::var("MINUET_LLAMA_HELPER_GPU") {
        let path = PathBuf::from(path);
        if path.exists() {
            return Some(path);
        }
    }
    let name = cpu_helper.file_name()?.to_str()?;
    let rest = name.strip_prefix("llama-helper")?;
    let candidate = cpu_helper.with_file_name(format!("llama-helper-gpu{rest}"));
    candidate.exists().then_some(candidate)
}

/// True when automatic mode hasn't picked yet and there is something to pick between.
pub fn needs_test(app_data_dir: &Path, cpu_helper: &Path) -> bool {
    let settings = load(app_data_dir);
    settings.mode == Mode::Auto
        && (settings.auto_pick.is_none() || settings.test_version < TEST_VERSION)
        && !GPU_FAILED_THIS_RUN.load(Ordering::SeqCst)
        && gpu_helper_for(app_data_dir, cpu_helper).is_some()
}

/// Which copy to run now. Until the speed test has run, automatic mode uses the processor (always safe).
pub fn choose(app_data_dir: &Path, cpu_helper: &Path) -> (PathBuf, Engine) {
    let Some(gpu_helper) = gpu_helper_for(app_data_dir, cpu_helper) else {
        return (cpu_helper.to_path_buf(), Engine::Cpu);
    };
    if GPU_FAILED_THIS_RUN.load(Ordering::SeqCst) {
        return (cpu_helper.to_path_buf(), Engine::Cpu);
    }
    let settings = load(app_data_dir);
    let engine = match settings.mode {
        Mode::Gpu => Engine::Gpu,
        Mode::Cpu => Engine::Cpu,
        Mode::Auto => settings.auto_pick.unwrap_or(Engine::Cpu),
    };
    match engine {
        Engine::Gpu => (gpu_helper, Engine::Gpu),
        Engine::Cpu => (cpu_helper.to_path_buf(), Engine::Cpu),
    }
}

/// The graphics copy crashed or would not start: use the processor from now on (automatic mode) or for the
/// rest of this run (forced mode).
pub fn record_gpu_failure(app_data_dir: &Path, reason: &str) {
    GPU_FAILED_THIS_RUN.store(true, Ordering::SeqCst);
    let mut settings = load(app_data_dir);
    if settings.mode == Mode::Auto {
        settings.auto_pick = Some(Engine::Cpu);
        settings.test_version = TEST_VERSION;
    }
    settings.note = Some(format!(
        "The graphics card engine stopped ({}), so Minuet switched to the processor.",
        short_reason(reason)
    ));
    save(app_data_dir, &settings);
}

pub fn gpu_failed_this_run() -> bool {
    GPU_FAILED_THIS_RUN.load(Ordering::SeqCst)
}

/// Errors that mean the engine itself failed, not the request (cancel, timeout, bad prompt).
pub fn is_engine_failure(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    [
        "closed stdout",
        "failed to spawn",
        "failed to load model",
        "sidecar not running",
        "failed to write request",
        "failed to read response",
        "broken pipe",
        "unable to load model",
    ]
    .iter()
    .any(|needle| m.contains(needle))
}

fn short_reason(reason: &str) -> String {
    let first = reason.lines().next().unwrap_or(reason).trim();
    if first.chars().count() > 120 {
        format!("{}...", first.chars().take(117).collect::<String>())
    } else {
        first.to_string()
    }
}

/// Pick from a timed run on each copy. The graphics card has to be clearly faster (10%) to win, because the
/// processor copy never depends on a driver.
pub fn pick_from_times(gpu_secs: f32, cpu_secs: f32) -> Engine {
    if gpu_secs.is_finite() && gpu_secs > 0.0 && gpu_secs < cpu_secs * 0.9 {
        Engine::Gpu
    } else {
        Engine::Cpu
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graphics_card_must_be_clearly_faster() {
        assert_eq!(pick_from_times(5.0, 20.0), Engine::Gpu);
        assert_eq!(pick_from_times(19.0, 20.0), Engine::Cpu);
        assert_eq!(pick_from_times(f32::NAN, 20.0), Engine::Cpu);
    }

    #[test]
    fn finds_the_graphics_copy_next_to_the_processor_copy() {
        let dir = std::env::temp_dir().join(format!("minuet-engine-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cpu = dir.join("llama-helper-x86_64-pc-windows-msvc.exe");
        std::fs::write(&cpu, b"").unwrap();
        assert!(bundled_gpu_helper(&cpu).is_none());
        let gpu = dir.join("llama-helper-gpu-x86_64-pc-windows-msvc.exe");
        std::fs::write(&gpu, b"").unwrap();
        assert_eq!(bundled_gpu_helper(&cpu), Some(gpu.clone()));
        assert_eq!(gpu_helper_for(&dir, &cpu), Some(gpu));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn engine_failures_are_told_apart_from_request_errors() {
        assert!(is_engine_failure("Sidecar closed stdout (process may have crashed)"));
        assert!(is_engine_failure("Generation failed: Failed to load model: boom"));
        assert!(!is_engine_failure("Request timed out after 300s"));
        assert!(!is_engine_failure("Generation cancelled by user"));
    }
}

/// Transcript tokens per request for the built-in engine. A processor reads text far slower than a graphics
/// chip, so long meetings go in smaller parts there and no single step comes near the timeout.
pub fn builtin_part_tokens(app_data_dir: Option<&Path>, context_tokens: usize) -> usize {
    const ON_PROCESSOR: usize = 6_000;
    const ON_GRAPHICS: usize = 16_000;
    let limit = if cfg!(target_os = "macos") {
        ON_GRAPHICS
    } else {
        match (app_data_dir, super::sidecar::SidecarManager::resolve_helper_binary()) {
            (Some(dir), Ok(cpu_helper)) => match choose(dir, &cpu_helper).1 {
                Engine::Gpu => ON_GRAPHICS,
                Engine::Cpu => ON_PROCESSOR,
            },
            _ => ON_PROCESSOR,
        }
    };
    limit.min(context_tokens)
}
