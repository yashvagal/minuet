//! Which program has keyboard focus, so dictation can pick that app's tone.
//! Only the app's name is read ("slack.exe" on Windows, "slack" on a Mac); window titles and contents are never read.

#[cfg(target_os = "windows")]
pub fn focused_app_name() -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    // SAFETY: plain Win32 calls with locally owned buffers; the process handle is closed before returning.
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(window, &mut pid);
        if pid == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut length = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut length);
        CloseHandle(process);
        if ok == 0 || length == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buffer[..length as usize]);
        path.rsplit(['\\', '/']).next().map(|name| name.to_lowercase())
    }
}

/// The frontmost app's name as shown in the Dock ("slack", "microsoft outlook"); needs no permission.
#[cfg(target_os = "macos")]
pub fn focused_app_name() -> Option<String> {
    use objc2_app_kit::NSWorkspace;
    let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    let name = app
        .localizedName()
        .map(|n| n.to_string())
        .filter(|n| !n.trim().is_empty())
        .or_else(|| app.bundleIdentifier().map(|b| b.to_string()))?;
    Some(name.to_lowercase())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn focused_app_name() -> Option<String> {
    None
}

/// The process that owns the foreground window (where a paste lands), for the correction watch.
#[cfg(target_os = "windows")]
pub fn focused_pid() -> Option<u32> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    // SAFETY: plain Win32 calls with a local out-parameter.
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(window, &mut pid);
        (pid != 0).then_some(pid)
    }
}

#[cfg(not(target_os = "windows"))]
pub fn focused_pid() -> Option<u32> {
    None
}
