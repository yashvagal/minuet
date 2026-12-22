//! The dictation pill: a small always-on-top window that never takes focus, so the
//! text still lands in the app you were typing in.
//!
//! The page is a static file (public/dictation-overlay.html). Rust drives it with
//! eval(), so the window needs no Tauri permissions.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The pill's window closes after this long unused, so an idle Minuet doesn't hold a hidden webview.
const CLOSE_AFTER_IDLE: Duration = Duration::from_secs(10 * 60);
/// What the pill should show, for a window that is still opening.
static WANTED: Mutex<(String, String)> = Mutex::new((String::new(), String::new()));
/// Goes up each time the pill shows, so a pending close knows it was used again.
static SHOWN: AtomicU64 = AtomicU64::new(0);

pub const LABEL: &str = "dictation-overlay";
const WIDTH: f64 = 240.0;
const HEIGHT: f64 = 56.0;
const BOTTOM_MARGIN: f64 = 96.0;

/// Creates the hidden overlay window if it does not exist yet. Call this from an async task, not from a
/// synchronous handler on the main thread. Once its page loads it shows whatever the pill was asked to show.
fn ensure<R: Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window(LABEL).is_some() {
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("dictation-overlay.html".into()))
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let (state, message) = WANTED.lock().map(|w| w.clone()).unwrap_or_default();
                if !state.is_empty() && state != "hidden" {
                    let app = window.app_handle().clone();
                    set(&app, &state, &message);
                }
            }
        })
        .title("Minuet dictation")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        // Left out of screen shares, recordings and screenshots (Windows 10 2004+ and macOS), so people on a call
        // never see it, and the slide catcher never catches it.
        .content_protected(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build();
    match built {
        Ok(window) => {
            let _ = window.set_ignore_cursor_events(true);
        }
        Err(e) => log::warn!("Dictation overlay could not be created: {e}"),
    }
}

/// Bottom-center of the monitor under the cursor (or the primary monitor).
fn place<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let size = monitor.size();
    let x = origin.x as f64 + (size.width as f64 - WIDTH * scale) / 2.0;
    let y = origin.y as f64 + size.height as f64 - (HEIGHT + BOTTOM_MARGIN) * scale;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// state: "listening" | "transcribing" | "error" | "hidden"
pub fn set<R: Runtime>(app: &AppHandle<R>, state: &str, message: &str) {
    if let Ok(mut wanted) = WANTED.lock() {
        *wanted = (state.to_string(), message.to_string());
    }
    let Some(window) = app.get_webview_window(LABEL) else {
        if state != "hidden" {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { ensure(&app) });
        }
        return;
    };
    let js = format!(
        "window.minuetDictation && window.minuetDictation.set({}, {});",
        serde_json::to_string(state).unwrap_or_else(|_| "\"hidden\"".into()),
        serde_json::to_string(message).unwrap_or_else(|_| "\"\"".into()),
    );
    let _ = window.eval(js);
    if state == "hidden" {
        let _ = window.hide();
        let shown = SHOWN.load(Ordering::SeqCst);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(CLOSE_AFTER_IDLE).await;
            if SHOWN.load(Ordering::SeqCst) == shown {
                if let Some(window) = app.get_webview_window(LABEL) {
                    let _ = window.destroy();
                }
            }
        });
    } else {
        SHOWN.fetch_add(1, Ordering::SeqCst);
        place(app, &window);
        let _ = window.show();
    }
}

pub fn hide<R: Runtime>(app: &AppHandle<R>) {
    set(app, "hidden", "");
}

/// Shows a short message, then hides the pill unless a newer session took it over.
pub fn flash<R: Runtime>(app: &AppHandle<R>, message: &str, session: u64) {
    set(app, "error", message);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1800));
        if super::current_session_idle(session) {
            hide(&app);
        }
    });
}
