pub fn format_timestamp(seconds: f64) -> String {
    let total_seconds = seconds as u64;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let secs = total_seconds % 60;
    format!("{:02}:{:02}:{:02}", hours, minutes, secs)
}

/// Opens macOS System Settings to a specific privacy preference pane
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn open_system_settings(preference_pane: String) -> Result<(), String> {
    use std::process::Command;

    // Construct the URL for System Settings
    let url = format!("x-apple.systempreferences:com.apple.preference.security?{}", preference_pane);

    // Use the 'open' command on macOS to open the URL
    Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|e| format!("Failed to open system settings: {}", e))?;

    Ok(())
} 

/// Opens the Windows privacy page that matches a macOS pane name, so the same "Open settings" buttons work on
/// both. Only these fixed pages can be opened.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn open_system_settings(preference_pane: String) -> Result<(), String> {
    let page = windows_settings_page(&preference_pane).ok_or("There is no Windows settings page for that.")?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer")
            .arg(page)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open Settings: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    let _ = page;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn windows_settings_page(pane: &str) -> Option<&'static str> {
    match pane {
        "Privacy_Microphone" => Some("ms-settings:privacy-microphone"),
        "Sound" => Some("ms-settings:sound"),
        _ => None,
    }
}

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    #[test]
    fn only_known_settings_pages_open() {
        assert_eq!(super::windows_settings_page("Privacy_Microphone"), Some("ms-settings:privacy-microphone"));
        assert_eq!(super::windows_settings_page("ms-settings:anything"), None);
        assert_eq!(super::windows_settings_page("calc.exe"), None);
    }
}
