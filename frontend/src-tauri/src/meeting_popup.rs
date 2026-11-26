//! The "meeting coming up" card: a small always-on-top window in the corner of the screen, shown a few
//! minutes before a calendar meeting (10 by default), like Granola's. It appears even when Minuet is
//! hidden in the tray, never takes focus from what you're typing in, and offers Join and take notes,
//! Start notes, or dismiss.
//!
//! The page is a static file (public/meeting-popup.html). Rust fills it with eval(); its buttons call
//! `meeting_popup_action`. The meeting link is kept here and opened from here, so the page can't open
//! anything it was not given by the calendar.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "meeting-popup";
const WIDTH: f64 = 392.0;
const HEIGHT: f64 = 176.0;
const MARGIN: f64 = 12.0;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupMeeting {
    pub key: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub meeting_url: Option<String>,
    pub people: Option<String>,
    pub source_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PopupAction {
    pub action: String,
    pub key: String,
}

static CURRENT: Mutex<Option<PopupMeeting>> = Mutex::new(None);

fn current() -> std::sync::MutexGuard<'static, Option<PopupMeeting>> {
    CURRENT.lock().unwrap_or_else(|p| p.into_inner())
}

/// Creates the hidden popup window once. Call from setup or an async command.
pub fn ensure<R: Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window(LABEL).is_some() {
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("meeting-popup.html".into()))
        .title("Minuet")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        // Clicks still work, but showing it never pulls focus from the app you're in.
        .focusable(false)
        .visible(false)
        .build();
    if let Err(e) = built {
        log::warn!("Meeting popup could not be created: {e}");
    }
}

/// Bottom-right corner of the primary screen's work area (above the Windows taskbar).
fn place<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let x = area.position.x as f64 + area.size.width as f64 - (WIDTH + MARGIN) * scale;
    let y = area.position.y as f64 + area.size.height as f64 - (HEIGHT + MARGIN) * scale;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

fn hide_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.eval("window.minuetPopup && window.minuetPopup.clear();");
        let _ = window.hide();
    }
}

/// Shows the card for one meeting. Replaces whatever card was showing.
#[tauri::command]
pub async fn meeting_popup_show<R: Runtime>(app: AppHandle<R>, meeting: PopupMeeting) -> Result<(), String> {
    ensure(&app);
    let window = app.get_webview_window(LABEL).ok_or("The meeting popup is not available.")?;
    let mut meeting = meeting;
    meeting.title = meeting.title.chars().take(200).collect();
    // Only web links can be joined; anything else is dropped here rather than passed to the OS.
    meeting.meeting_url = meeting.meeting_url.filter(|u| {
        reqwest::Url::parse(u.trim()).map(|p| matches!(p.scheme(), "https" | "http")).unwrap_or(false)
    });
    let payload = serde_json::to_string(&meeting).map_err(|e| e.to_string())?;
    *current() = Some(meeting);
    window
        .eval(format!("window.minuetPopup && window.minuetPopup.show({payload});"))
        .map_err(|e| e.to_string())?;
    place(&app, &window);
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_always_on_top(true);
    Ok(())
}

#[tauri::command]
pub async fn meeting_popup_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    *current() = None;
    hide_window(&app);
    Ok(())
}

/// Called by the card's buttons. `action`: "join" | "start" | "dismiss" | "expire".
#[tauri::command]
pub async fn meeting_popup_action<R: Runtime>(app: AppHandle<R>, action: String, key: String) -> Result<(), String> {
    let meeting = {
        let mut slot = current();
        match slot.as_ref() {
            Some(m) if m.key == key => slot.take(),
            _ => None,
        }
    };
    hide_window(&app);
    let Some(meeting) = meeting else { return Ok(()) };

    let action = match action.as_str() {
        "join" | "start" | "dismiss" | "expire" => action,
        _ => "dismiss".to_string(),
    };
    if action == "join" {
        if let Some(url) = meeting.meeting_url.clone() {
            if let Err(e) = crate::api::open_external_url(url).await {
                log::warn!("Meeting popup: could not open the meeting link: {e}");
            }
        }
    }
    // Join: the meeting opens in front and notes start quietly behind it. Start: Minuet comes forward.
    if action == "start" {
        crate::tray::focus_main_window(&app);
    }
    app.emit_to("main", "meeting-popup-action", PopupAction { action, key: meeting.key })
        .map_err(|e| e.to_string())
}
