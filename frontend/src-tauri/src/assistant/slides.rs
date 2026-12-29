//! Screen catcher: while a meeting records and someone shares a screen, Minuet looks at what is shown every few
//! seconds. When the picture settles on something new that has text on it (a slide, a doc, a dashboard), it keeps
//! a snapshot and its text, so the notes and Ask Minuet know what was shown.
//!
//! On Windows it knows a share is on from the call app's own labels (meeting_speakers) and captures just the call
//! window when someone else shares, or, when the user shares, the window they're presenting (the screen if none). On Mac, where those labels need the signed
//! app, it watches the screen during the whole recording as before. On by default ("auto"); Settings can make it
//! manual (Snapshot button only) or off. Pictures are encrypted like manual snapshots; text is read on this computer.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::snapshot::Snapshot;

const EVERY: Duration = Duration::from_secs(3);
const THUMB_W: u32 = 64;
const THUMB_H: u32 = 36;
/// Average brightness change (0-255) between two looks that still counts as the same, settled picture.
const SETTLED: f32 = 3.0;
/// Change from the last kept slide that counts as a new slide.
const NEW_SLIDE: f32 = 10.0;
/// Fewer words than this is a video tile or a blank screen, not a slide.
const MIN_WORDS: usize = 8;
const MAX_PER_MEETING: usize = 60;

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// "auto": catch screens by itself while someone shares; "snapshot": only when the user presses Snapshot; "off".
#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    mode: String,
}

/// The slide catcher's old on/off file, from before screens were caught automatically.
#[derive(Deserialize)]
struct OldSettings {
    enabled: bool,
}

/// What the recording bar and the floating timer show: whether someone is sharing and how many screens are kept.
#[derive(Clone, Serialize, Default, PartialEq)]
pub struct ScreensStatus {
    pub sharing: bool,
    pub who: Option<String>,
    pub app: Option<String>,
    pub caught: usize,
    pub catching: bool,
}

static STATUS: std::sync::Mutex<Option<ScreensStatus>> = std::sync::Mutex::new(None);

fn publish<R: Runtime>(app: &AppHandle<R>, status: ScreensStatus) {
    let mut current = STATUS.lock().unwrap_or_else(|p| p.into_inner());
    if current.as_ref() != Some(&status) {
        let _ = app.emit("screens-status", &status);
        *current = Some(status);
    }
}

#[tauri::command]
pub fn screens_status() -> ScreensStatus {
    STATUS.lock().unwrap_or_else(|p| p.into_inner()).clone().unwrap_or_default()
}

#[derive(Clone, Serialize)]
pub struct SlideCaught {
    pub snapshot: Snapshot,
    /// An earlier picture of the same slide (before more bullets appeared) that this one replaces.
    pub replaces: Option<String>,
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("screen-catcher.json")).map_err(|e| e.to_string())
}

fn old_settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("slide-catcher.json")).map_err(|e| e.to_string())
}

fn valid_mode(mode: &str) -> bool {
    matches!(mode, "auto" | "snapshot" | "off")
}

/// The saved mode. Never set: "auto" on Windows, where it only looks while someone shares. On a Mac it can't tell a
/// share apart from anything else on screen, so it stays manual there unless the old slide catcher was switched on.
fn mode<R: Runtime>(app: &AppHandle<R>) -> String {
    let read = |path: Result<PathBuf, String>| path.ok().and_then(|p| std::fs::read_to_string(p).ok());
    if let Some(saved) = read(settings_path(app)).and_then(|t| serde_json::from_str::<Settings>(&t).ok()) {
        if valid_mode(&saved.mode) {
            return saved.mode;
        }
    }
    match read(old_settings_path(app)).and_then(|t| serde_json::from_str::<OldSettings>(&t).ok()) {
        Some(OldSettings { enabled: true }) => "auto".into(),
        Some(OldSettings { enabled: false }) => "off".into(),
        None if cfg!(target_os = "windows") => "auto".into(),
        None => "snapshot".into(),
    }
}

/// 64x36 grayscale version of the screen, for cheap "did it change" checks.
pub fn thumb(width: u32, height: u32, rgb: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity((THUMB_W * THUMB_H) as usize);
    if width == 0 || height == 0 || rgb.len() < (width * height * 3) as usize {
        return vec![0; (THUMB_W * THUMB_H) as usize];
    }
    for ty in 0..THUMB_H {
        for tx in 0..THUMB_W {
            let x = (tx * width / THUMB_W).min(width - 1);
            let y = (ty * height / THUMB_H).min(height - 1);
            let i = ((y * width + x) * 3) as usize;
            let gray = (rgb[i] as u32 * 299 + rgb[i + 1] as u32 * 587 + rgb[i + 2] as u32 * 114) / 1000;
            out.push(gray as u8);
        }
    }
    out
}

pub fn difference(a: &[u8], b: &[u8]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 255.0;
    }
    a.iter().zip(b).map(|(x, y)| (*x as i32 - *y as i32).unsigned_abs()).sum::<u32>() as f32 / a.len() as f32
}

fn words(text: &str) -> std::collections::HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 2)
        .map(|w| w.to_lowercase())
        .collect()
}

#[derive(Debug, PartialEq)]
pub enum Verdict {
    /// A new slide: keep it.
    Keep,
    /// The same slide with more on it (a build): keep this and drop the earlier picture.
    Replace,
    /// The same slide again, or not a slide.
    Skip,
}

pub fn judge(previous: Option<&str>, text: &str) -> Verdict {
    let new = words(text);
    if new.len() < MIN_WORDS {
        return Verdict::Skip;
    }
    let Some(previous) = previous else { return Verdict::Keep };
    let old = words(previous);
    if old.is_empty() {
        return Verdict::Keep;
    }
    let shared = old.intersection(&new).count() as f32 / old.len() as f32;
    if shared >= 0.9 && new.len() as f32 <= old.len() as f32 * 1.1 {
        Verdict::Skip
    } else if shared >= 0.8 && new.len() > old.len() {
        Verdict::Replace
    } else {
        Verdict::Keep
    }
}

/// What to capture this time round: the call window while someone else shares, the screen while the user shares
/// (Windows), or the screen throughout on other systems. None when there's nothing to catch right now.
fn source(share: Option<&crate::meeting_speakers::Share>) -> Option<Option<isize>> {
    if cfg!(target_os = "windows") {
        let share = share?;
        Some(if share.who == "You" { None } else { Some(share.window) })
    } else {
        Some(None)
    }
}

/// Called when a recording or a Rondo captions session starts: keeps the share status up to date and catches
/// screens until it stops.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous: Option<Vec<u8>> = None;
        let mut kept: Option<(Vec<u8>, String, String)> = None; // thumb, text, snapshot id
        let mut count = 0usize;
        publish(&app, ScreensStatus::default());
        tokio::time::sleep(Duration::from_secs(3)).await;
        loop {
            let in_call = crate::audio::recording_commands::is_recording_now() || crate::rondo_tap::is_active();
            if GENERATION.load(Ordering::SeqCst) != generation || !in_call {
                publish(&app, ScreensStatus::default());
                break;
            }
            let auto = mode(&app) == "auto";
            let share = crate::meeting_speakers::current_share();
            let catching = auto && count < MAX_PER_MEETING && source(share.as_ref()).is_some();
            publish(
                &app,
                ScreensStatus {
                    sharing: share.is_some(),
                    who: share.as_ref().map(|s| s.who.clone()),
                    app: share.as_ref().map(|s| s.app.clone()),
                    caught: count,
                    catching: catching && (share.is_some() || !cfg!(target_os = "windows")),
                },
            );
            tokio::time::sleep(EVERY).await;
            if !catching {
                previous = None;
                continue;
            }
            let Some(window) = source(share.as_ref()) else { continue };
            // Minuet itself in front is not a slide (only matters when capturing the whole screen).
            if window.is_none() && app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false) {
                previous = None;
                continue;
            }
            // When the user presents, catch the window they're showing rather than the whole screen, which also has
            // the call's floating panel of faces on top. The whole screen is only the fallback.
            let call_window = share.as_ref().filter(|s| s.who == "You").map(|s| s.window);
            let captured = tauri::async_runtime::spawn_blocking(move || match window {
                Some(w) => super::snapshot::capture_window(w),
                None => call_window
                    .and_then(super::snapshot::presented_window)
                    .map(super::snapshot::capture_window)
                    .and_then(Result::ok)
                    .map(Ok)
                    .unwrap_or_else(super::snapshot::capture_main_screen),
            })
            .await;
            let Ok(Ok((width, height, rgb))) = captured else {
                continue;
            };
            let small = thumb(width, height, &rgb);
            let settled = previous.as_ref().map(|p| difference(p, &small) < SETTLED).unwrap_or(false);
            previous = Some(small.clone());
            let new_picture = kept.as_ref().map(|(t, _, _)| difference(t, &small) > NEW_SLIDE).unwrap_or(true);
            if !settled || !new_picture {
                continue;
            }
            let Ok(Ok((jpeg, text))) = tauri::async_runtime::spawn_blocking(move || {
                let jpeg = super::snapshot::to_jpeg(width, height, rgb)?;
                let text = super::ocr::read_text(&jpeg)?;
                Ok::<_, String>((jpeg, text))
            })
            .await
            else {
                continue;
            };
            let verdict = judge(kept.as_ref().map(|(_, t, _)| t.as_str()), &text);
            if verdict == Verdict::Skip {
                // Remember the picture so the same screen isn't read again every few seconds.
                if let Some(k) = kept.as_mut() {
                    k.0 = small;
                }
                continue;
            }
            let text = text.trim().to_string();
            let Ok(snapshot) = super::snapshot::save(&app, &jpeg, Some(text.clone())) else { continue };
            let replaces = match (&verdict, &kept) {
                (Verdict::Replace, Some((_, _, old_id))) => {
                    super::snapshot::remove(&app, old_id);
                    Some(old_id.clone())
                }
                _ => {
                    count += 1;
                    None
                }
            };
            kept = Some((small, text, snapshot.id.clone()));
            let _ = app.emit("slide-caught", SlideCaught { snapshot, replaces });
        }
    });
}

/// The screen catcher's mode: "auto", "snapshot" or "off".
#[tauri::command]
pub async fn screens_mode_get<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    Ok(mode(&app))
}

#[tauri::command]
pub async fn screens_mode_set<R: Runtime>(app: AppHandle<R>, mode: String) -> Result<String, String> {
    if !valid_mode(&mode) {
        return Err(format!("Unknown screen catcher mode: {mode}"));
    }
    let path = settings_path(&app)?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, serde_json::to_string(&Settings { mode: mode.clone() }).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, "screen_catcher_mode", &mode);
    // The running watcher reads the mode each round, so a change takes effect within a few seconds.
    Ok(mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_from_the_call_window_unless_the_user_is_sharing() {
        use crate::meeting_speakers::Share;
        let theirs = Share { who: "Priya".into(), app: "Zoom".into(), window: 42 };
        let mine = Share { who: "You".into(), app: "Zoom".into(), window: 42 };
        if cfg!(target_os = "windows") {
            assert_eq!(source(None), None);
            assert_eq!(source(Some(&theirs)), Some(Some(42)));
            assert_eq!(source(Some(&mine)), Some(None));
        } else {
            assert_eq!(source(None), Some(None));
            assert_eq!(source(Some(&theirs)), Some(None));
        }
    }

    #[test]
    fn catches_the_presented_window_not_the_call_or_its_panel_of_faces() {
        use crate::assistant::snapshot::is_presented_window;
        assert!(is_presented_window(7, 42, false, 0.9, "Q4 plan - Google Slides - Google Chrome"));
        assert!(!is_presented_window(42, 42, false, 1.0, "Meet - abc-defg-hij"));
        assert!(!is_presented_window(7, 42, true, 0.9, "Minuet"));
        assert!(!is_presented_window(7, 42, false, 0.08, "Meet - abc-defg-hij"));
        assert!(!is_presented_window(7, 42, false, 0.5, "Picture in picture"));
        assert!(!is_presented_window(0, 42, false, 1.0, ""));
    }

    #[test]
    fn same_picture_has_no_difference() {
        let rgb = vec![120u8; 640 * 360 * 3];
        let a = thumb(640, 360, &rgb);
        assert_eq!(a.len(), (THUMB_W * THUMB_H) as usize);
        assert_eq!(difference(&a, &a), 0.0);
        let mut other = rgb.clone();
        other.iter_mut().take(640 * 180 * 3).for_each(|v| *v = 250);
        assert!(difference(&a, &thumb(640, 360, &other)) > NEW_SLIDE);
    }

    #[test]
    fn judges_new_same_and_built_up_slides() {
        let first = "Q1 pilot plan\nIntegration starts December 14\nBudget twelve thousand dollars";
        assert_eq!(judge(None, first), Verdict::Keep);
        assert_eq!(judge(None, "Mute  Camera  Share"), Verdict::Skip);
        assert_eq!(judge(Some(first), first), Verdict::Skip);
        let built = format!("{first}\nProcurement contact by Friday");
        assert_eq!(judge(Some(first), &built), Verdict::Replace);
        assert_eq!(judge(Some(first), "Hiring plan for March\nTwo engineers one designer onsite week"), Verdict::Keep);
    }
}
