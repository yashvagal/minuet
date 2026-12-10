//! A small always-on-top recording timer, shown while Minuet records and the user is in another app (a call,
//! usually). It never takes focus. Pause/Resume and Stop work like the tray's; clicking the time opens Minuet.
//! The page is public/recorder-mini.html; it reads the time from get_recording_state itself.

use tauri::{AppHandle, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "recorder-mini";
const WIDTH: f64 = 248.0;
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
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build();
    if let Err(e) = built {
        log::warn!("Recording timer window could not be created: {e}");
    }
}

/// Top centre of the primary screen's work area: clear of the meeting card (top right) and most call controls.
fn place<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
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
