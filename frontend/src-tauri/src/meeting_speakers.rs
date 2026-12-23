//! Speaker names from the meeting app. Zoom, Teams and Meet show who is talking on screen; on Windows that
//! information is also exposed to accessibility tools (UI Automation), the same way screen readers read it.
//! While Minuet records, it looks at the call app's window about once a second for a "<name> is speaking" style
//! label and keeps a timeline of names. After the recording is saved, each line from the other side of the call
//! takes the name that was talking while it was said, when that is clear. Nothing is captured from the screen
//! as pixels, nothing leaves the computer, and nothing changes when the app shows no such label.
//!
//! The same look also notices screen sharing ("Priya is presenting", "You are viewing Alex's screen", a "Stop
//! share" button), so the screen catcher can catch what is shown, from the call window only, while a share is on.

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

/// Someone in the call is sharing a screen: who ("You" when it's the user) and which window shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct Share {
    pub who: String,
    pub app: String,
    /// The call window, for capturing just that window (Windows).
    pub window: isize,
}

static SHARE: Mutex<Option<(Share, Instant)>> = Mutex::new(None);
/// A share counts as over when no window has shown its label for this long (labels can blink while the UI redraws).
const SHARE_GRACE_SECS: f64 = 4.0;

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn set_share(share: Option<Share>) {
    let mut current = SHARE.lock().unwrap_or_else(|p| p.into_inner());
    match share {
        Some(s) => *current = Some((s, Instant::now())),
        None => {
            if current.as_ref().is_some_and(|(_, at)| at.elapsed().as_secs_f64() > SHARE_GRACE_SECS) {
                *current = None;
            }
        }
    }
}

/// The share going on right now, if the call app shows one.
pub fn current_share() -> Option<Share> {
    if !ACTIVE.load(Ordering::SeqCst) {
        return None;
    }
    SHARE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .filter(|(_, at)| at.elapsed().as_secs_f64() <= SHARE_GRACE_SECS)
        .map(|(s, _)| s.clone())
}

/// Reads a screen share from an accessibility label: who is sharing, or "You" for the user's own share.
/// "Priya Natarajan is presenting", "You are viewing Alex Kim's screen", "Alex Kim is sharing their screen",
/// "Stop share", "You're presenting". None for anything else, including the "Share screen" button itself.
pub fn parse_sharing(label: &str) -> Option<String> {
    let label = label.trim();
    if label.is_empty() || label.len() > 200 {
        return None;
    }
    let lower = label.to_lowercase();
    const MINE: &[&str] = &[
        "stop share", "stop sharing", "stop presenting", "you are screen sharing", "you're screen sharing",
        "you are sharing your screen", "you're sharing your screen", "you are presenting", "you're presenting",
        "you are sharing", "you're sharing",
    ];
    if MINE.iter().any(|m| lower == *m || lower.starts_with(&format!("{m} ")) || lower.starts_with(&format!("{m},"))) {
        return Some("You".to_string());
    }
    // to_lowercase keeps byte lengths for these labels' ASCII parts, so offsets into `lower` match `label`.
    if lower.len() == label.len() {
        for prefix in ["you are viewing ", "you're viewing ", "viewing "] {
            if let Some(rest) = lower.strip_prefix(prefix) {
                for suffix in ["'s screen", "\u{2019}s screen", "'s shared screen", "\u{2019}s shared screen"] {
                    if let Some(name) = rest.strip_suffix(suffix) {
                        let start = label.len() - rest.len();
                        return clean_name(&label[start..start + name.len()]);
                    }
                }
            }
        }
        for suffix in [
            " is presenting", " (presenting)", " is sharing their screen", " is sharing a screen", " is sharing screen",
            " is sharing", " started screen sharing", " started sharing", " is screen sharing",
        ] {
            if lower.ends_with(suffix) {
                return clean_name(&label[..label.len() - suffix.len()]);
            }
        }
    }
    None
}

/// Rondo's own labels on top of the common ones: its shared-screen tile is "Priya's screen" (or "Your screen"
/// for the user's own share). Read only inside Rondo windows, where those labels can't mean anything else.
pub fn parse_rondo_sharing(label: &str) -> Option<String> {
    if let Some(who) = parse_sharing(label) {
        return Some(who);
    }
    let label = label.trim();
    if label.len() > 120 {
        return None;
    }
    if label.eq_ignore_ascii_case("your screen") {
        return Some("You".to_string());
    }
    for suffix in ["'s screen", "\u{2019}s screen"] {
        if let Some(name) = label.strip_suffix(suffix) {
            return clean_name(name);
        }
    }
    None
}

/// Rondo call tabs and installed-app windows: their title ends with "· Rondo" (the browser adds its own name after).
pub fn is_rondo_title(title: &str) -> bool {
    let t = title.to_lowercase();
    t.contains("\u{b7} rondo") || t.starts_with("rondo - ") || t == "rondo"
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
        windows_impl::watch(&ACTIVE, push, set_share);
    });
}

/// A Rondo captions session ended: stop watching (its speaker names come from Rondo itself).
pub fn stop_watching() {
    let _ = stop();
}

fn stop() -> Vec<Sample> {
    ACTIVE.store(false, Ordering::SeqCst);
    *SHARE.lock().unwrap_or_else(|p| p.into_inner()) = None;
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
    use super::{is_rondo_title, parse_rondo_sharing, parse_sharing, parse_speaking, Share};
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
                let title = title_of(hwnd);
                let wanted = CALL_APPS.contains(&exe.as_str())
                    || (BROWSERS.contains(&exe.as_str())
                        && (BROWSER_TITLES.iter().any(|t| title.contains(t)) || is_rondo_title(&title)));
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

    /// Walks one window's accessibility tree (bounded): the first speaker label and the first screen-share label.
    fn scan(automation: &IUIAutomation, walker: &IUIAutomationTreeWalker, hwnd: HWND) -> (Option<String>, Option<String>) {
        let Ok(root) = (unsafe { automation.ElementFromHandle(hwnd) }) else { return (None, None) };
        let rondo = is_rondo_title(&title_of(hwnd));
        let started = Instant::now();
        let mut stack: Vec<IUIAutomationElement> = vec![root];
        let mut seen = 0usize;
        let (mut speaker, mut sharer) = (None, None);
        while let Some(el) = stack.pop() {
            seen += 1;
            if seen > MAX_NODES || started.elapsed() > SCAN_BUDGET {
                break;
            }
            if let Ok(name) = unsafe { el.CurrentName() } {
                let name = name.to_string();
                if speaker.is_none() {
                    speaker = parse_speaking(&name);
                }
                if sharer.is_none() {
                    sharer = if rondo { parse_rondo_sharing(&name) } else { parse_sharing(&name) };
                }
                if speaker.is_some() && sharer.is_some() {
                    break;
                }
            }
            let mut child = unsafe { walker.GetFirstChildElement(&el) }.ok();
            while let Some(c) = child {
                let next = unsafe { walker.GetNextSiblingElement(&c) }.ok();
                stack.push(c);
                child = next;
            }
        }
        (speaker, sharer)
    }

    fn app_label(hwnd: HWND) -> String {
        let exe = exe_of(hwnd).unwrap_or_default();
        let title = title_of(hwnd);
        if is_rondo_title(&title) {
            "Rondo".into()
        } else if exe.starts_with("zoom") {
            "Zoom".into()
        } else if exe.contains("teams") || title.contains("teams") {
            "Teams".into()
        } else if title.contains("meet") {
            "Google Meet".into()
        } else {
            "the call".into()
        }
    }

    pub fn watch(active: &AtomicBool, push: fn(String), share: fn(Option<Share>)) {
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
            let mut spoke = false;
            let mut shared = None;
            for hwnd in call_windows() {
                let (speaker, sharer) = scan(&automation, &walker, hwnd);
                if let (Some(name), false) = (speaker, spoke) {
                    push(name);
                    spoke = true;
                }
                if let (Some(who), true) = (sharer, shared.is_none()) {
                    shared = Some(Share { who, app: app_label(hwnd), window: hwnd.0 as isize });
                }
                if spoke && shared.is_some() {
                    break;
                }
            }
            share(shared);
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
    fn reads_screen_share_labels_from_call_apps() {
        assert_eq!(parse_sharing("Priya Natarajan is presenting").as_deref(), Some("Priya Natarajan"));
        assert_eq!(parse_sharing("You are viewing Alex Kim's screen").as_deref(), Some("Alex Kim"));
        assert_eq!(parse_sharing("Alex Kim is sharing their screen").as_deref(), Some("Alex Kim"));
        assert_eq!(parse_sharing("Priya (Presenting)").as_deref(), Some("Priya"));
        assert_eq!(parse_sharing("Stop Share").as_deref(), Some("You"));
        assert_eq!(parse_sharing("You're presenting").as_deref(), Some("You"));
        assert_eq!(parse_sharing("You are screen sharing").as_deref(), Some("You"));
        assert_eq!(parse_sharing("You are presenting to everyone").as_deref(), Some("You"));
        assert_eq!(parse_sharing("Share screen"), None);
        assert_eq!(parse_sharing("Share"), None);
        assert_eq!(parse_sharing("Present now"), None);
        assert_eq!(parse_sharing("Start presenting"), None);
    }

    #[test]
    fn reads_rondo_share_labels_and_titles() {
        use super::{is_rondo_title, parse_rondo_sharing};
        assert_eq!(parse_rondo_sharing("Priya Natarajan is presenting").as_deref(), Some("Priya Natarajan"));
        assert_eq!(parse_rondo_sharing("You're presenting to everyone").as_deref(), Some("You"));
        assert_eq!(parse_rondo_sharing("Stop presenting").as_deref(), Some("You"));
        assert_eq!(parse_rondo_sharing("Alex Kim's screen").as_deref(), Some("Alex Kim"));
        assert_eq!(parse_rondo_sharing("Your screen").as_deref(), Some("You"));
        assert_eq!(parse_rondo_sharing("Present your screen"), None);
        assert_eq!(parse_rondo_sharing("Share a file or picture"), None);
        assert_eq!(parse_sharing("Alex Kim's screen"), None, "only inside Rondo");
        assert!(is_rondo_title("pilot pricing \u{b7} rondo - google chrome"));
        assert!(is_rondo_title("(2) team sync \u{b7} rondo - brave"));
        assert!(is_rondo_title("rondo"));
        assert!(!is_rondo_title("rondo alla turca - youtube - google chrome"));
    }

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
