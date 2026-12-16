//! A small always-on-top recording timer, shown while Minuet records and the user is in another app (a call,
//! usually). It never takes focus. Pause/Resume and Stop work like the tray's; clicking the time opens Minuet.
//! The page is public/recorder-mini.html; it reads the time from get_recording_state itself.
//! It can be dragged anywhere on any screen; the spot is remembered (recorder-mini.json) and used next time if that
//! screen is still there. Minuet moves the window itself while you drag (it follows the cursor) instead of handing the
//! drag to the window system, because a window that never takes focus doesn't reliably get the system's drag loop.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "recorder-mini";
const WIDTH: f64 = 276.0;
const HEIGHT: f64 = 60.0;
const MARGIN: f64 = 8.0;

fn ensure<R: Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window(LABEL).is_some() {
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("recorder-mini.html".into()))
        .title("Minuet recording")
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
    if let Err(e) = built {
        log::warn!("Recording timer window could not be created: {e}");
    }
}

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Saved {
    x: i32,
    y: i32,
}

fn saved_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("recorder-mini.json"))
}

fn save_position<R: Runtime>(app: &AppHandle<R>, x: i32, y: i32) {
    let Some(path) = saved_path(app) else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&Saved { x, y }) {
        let _ = std::fs::write(path, text);
    }
}

fn saved_position<R: Runtime>(app: &AppHandle<R>) -> Option<Saved> {
    let text = std::fs::read_to_string(saved_path(app)?).ok()?;
    serde_json::from_str(&text).ok()
}

/// True when a 40x20 px corner of the timer at (x, y) is on one of the screens now connected, so a spot saved on
/// a monitor that's since been unplugged isn't used.
fn on_a_screen<R: Runtime>(app: &AppHandle<R>, x: i32, y: i32) -> bool {
    let Ok(monitors) = app.available_monitors() else { return false };
    monitors.iter().any(|m| {
        let area = m.work_area();
        let (left, top) = (area.position.x, area.position.y);
        let (right, bottom) = (left + area.size.width as i32, top + area.size.height as i32);
        x + 40 > left && x < right - 40 && y >= top - 4 && y + 20 < bottom
    })
}

/// Where the user last dragged it, or the top centre of the primary screen's work area (clear of the meeting card
/// in the top right and of most call controls).
fn place<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    if let Some(saved) = saved_position(app) {
        if on_a_screen(app, saved.x, saved.y) {
            let _ = window.set_position(PhysicalPosition::new(saved.x, saved.y));
            return;
        }
    }
    let monitor = app.primary_monitor().ok().flatten().or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let x = area.position.x as f64 + (area.size.width as f64 - WIDTH * scale) / 2.0;
    let y = area.position.y as f64 + MARGIN * scale;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

#[tauri::command]
pub async fn recorder_mini_show<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if !crate::audio::recording_commands::is_recording_now() {
        return Ok(());
    }
    ensure(&app);
    let window = app.get_webview_window(LABEL).ok_or("The recording timer is not available.")?;
    if !window.is_visible().unwrap_or(false) {
        place(&app, &window);
    }
    let _ = window.eval("window.minuetMini && window.minuetMini.start();");
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_always_on_top(true);
    Ok(())
}

#[tauri::command]
pub async fn recorder_mini_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.eval("window.minuetMini && window.minuetMini.stop();");
        let _ = window.hide();
    }
    Ok(())
}

/// Where the cursor grabbed the timer, relative to its top-left corner, while a drag is going on.
static GRAB: Mutex<Option<(f64, f64)>> = Mutex::new(None);

fn grab() -> std::sync::MutexGuard<'static, Option<(f64, f64)>> {
    GRAB.lock().unwrap_or_else(|p| p.into_inner())
}

/// Where the timer goes for a cursor at (cx, cy) grabbed at offset (ox, oy). Physical pixels throughout, so it stays
/// under the cursor across screens with different scaling.
fn follow(cx: f64, cy: f64, ox: f64, oy: f64) -> (i32, i32) {
    ((cx - ox).round() as i32, (cy - oy).round() as i32)
}

/// The mouse went down on the timer (not on Pause or Stop): remember where it was grabbed.
#[tauri::command]
pub fn recorder_mini_drag_start<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let window = app.get_webview_window(LABEL).ok_or("The recording timer is not open.")?;
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    *grab() = Some((cursor.x - pos.x as f64, cursor.y - pos.y as f64));
    Ok(())
}

/// The mouse moved with the button held: put the timer under the cursor. A spot where it would fall off every
/// screen is skipped, so it can go anywhere but can't be lost.
#[tauri::command]
pub fn recorder_mini_drag_move<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let Some((ox, oy)) = *grab() else { return Ok(()) };
    let window = app.get_webview_window(LABEL).ok_or("The recording timer is not open.")?;
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    let (x, y) = follow(cursor.x, cursor.y, ox, oy);
    if on_a_screen(&app, x, y) {
        window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The mouse button came up: the drag is over and the spot is kept for next time.
#[tauri::command]
pub fn recorder_mini_drag_end<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if grab().take().is_none() {
        return Ok(());
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        if let Ok(pos) = window.outer_position() {
            save_position(&app, pos.x, pos.y);
        }
    }
    Ok(())
}

/// Puts the timer back at the top centre (double-click the dots on its left end).
#[tauri::command]
pub fn recorder_mini_reset_position<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(path) = saved_path(&app) {
        let _ = std::fs::remove_file(path);
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        place(&app, &window);
    }
    Ok(())
}

/// The timer's buttons: "pause" | "resume" | "stop" | "open".
#[tauri::command]
pub async fn recorder_mini_action<R: Runtime>(app: AppHandle<R>, action: String) -> Result<(), String> {
    match action.as_str() {
        "pause" => crate::tray::pause_recording_handler(&app),
        "resume" => crate::tray::resume_recording_handler(&app),
        "stop" => {
            crate::tray::shortcut_stop_recording(&app);
            if let Some(window) = app.get_webview_window(LABEL) {
                let _ = window.hide();
            }
        }
        "open" => crate::tray::focus_main_window(&app),
        other => return Err(format!("Unknown action: {other}")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::follow;

    #[test]
    fn timer_stays_under_the_cursor_where_it_was_grabbed() {
        assert_eq!(follow(500.0, 300.0, 20.0, 10.0), (480, 290));
        assert_eq!(follow(-1700.4, 80.6, 30.0, 12.0), (-1730, 69));
    }
}
