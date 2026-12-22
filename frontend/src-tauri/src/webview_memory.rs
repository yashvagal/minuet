//! While the main window is hidden in the tray, ask its WebView2 to keep its memory low (Edge trims caches and
//! pages out what it can); back to normal when the window comes back. Windows only; elsewhere it does nothing.

use tauri::{AppHandle, Manager, Runtime};

pub fn set_low<R: Runtime>(app: &AppHandle<R>, low: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    #[cfg(target_os = "windows")]
    {
        let result = window.with_webview(move |webview| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            };
            use windows::core::Interface;
            let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
            let set = webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
                .and_then(|core| core.SetMemoryUsageTargetLevel(level));
            if let Err(e) = set {
                log::debug!("WebView2 memory level not changed: {e}");
            }
        });
        if let Err(e) = result {
            log::debug!("WebView2 memory level not changed: {e}");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, low);
    }
}
