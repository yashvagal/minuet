//! Vendored from Utter (https://github.com/Stroiko/utter, src-tauri/src/corrections/uia.rs at e745298),
//! MIT License, Copyright (c) 2026 Stroiko. Changes for Minuet: import paths, and its test module (which drives a real window) left out.
//!
//! The focused text field, read through Windows UI Automation. Used only by the correction
//! watcher thread, only right after a paste, and never for password fields.

use std::time::Duration;

use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern, IUIAutomationValuePattern, UIA_TextPatternId,
    UIA_ValuePatternId,
};

use super::session::Field;

/// Fields longer than this are not read at all (big documents, logs).
pub const MAX_FIELD_CHARS: usize = 50_000;
/// Chromium-based apps build their accessibility tree on the first query, so the first focused
/// element can be a bare pane. Try a few times.
const CAPTURE_ATTEMPTS: usize = 3;
const CAPTURE_RETRY: Duration = Duration::from_millis(400);

/// Call once on the thread that uses UI Automation.
pub fn init_thread() -> bool {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() }
}

pub struct UiaField {
    element: IUIAutomationElement,
    password: bool,
}

impl UiaField {
    /// Wraps an element. A password flag that can't be read counts as a password (fails closed).
    fn new(element: IUIAutomationElement) -> Self {
        let password = unsafe { element.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(true);
        Self { element, password }
    }

    fn text_pattern(&self) -> Option<IUIAutomationTextPattern> {
        unsafe { self.element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId).ok() }
    }

    fn value_pattern(&self) -> Option<IUIAutomationValuePattern> {
        unsafe { self.element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).ok() }
    }

    fn readable(&self) -> bool {
        self.text_pattern().is_some() || self.value_pattern().is_some()
    }
}

impl Field for UiaField {
    fn is_password(&self) -> bool {
        self.password
    }

    fn read(&mut self) -> Option<String> {
        if self.password {
            return None;
        }
        let text = unsafe {
            match self.text_pattern() {
                Some(tp) => tp.DocumentRange().and_then(|r| r.GetText((MAX_FIELD_CHARS + 1) as i32)).ok().map(|s| s.to_string()),
                None => self.value_pattern().and_then(|vp| vp.CurrentValue().ok()).map(|s| s.to_string()),
            }
        }?;
        // UI Automation counts UTF-16 units, so measure the same way.
        (text.encode_utf16().count() <= MAX_FIELD_CHARS).then_some(text)
    }
}

/// Why no field was captured (logged as a status; never any text).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Miss {
    /// UI Automation itself couldn't start.
    NoAutomation,
    /// No element had focus.
    NoFocus,
    /// Focus is in a different process than the one Utter pasted into (pid of the focused one).
    OtherProcess(u32),
    /// The focused element doesn't expose its text.
    NotText,
}

/// The focused element, if it belongs to `target_pid` (the app Utter pasted into) and exposes its
/// text. Password fields are returned flagged so the session refuses them without reading.
pub fn capture_focused(target_pid: u32) -> Result<UiaField, Miss> {
    let uia: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(|_| Miss::NoAutomation)?;
    let mut miss = Miss::NoFocus;
    for attempt in 0..CAPTURE_ATTEMPTS {
        if attempt > 0 {
            std::thread::sleep(CAPTURE_RETRY);
        }
        let Ok(element) = (unsafe { uia.GetFocusedElement() }) else { continue };
        let Ok(pid) = (unsafe { element.CurrentProcessId() }) else { continue };
        let pid = pid as u32;
        if pid != target_pid {
            miss = Miss::OtherProcess(pid);
            continue;
        }
        let field = UiaField::new(element);
        if field.password || field.readable() {
            return Ok(field);
        }
        miss = Miss::NotText;
    }
    Err(miss)
}

