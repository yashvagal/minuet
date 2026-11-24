//! Puts dictated text into the focused app: set the clipboard, send the paste
//! chord, then restore what was on the clipboard before.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::time::Duration;

/// Waits before and after the paste chord. The app reads the clipboard
/// asynchronously after Ctrl+V, so restoring too early would paste the old text.
const BEFORE_PASTE: Duration = Duration::from_millis(60);
const BEFORE_RESTORE: Duration = Duration::from_millis(450);

/// Puts dictated text on the clipboard without it landing in Windows clipboard history or cloud
/// clipboard sync, since it only sits there long enough to paste.
fn set_private(clipboard: &mut arboard::Clipboard, text: &str) -> Result<(), arboard::Error> {
    #[cfg(target_os = "windows")]
    {
        use arboard::SetExtWindows;
        return clipboard
            .set()
            .exclude_from_history()
            .exclude_from_cloud()
            .exclude_from_monitoring()
            .text(text.to_string());
    }
    #[allow(unreachable_code)]
    clipboard.set_text(text.to_string())
}

/// Blocking. Run it off the main thread.
pub fn deliver(text: &str, auto_paste: bool) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    let previous = clipboard.get_text().ok();
    set_private(&mut clipboard, text).map_err(|e| format!("Could not copy the text: {e}"))?;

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

/// Copies whatever is selected in the focused app, then puts the old clipboard back.
/// Returns None when nothing was selected. Blocking; run it off the main thread.
pub fn copy_selection() -> Result<Option<String>, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    let previous = clipboard.get_text().ok();
    // A marker shows whether the copy chord changed anything, since an empty selection leaves the clipboard alone.
    let marker = format!("minuet-selection-probe-{}", std::process::id());
    let _ = set_private(&mut clipboard, &marker);
    std::thread::sleep(Duration::from_millis(40));
    send_chord(ChordKey::C)?;
    std::thread::sleep(Duration::from_millis(220));
    let copied = clipboard.get_text().ok().filter(|t| *t != marker && !t.trim().is_empty());
    match previous {
        Some(previous) => {
            let _ = clipboard.set_text(previous);
        }
        None => {
            let _ = clipboard.clear();
        }
    }
    Ok(copied)
}

enum ChordKey {
    C,
    V,
}

fn send_paste_chord() -> Result<(), String> {
    send_chord(ChordKey::V)
}

fn send_chord(which: ChordKey) -> Result<(), String> {
    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| format!("Keyboard input unavailable: {e}"))?;

    // Physical keys, so non-US layouts still work (same choice as Handy).
    #[cfg(target_os = "macos")]
    let (modifier, v_key) = (Key::Meta, match which { ChordKey::V => Key::Other(9), ChordKey::C => Key::Other(8) }); // kVK_ANSI_V / kVK_ANSI_C
    #[cfg(target_os = "windows")]
    let (modifier, v_key) = (Key::Control, match which { ChordKey::V => Key::Other(0x56), ChordKey::C => Key::Other(0x43) }); // VK_V / VK_C
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (modifier, v_key) = (Key::Control, match which { ChordKey::V => Key::Unicode('v'), ChordKey::C => Key::Unicode('c') });

    enigo
        .key(modifier, Direction::Press)
        .map_err(|e| format!("Could not press the shortcut modifier: {e}"))?;
    let clicked = enigo.key(v_key, Direction::Click);
    std::thread::sleep(Duration::from_millis(30));
    enigo
        .key(modifier, Direction::Release)
        .map_err(|e| format!("Could not release the shortcut modifier: {e}"))?;
    clicked.map_err(|e| format!("Could not send the shortcut: {e}"))
}
