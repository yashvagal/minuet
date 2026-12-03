//! Slide catcher: while a meeting records, Minuet looks at the screen every few seconds. When the picture
//! settles on something new that has text on it (a shared slide, a doc, a dashboard), it keeps a snapshot
//! and the slide's text, so the notes and Ask Minuet know what was shown. Off until the user turns it on;
//! pictures are encrypted like manual snapshots, and the text is read on this computer.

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

#[derive(Clone, Serialize, Deserialize, Default)]
struct Settings {
    enabled: bool,
}

#[derive(Clone, Serialize)]
pub struct SlideCaught {
    pub snapshot: Snapshot,
    /// An earlier picture of the same slide (before more bullets appeared) that this one replaces.
    pub replaces: Option<String>,
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("slide-catcher.json")).map_err(|e| e.to_string())
}

fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .map(|s| s.enabled)
        .unwrap_or(false)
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

/// Called when a recording starts: watches the screen until the recording stops.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    if !enabled(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous: Option<Vec<u8>> = None;
        let mut kept: Option<(Vec<u8>, String, String)> = None; // thumb, text, snapshot id
        let mut count = 0usize;
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            tokio::time::sleep(EVERY).await;
            if GENERATION.load(Ordering::SeqCst) != generation || !crate::audio::recording_commands::is_recording_now() {
                break;
            }
            if count >= MAX_PER_MEETING {
                break;
            }
            // Minuet itself in front is not a slide.
            if app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false) {
                previous = None;
                continue;
            }
            let Ok(Ok((width, height, rgb))) = tauri::async_runtime::spawn_blocking(super::snapshot::capture_main_screen).await else {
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

#[tauri::command]
pub async fn slides_get<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    Ok(enabled(&app))
}

#[tauri::command]
pub async fn slides_set<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<bool, String> {
    let path = settings_path(&app)?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, serde_json::to_string(&Settings { enabled }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    crate::assistant::audit::record(&app, if enabled { "slide_catcher_on" } else { "slide_catcher_off" }, "");
    // Turning it on mid-meeting starts watching right away; off stops the running watcher.
    if enabled && crate::audio::recording_commands::is_recording_now() {
        start(&app);
    } else if !enabled {
        GENERATION.fetch_add(1, Ordering::SeqCst);
    }
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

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
