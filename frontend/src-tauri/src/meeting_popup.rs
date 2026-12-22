//! The "meeting coming up" card: a small always-on-top window in the top-right corner of the screen,
//! shown 1 minute before a calendar meeting by default, like Granola's. It appears even when Minuet is
//! hidden in the tray, never takes focus from what you're typing in, and offers Join and take notes,
//! Start notes, or dismiss.
//!
//! The page is a static file (public/meeting-popup.html). Rust fills it with eval(); its buttons call
//! `meeting_popup_action`. The meeting link is kept here and opened from here, so the page can't open
//! anything it was not given by the calendar.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, LogicalSize, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "meeting-popup";
const WIDTH: f64 = 392.0;
const HEIGHT: f64 = 176.0;
const MARGIN: f64 = 12.0;
/// From the top of the screen: below the close and minimize buttons of a maximized window, not on top of them.
const TOP: f64 = 52.0;
/// Extra height when the card shows what is open with these people.
const OPEN_LINE_HEIGHT: f64 = 54.0;
/// Extra height for the "Next: ..." line when another card is waiting.
const WAITING_LINE_HEIGHT: f64 = 34.0;
/// Cards waiting behind the one showing; more than this and the oldest is dropped.
const MAX_WAITING: usize = 4;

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
    /// Promise keeper: what is open with these people ("Open: you owe 1. Send the deck").
    #[serde(default)]
    pub open_line: Option<String>,
    /// "ending": the "looks like your meeting ended" card, which stops the recording when its countdown runs out.
    /// "detected": another app started using the mic with no calendar meeting (Take notes, or never for that app).
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub countdown_secs: Option<u32>,
    /// "word": a fix you typed after a dictation (heard `word_from`, you wrote `word_to`), with Add to dictionary.
    #[serde(default)]
    pub word_from: Option<String>,
    #[serde(default)]
    pub word_to: Option<String>,
    /// Title of the next card in line, filled in when the card is shown.
    #[serde(default)]
    pub waiting: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PopupAction {
    pub action: String,
    pub key: String,
}

static CURRENT: Mutex<Option<PopupMeeting>> = Mutex::new(None);
/// Cards that arrived while another was showing. They show in turn instead of replacing it.
static QUEUE: Mutex<Vec<PopupMeeting>> = Mutex::new(Vec::new());

fn current() -> std::sync::MutexGuard<'static, Option<PopupMeeting>> {
    CURRENT.lock().unwrap_or_else(|p| p.into_inner())
}

fn queue() -> std::sync::MutexGuard<'static, Vec<PopupMeeting>> {
    QUEUE.lock().unwrap_or_else(|p| p.into_inner())
}

/// Where a new card goes: shown now (nothing showing, or an update to the card showing), shown now with the card
/// showing pushed back (the "stopping your recording" countdown can't wait), or into the queue.
#[derive(Debug, PartialEq)]
enum Slot {
    Show,
    ShowAndRequeue,
    Queue,
}

fn slot_for(showing: Option<&PopupMeeting>, new: &PopupMeeting) -> Slot {
    match showing {
        None => Slot::Show,
        Some(m) if m.key == new.key => Slot::Show,
        Some(_) if new.kind.as_deref() == Some("ending") => Slot::ShowAndRequeue,
        Some(_) => Slot::Queue,
    }
}

fn enqueue(list: &mut Vec<PopupMeeting>, card: PopupMeeting, front: bool) {
    list.retain(|m| m.key != card.key);
    if front {
        // A card pushed back by the countdown goes first; the last in line makes room.
        list.insert(0, card);
        list.truncate(MAX_WAITING);
    } else {
        list.push(card);
        while list.len() > MAX_WAITING {
            list.remove(0);
        }
    }
}

/// Creates the hidden popup window. It only exists while a card shows (each hidden webview costs memory), and
/// a new one asks for its card with meeting_popup_current once its page has loaded.
fn ensure<R: Runtime>(app: &AppHandle<R>) {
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
        // Left out of screen shares, recordings and screenshots (Windows 10 2004+ and macOS), so people on a call
        // never see it, and the slide catcher never catches it.
        .content_protected(true)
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

/// Top-right corner of the primary screen's work area (Yash, Nov 27: top right, like Granola).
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
    let y = area.position.y as f64 + TOP * scale;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// No card left: the window closes so its webview gives its memory back.
fn hide_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let _ = window.eval("window.minuetPopup && window.minuetPopup.clear();");
    let _ = window.hide();
    // A moment later, so the button press that hid it gets its answer first; a card shown meanwhile keeps it.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if current().is_none() {
            if let Some(window) = app.get_webview_window(LABEL) {
                let _ = window.destroy();
            }
        }
    });
}

/// The card a freshly opened popup window should show.
#[tauri::command]
pub async fn meeting_popup_current() -> Option<PopupMeeting> {
    current().clone()
}

/// Puts a card on screen, opening the window if it isn't open.
fn display<R: Runtime>(app: &AppHandle<R>, mut meeting: PopupMeeting) -> Result<(), String> {
    meeting.waiting = queue().first().map(|m| m.title.chars().take(80).collect());
    let fresh = app.get_webview_window(LABEL).is_none();
    *current() = Some(meeting.clone());
    ensure(app);
    let window = app.get_webview_window(LABEL).ok_or("The meeting popup is not available.")?;
    let mut height = HEIGHT;
    if meeting.open_line.is_some() {
        height += OPEN_LINE_HEIGHT;
    }
    if meeting.waiting.is_some() {
        height += WAITING_LINE_HEIGHT;
    }
    let _ = window.set_size(LogicalSize::new(WIDTH, height));
    if !fresh {
        let payload = serde_json::to_string(&meeting).map_err(|e| e.to_string())?;
        window
            .eval(format!("window.minuetPopup && window.minuetPopup.show({payload});"))
            .map_err(|e| e.to_string())?;
    }
    place(app, &window);
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_always_on_top(true);
    Ok(())
}

/// The card showing is done: the next one in line shows, or the window hides.
fn show_next<R: Runtime>(app: &AppHandle<R>) {
    let next = {
        let mut list = queue();
        if list.is_empty() {
            None
        } else {
            Some(list.remove(0))
        }
    };
    match next {
        Some(card) => {
            if let Err(e) = display(app, card) {
                log::warn!("Meeting popup: could not show the next card: {e}");
            }
        }
        None => hide_window(app),
    }
}

/// Shows a card: a meeting about to start, a meeting that seems over, an app using the mic, or a word to add. A card
/// that arrives while another shows waits its turn (the "Next:" line), except the stopping countdown, which goes first.
#[tauri::command]
pub async fn meeting_popup_show<R: Runtime>(app: AppHandle<R>, meeting: PopupMeeting) -> Result<(), String> {
    let mut meeting = meeting;
    meeting.title = meeting.title.chars().take(200).collect();
    meeting.open_line = meeting
        .open_line
        .map(|l| l.chars().take(160).collect::<String>())
        .filter(|l| !l.trim().is_empty());
    // Only web links can be joined; anything else is dropped here rather than passed to the OS.
    meeting.meeting_url = meeting.meeting_url.filter(|u| {
        reqwest::Url::parse(u.trim()).map(|p| matches!(p.scheme(), "https" | "http")).unwrap_or(false)
    });
    let showing = current().clone();
    match slot_for(showing.as_ref(), &meeting) {
        Slot::Show => display(&app, meeting),
        Slot::ShowAndRequeue => {
            if let Some(previous) = showing {
                enqueue(&mut queue(), previous, true);
            }
            display(&app, meeting)
        }
        Slot::Queue => {
            enqueue(&mut queue(), meeting, false);
            // The card showing gets a "Next:" line; re-show it so the window grows to fit.
            if let Some(showing) = showing {
                display(&app, showing)?;
            }
            Ok(())
        }
    }
}

/// Offers to add a word the user just fixed after a dictation. Behind a meeting card it waits its turn.
pub async fn show_word_suggestion<R: Runtime>(app: AppHandle<R>, from: String, to: String) -> Result<(), String> {
    let to_short: String = to.chars().take(60).collect();
    let from_short: String = from.chars().take(60).collect();
    let card = PopupMeeting {
        key: format!("word:{}", to_short.to_lowercase()),
        title: format!("Add \u{201C}{to_short}\u{201D} to your dictionary?"),
        start: String::new(),
        end: String::new(),
        meeting_url: None,
        people: Some(format!("You changed \u{201C}{from_short}\u{201D} to \u{201C}{to_short}\u{201D}.")),
        source_label: None,
        open_line: None,
        kind: Some("word".to_string()),
        countdown_secs: Some(20),
        word_from: Some(from_short),
        word_to: Some(to_short),
        waiting: None,
    };
    meeting_popup_show(app, card).await
}

/// Takes a card away: the one with `key` (showing or waiting), or with no key, every card.
#[tauri::command]
pub async fn meeting_popup_hide<R: Runtime>(app: AppHandle<R>, key: Option<String>) -> Result<(), String> {
    let Some(key) = key else {
        queue().clear();
        *current() = None;
        hide_window(&app);
        return Ok(());
    };
    queue().retain(|m| m.key != key);
    let was_showing = {
        let mut slot = current();
        if slot.as_ref().is_some_and(|m| m.key == key) {
            *slot = None;
            true
        } else {
            false
        }
    };
    if was_showing {
        show_next(&app);
    } else if let Some(showing) = current().clone() {
        // The waiting line may have changed.
        let next: Option<String> = queue().first().map(|m| m.title.chars().take(80).collect());
        if let Some(window) = app.get_webview_window(LABEL) {
            let arg = serde_json::to_string(&next).unwrap_or_else(|_| "null".into());
            let _ = window.eval(format!("window.minuetPopup && window.minuetPopup.waiting({arg});"));
            if next.is_none() {
                let height = if showing.open_line.is_some() { HEIGHT + OPEN_LINE_HEIGHT } else { HEIGHT };
                let _ = window.set_size(LogicalSize::new(WIDTH, height));
            }
        }
    }
    Ok(())
}

/// Called by the card's buttons. `action`: "join" | "start" | "dismiss" | "expire", on the ending card
/// "stop" (button or countdown) | "keep", and on the detected card "mute" (don't ask for this app again).
#[tauri::command]
pub async fn meeting_popup_action<R: Runtime>(app: AppHandle<R>, action: String, key: String) -> Result<(), String> {
    let meeting = {
        let mut slot = current();
        match slot.as_ref() {
            Some(m) if m.key == key => slot.take(),
            _ => None,
        }
    };
    let Some(meeting) = meeting else { return Ok(()) };
    show_next(&app);

    if meeting.kind.as_deref() == Some("word") {
        let (from, to) = (meeting.word_from.clone().unwrap_or_default(), meeting.word_to.clone().unwrap_or_default());
        if action == "add" {
            crate::dictation::corrections::watch::accept(&app, &from, &to)?;
        } else if action == "dismiss" {
            crate::dictation::corrections::watch::decline(&to);
        }
        return Ok(());
    }

    let action = match action.as_str() {
        "join" | "start" | "dismiss" | "expire" | "keep" => action,
        "stop" if meeting.kind.as_deref() == Some("ending") => action,
        "mute" if meeting.kind.as_deref() == Some("detected") => action,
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
    // Same path as the tray's Stop Recording, so the notes are saved and generated as usual.
    if action == "stop" && crate::audio::recording_commands::is_recording_now() {
        crate::tray::stop_recording_handler(&app);
    }
    app.emit_to("main", "meeting-popup-action", PopupAction { action, key: meeting.key })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(key: &str, kind: Option<&str>) -> PopupMeeting {
        PopupMeeting {
            key: key.into(),
            title: key.into(),
            start: String::new(),
            end: String::new(),
            meeting_url: None,
            people: None,
            source_label: None,
            open_line: None,
            kind: kind.map(str::to_string),
            countdown_secs: None,
            word_from: None,
            word_to: None,
            waiting: None,
        }
    }

    #[test]
    fn cards_wait_their_turn_except_the_stopping_countdown() {
        let showing = card("meeting-a", None);
        assert_eq!(slot_for(None, &card("x", None)), Slot::Show);
        assert_eq!(slot_for(Some(&showing), &card("meeting-a", None)), Slot::Show, "an update replaces in place");
        assert_eq!(slot_for(Some(&showing), &card("word:gokul", Some("word"))), Slot::Queue);
        assert_eq!(slot_for(Some(&showing), &card("meeting-b", None)), Slot::Queue);
        assert_eq!(slot_for(Some(&showing), &card("end", Some("ending"))), Slot::ShowAndRequeue);
    }

    #[test]
    fn the_queue_keeps_one_of_each_card_and_drops_the_oldest() {
        let mut list = Vec::new();
        for k in ["a", "b", "c", "a", "d", "e"] {
            enqueue(&mut list, card(k, None), false);
        }
        let keys: Vec<&str> = list.iter().map(|m| m.key.as_str()).collect();
        assert_eq!(keys, ["c", "a", "d", "e"]);
        enqueue(&mut list, card("z", None), true);
        assert_eq!(list[0].key, "z");
        assert_eq!(list.len(), MAX_WAITING);
    }
}
