//! Speaker names from the meeting app. Zoom, Teams and Meet show who is talking on screen; on Windows that
//! information is also exposed to accessibility tools (UI Automation), the same way screen readers read it.
//! While Minuet records, it looks at the call app's window about once a second for a "<name> is speaking" style
//! label and keeps a timeline of names. After the recording is saved, each line from the other side of the call
//! takes the name that was talking while it was said, when that is clear. Nothing is captured from the screen
//! as pixels, nothing leaves the computer, and nothing changes when the app shows no such label.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Instant;

#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    /// Seconds since the recording started.
    pub at: f64,
    pub name: String,
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static STARTED: Mutex<Option<Instant>> = Mutex::new(None);
static TIMELINE: Mutex<Vec<Sample>> = Mutex::new(Vec::new());
/// Keep at most about 4 hours of once-a-second samples.
const MAX_SAMPLES: usize = 15_000;

const NOT_NAMES: &[&str] = &["you", "you are", "you're", "me", "i am", "i'm", "no one", "nobody", "someone", "participant", "participants", "unknown", "presenter", "host"];

fn clean_name(raw: &str) -> Option<String> {
    let name = raw.trim().trim_matches(|c: char| c == ',' || c == ':' || c == '-' || c == '.' || c.is_whitespace());
    let name = name.strip_suffix(" (Host)").or_else(|| name.strip_suffix(" (host)")).unwrap_or(name).trim();
    let count = name.chars().count();
    if !(2..=60).contains(&count) || NOT_NAMES.contains(&name.to_lowercase().as_str()) {
        return None;
    }
    if !name.chars().any(char::is_alphabetic) || name.contains("://") {
        return None;
    }
    Some(name.to_string())
}

/// Reads a speaker name from an accessibility label such as "Alex Kim is speaking", "Talking: Alex Kim",
/// "Alex Kim (speaking)" or "Alex Kim, Unmuted, Speaking, Video on". None for anything else.
pub fn parse_speaking(label: &str) -> Option<String> {
    let label = label.trim();
    if label.is_empty() || label.len() > 200 {
        return None;
    }
    let lower = label.to_lowercase();
    for prefix in ["talking:", "speaking:", "now speaking:", "active speaker:"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let start = label.len() - rest.len();
            return clean_name(&label[start..]);
        }
    }
    for suffix in [" is speaking", " is talking", " (speaking)", " (talking)", " speaking", " talking"] {
        if lower.ends_with(suffix) {
            let name = &label[..label.len() - suffix.len()];
            // "Muted, not speaking" and similar are states, not names.
            if name.to_lowercase().ends_with("not") {
                return None;
            }
            return clean_name(name);
        }
    }
    // Comma-separated tile labels: the name first, then states.
    let parts: Vec<&str> = label.split(',').map(str::trim).collect();
    if parts.len() >= 2 && parts[1..].iter().any(|p| matches!(p.to_lowercase().as_str(), "speaking" | "is speaking" | "talking")) {
        return clean_name(parts[0]);
    }
    None
}

/// For each line from the other side of the call: the name that was talking while it was said, when one name
/// covers at least 70% of the samples (and there are at least two). Then any voice (system:N) whose named lines
/// mostly (60%+) agree on one name gives that name to its other lines too. Returns (line id, name).
pub fn assign(lines: &[(String, String, f64, f64)], samples: &[Sample]) -> Vec<(String, String)> {
    let mut named: Vec<(String, String)> = Vec::new();
    let mut by_voice: HashMap<&str, HashMap<String, usize>> = HashMap::new();
    let mut unnamed: Vec<(&str, &str)> = Vec::new();
    for (id, speaker, start, end) in lines {
        if !(speaker == "system" || speaker.starts_with("system:")) || !start.is_finite() || !end.is_finite() {
            continue;
        }
        let mut tally: HashMap<&str, usize> = HashMap::new();
        for s in samples.iter().filter(|s| s.at >= start - 0.5 && s.at <= end + 0.5) {
            *tally.entry(s.name.as_str()).or_default() += 1;
        }
        let total: usize = tally.values().sum();
        let best = tally.iter().max_by_key(|(_, n)| **n).map(|(name, n)| (name.to_string(), *n));
        match best {
            Some((name, n)) if total >= 2 && n * 10 >= total * 7 => {
                *by_voice.entry(speaker.as_str()).or_default().entry(name.clone()).or_default() += 1;
                named.push((id.clone(), name));
            }
            _ => unnamed.push((id.as_str(), speaker.as_str())),
        }
    }
    for (id, voice) in unnamed {
        if voice == "system" {
            continue;
        }
        let Some(votes) = by_voice.get(voice) else { continue };
        let total: usize = votes.values().sum();
        if let Some((name, n)) = votes.iter().max_by_key(|(_, n)| **n) {
            if total >= 2 && n * 10 >= total * 6 {
                named.push((id.to_string(), name.clone()));
            }
        }
    }
    named
}

fn push(name: String) {
    let at = match *STARTED.lock().unwrap_or_else(|p| p.into_inner()) {
        Some(t) => t.elapsed().as_secs_f64(),
        None => return,
    };
    let mut timeline = TIMELINE.lock().unwrap_or_else(|p| p.into_inner());
    if timeline.len() < MAX_SAMPLES {
        timeline.push(Sample { at, name });
    }
}

/// A recording started: begin watching the call app's window (Windows only).
#[tauri::command]
pub fn meeting_speakers_start() {
    // A new recording always starts a fresh timeline, even if the last one was never saved.
    *STARTED.lock().unwrap_or_else(|p| p.into_inner()) = Some(Instant::now());
    TIMELINE.lock().unwrap_or_else(|p| p.into_inner()).clear();
    if ACTIVE.swap(true, Ordering::SeqCst) {
        return;
    }
    #[cfg(target_os = "windows")]
    std::thread::spawn(|| {
        windows_impl::watch(&ACTIVE, push);
    });
}

fn stop() -> Vec<Sample> {
    ACTIVE.store(false, Ordering::SeqCst);
    *STARTED.lock().unwrap_or_else(|p| p.into_inner()) = None;
    std::mem::take(&mut *TIMELINE.lock().unwrap_or_else(|p| p.into_inner()))
}

/// The recording was saved: stop watching and name the other side's lines from what the call app showed.
/// Returns how many lines got a name.
#[tauri::command]
pub async fn meeting_speakers_apply(state: tauri::State<'_, crate::state::AppState>, meeting_id: String) -> Result<u64, String> {
    let samples = stop();
    if samples.is_empty() {
        return Ok(0);
    }
    let pool = state.db_manager.pool();
    let rows: Vec<(String, Option<String>, Option<f64>, Option<f64>)> =
        sqlx::query_as("SELECT id, speaker, audio_start_time, audio_end_time FROM transcripts WHERE meeting_id = ?")
            .bind(&meeting_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
    let lines: Vec<(String, String, f64, f64)> = rows
        .into_iter()
        .filter_map(|(id, speaker, start, end)| Some((id, speaker?, start?, end?)))
        .collect();
    let names = assign(&lines, &samples);
    let mut changed = 0;
    for (id, name) in names {
        changed += sqlx::query("UPDATE transcripts SET speaker = ? WHERE id = ? AND meeting_id = ?")
            .bind(&name)
            .bind(&id)
            .bind(&meeting_id)
            .execute(pool)
            .await
            .map(|r| r.rows_affected())
            .unwrap_or(0);
    }
    if changed > 0 {
        log::info!("Named {changed} transcript lines from the call app's speaker labels");
    }
    Ok(changed)
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::parse_speaking;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible};

    const CALL_APPS: &[&str] = &["zoom.exe", "ms-teams.exe", "teams.exe", "msteams.exe"];
    const BROWSERS: &[&str] = &["chrome.exe", "msedge.exe", "brave.exe", "firefox.exe", "arc.exe", "opera.exe"];
    /// Browser tabs worth reading: a Meet or Teams call.
    const BROWSER_TITLES: &[&str] = &["meet -", "google meet", "| microsoft teams", "microsoft teams", "zoom"];
    const MAX_NODES: usize = 3_000;
    const SCAN_BUDGET: Duration = Duration::from_millis(600);

    fn exe_of(hwnd: HWND) -> Option<String> {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid == 0 {
            return None;
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut buf = [0u16; 520];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len) }.is_ok();
        unsafe {
            let _ = CloseHandle(handle);
        }
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        path.rsplit('\\').next().map(|s| s.to_lowercase())
    }

    fn title_of(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize]).to_lowercase()
    }

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = &mut *(lparam.0 as *mut Vec<HWND>);
        if IsWindowVisible(hwnd).as_bool() {
            if let Some(exe) = exe_of(hwnd) {
                let wanted = CALL_APPS.contains(&exe.as_str())
                    || (BROWSERS.contains(&exe.as_str()) && BROWSER_TITLES.iter().any(|t| title_of(hwnd).contains(t)));
                if wanted {
                    list.push(hwnd);
                }
            }
        }
        BOOL(1)
    }

    fn call_windows() -> Vec<HWND> {
        let mut list: Vec<HWND> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize));
        }
        list
    }

    /// Walks one window's accessibility tree (bounded) and returns the first speaker label found.
    fn speaker_in(automation: &IUIAutomation, walker: &IUIAutomationTreeWalker, hwnd: HWND) -> Option<String> {
        let root = unsafe { automation.ElementFromHandle(hwnd) }.ok()?;
        let started = Instant::now();
        let mut stack: Vec<IUIAutomationElement> = vec![root];
        let mut seen = 0usize;
        while let Some(el) = stack.pop() {
            seen += 1;
            if seen > MAX_NODES || started.elapsed() > SCAN_BUDGET {
                break;
            }
            if let Ok(name) = unsafe { el.CurrentName() } {
                if let Some(found) = parse_speaking(&name.to_string()) {
                    return Some(found);
                }
            }
            let mut child = unsafe { walker.GetFirstChildElement(&el) }.ok();
            while let Some(c) = child {
                let next = unsafe { walker.GetNextSiblingElement(&c) }.ok();
                stack.push(c);
                child = next;
            }
        }
        None
    }

    pub fn watch(active: &AtomicBool, push: fn(String)) {
        if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
            return;
        }
        let automation: IUIAutomation = match unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) } {
            Ok(a) => a,
            Err(e) => {
                log::warn!("Speaker names from the call app are off: UI Automation unavailable ({e})");
                return;
            }
        };
        let Ok(walker) = (unsafe { automation.ControlViewWalker() }) else { return };
        let began = Instant::now();
        // A recording that was never saved shouldn't keep this running: give up after 6 hours.
        while active.load(Ordering::SeqCst) && began.elapsed() < Duration::from_secs(6 * 3600) {
            let tick = Instant::now();
            for hwnd in call_windows() {
                if let Some(name) = speaker_in(&automation, &walker, hwnd) {
                    push(name);
                    break;
                }
            }
            let spent = tick.elapsed();
            std::thread::sleep(Duration::from_millis(1_000).saturating_sub(spent).max(Duration::from_millis(250)));
        }
        active.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_speaker_labels_from_call_apps() {
        assert_eq!(parse_speaking("Alex Kim is speaking").as_deref(), Some("Alex Kim"));
        assert_eq!(parse_speaking("Talking: Priya Natarajan").as_deref(), Some("Priya Natarajan"));
        assert_eq!(parse_speaking("David Cole (speaking)").as_deref(), Some("David Cole"));
        assert_eq!(parse_speaking("Gokul, Unmuted, Speaking, Video on").as_deref(), Some("Gokul"));
        assert_eq!(parse_speaking("Lisa (Host) is talking").as_deref(), Some("Lisa"));
        assert_eq!(parse_speaking("Muted, not speaking"), None);
        assert_eq!(parse_speaking("You are speaking"), None);
        assert_eq!(parse_speaking("Mute"), None);
        assert_eq!(parse_speaking("Speaking: "), None);
        assert_eq!(parse_speaking("Share screen"), None);
    }

    fn s(at: f64, name: &str) -> Sample {
        Sample { at, name: name.to_string() }
    }

    #[test]
    fn names_lines_from_the_timeline_only_when_clear() {
        let lines = vec![
            ("a".to_string(), "system:1".to_string(), 0.0, 4.0),
            ("b".to_string(), "system:2".to_string(), 5.0, 9.0),
            ("c".to_string(), "system:1".to_string(), 10.0, 12.0),
            ("d".to_string(), "mic".to_string(), 13.0, 15.0),
            ("e".to_string(), "system".to_string(), 16.0, 18.0),
            ("f".to_string(), "system:2".to_string(), 20.0, 24.0),
        ];
        let samples = vec![
            s(1.0, "David"), s(2.0, "David"), s(3.0, "David"),
            s(6.0, "Gokul"), s(7.0, "David"), // b: no 70% winner, and voice 2 has only one named line
            s(10.5, "David"), s(11.5, "David"),
            s(14.0, "David"), s(14.5, "David"), // during "Me": ignored
            s(16.5, "Lisa"), s(17.5, "Lisa"),
            s(21.0, "Gokul"), s(22.0, "Gokul"), s(23.0, "Gokul"),
        ];
        let mut got = assign(&lines, &samples);
        got.sort();
        assert_eq!(
            got,
            vec![
                ("a".to_string(), "David".to_string()),
                ("c".to_string(), "David".to_string()),
                ("e".to_string(), "Lisa".to_string()),
                ("f".to_string(), "Gokul".to_string()),
            ]
        );
        assert!(assign(&lines, &[]).is_empty());
    }
}
