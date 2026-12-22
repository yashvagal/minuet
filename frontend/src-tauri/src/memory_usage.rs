//! Settings > General > Memory: how much memory Minuet is using right now, split into the app, its windows
//! (WebView2 on Windows, WebKit on Mac), the notes engine and anything else it started, plus which speech model is
//! loaded. Same numbers Task Manager and Activity Monitor add up for the Minuet group (working set / resident).

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use sysinfo::{Pid, ProcessesToUpdate, System};

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct MemoryUsage {
    pub total_mb: u64,
    pub app_mb: u64,
    pub windows_mb: u64,
    pub notes_engine_mb: u64,
    pub other_mb: u64,
    /// "Cloudflare" during a cloud-transcribed meeting, the on-device model's name when one is loaded, else None.
    pub speech_model: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Part {
    Windows,
    NotesEngine,
    Other,
}

fn part_of(name: &str) -> Part {
    let n = name.to_lowercase();
    if n.contains("webview") || n.contains("webkit") || n.contains("webcontent") || n.contains("networking") {
        Part::Windows
    } else if n.contains("llama-helper") {
        Part::NotesEngine
    } else {
        Part::Other
    }
}

/// Adds up a process tree: (pid, parent, name, bytes) for every process, rooted at `root`.
fn tally(root: u32, processes: &[(u32, Option<u32>, String, u64)]) -> MemoryUsage {
    let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
    for (i, (_, parent, _, _)) in processes.iter().enumerate() {
        if let Some(parent) = parent {
            children.entry(*parent).or_default().push(i);
        }
    }
    let mb = |bytes: u64| bytes / (1024 * 1024);
    let mut usage = MemoryUsage::default();
    let mut seen = HashSet::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        for &i in children.get(&pid).into_iter().flatten() {
            let (child, _, name, bytes) = &processes[i];
            match part_of(name) {
                Part::Windows => usage.windows_mb += mb(*bytes),
                Part::NotesEngine => usage.notes_engine_mb += mb(*bytes),
                Part::Other => usage.other_mb += mb(*bytes),
            }
            stack.push(*child);
        }
    }
    usage.app_mb = processes.iter().find(|p| p.0 == root).map(|p| mb(p.3)).unwrap_or(0);
    usage.total_mb = usage.app_mb + usage.windows_mb + usage.notes_engine_mb + usage.other_mb;
    usage
}

async fn speech_model() -> Option<String> {
    if crate::audio::recording_commands::is_recording_now()
        && crate::audio::transcription::cloud_provider::current_is_cloud()
    {
        return Some("Cloudflare".to_string());
    }
    let whisper = crate::whisper_engine::commands::WHISPER_ENGINE.lock().ok().and_then(|g| g.as_ref().cloned());
    if let Some(engine) = whisper {
        if engine.is_model_loaded().await {
            return engine.get_current_model().await;
        }
    }
    let parakeet = crate::parakeet_engine::commands::PARAKEET_ENGINE.lock().ok().and_then(|g| g.as_ref().cloned());
    if let Some(engine) = parakeet {
        if engine.is_model_loaded().await {
            return engine.get_current_model().await;
        }
    }
    None
}

#[tauri::command]
pub async fn memory_usage() -> Result<MemoryUsage, String> {
    let processes = tokio::task::spawn_blocking(|| {
        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::All, true);
        system
            .processes()
            .iter()
            .map(|(pid, p): (&Pid, &sysinfo::Process)| {
                (pid.as_u32(), p.parent().map(|pp| pp.as_u32()), p.name().to_string_lossy().to_string(), p.memory())
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    let mut usage = tally(std::process::id(), &processes);
    usage.speech_model = speech_model().await;
    Ok(usage)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: u64 = 1024 * 1024;

    #[test]
    fn adds_up_the_minuet_tree_only() {
        let processes = vec![
            (10, Some(1), "minuet.exe".to_string(), 120 * MB),
            (11, Some(10), "msedgewebview2.exe".to_string(), 90 * MB),
            (12, Some(11), "msedgewebview2.exe".to_string(), 60 * MB),
            (13, Some(10), "llama-helper-x86_64-pc-windows-msvc.exe".to_string(), 1500 * MB),
            (14, Some(10), "conhost.exe".to_string(), 5 * MB),
            (20, Some(1), "Granola.exe".to_string(), 300 * MB),
            (21, Some(20), "msedgewebview2.exe".to_string(), 50 * MB),
        ];
        let usage = tally(10, &processes);
        assert_eq!(usage.app_mb, 120);
        assert_eq!(usage.windows_mb, 150);
        assert_eq!(usage.notes_engine_mb, 1500);
        assert_eq!(usage.other_mb, 5);
        assert_eq!(usage.total_mb, 1775);
    }

    #[test]
    fn mac_window_processes_count_as_windows() {
        assert_eq!(part_of("com.apple.WebKit.WebContent"), Part::Windows);
        assert_eq!(part_of("com.apple.WebKit.Networking"), Part::Windows);
        assert_eq!(part_of("llama-helper"), Part::NotesEngine);
    }
}
