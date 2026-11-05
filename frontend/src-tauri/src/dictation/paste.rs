//! Puts dictated text into the focused app: set the clipboard, send the paste
//! chord, then restore what was on the clipboard before.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::time::Duration;

/// Waits before and after the paste chord. The app reads the clipboard
/// asynchronously after Ctrl+V, so restoring too early would paste the old text.
const BEFORE_PASTE: Duration = Duration::from_millis(60);
const BEFORE_RESTORE: Duration = Duration::from_millis(450);

/// Blocking. Run it off the main thread.
pub fn deliver(text: &str, auto_paste: bool) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    let previous = clipboard.get_text().ok();
    clipboard
        .set_text(text.to_string())
        .map_err(|e| format!("Could not copy the text: {e}"))?;

    if !auto_paste {
        return Ok(());
    }

    std::thread::sleep(BEFORE_PASTE);
    send_paste_chord()?;
    std::thread::sleep(BEFORE_RESTORE);

    // Restore only if the clipboard still holds our text, so a copy the user made
    // in the meantime wins.
    if let Some(previous) = previous {
        if clipboard.get_text().ok().as_deref() == Some(text) {
            let _ = clipboard.set_text(previous);
        }
    }
    Ok(())
}

fn send_paste_chord() -> Result<(), String> {
    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| format!("Keyboard input unavailable: {e}"))?;

    // Physical V keys, so non-US layouts still paste (same choice as Handy).
    #[cfg(target_os = "macos")]
    let (modifier, v_key) = (Key::Meta, Key::Other(9)); // kVK_ANSI_V
    #[cfg(target_os = "windows")]
    let (modifier, v_key) = (Key::Control, Key::Other(0x56)); // VK_V
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (modifier, v_key) = (Key::Control, Key::Unicode('v'));

    enigo
        .key(modifier, Direction::Press)
        .map_err(|e| format!("Could not press the paste modifier: {e}"))?;
    let clicked = enigo.key(v_key, Direction::Click);
    std::thread::sleep(Duration::from_millis(30));
    enigo
        .key(modifier, Direction::Release)
        .map_err(|e| format!("Could not release the paste modifier: {e}"))?;
    clicked.map_err(|e| format!("Could not send paste: {e}"))
}
