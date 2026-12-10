//! Where this copy of Minuet came from: the Microsoft Store (an MSIX package) or the installer from
//! minuet.studiko.app. The Store keeps Store copies up to date, so they never run Minuet's own updater (Store
//! policy), and Windows starts them at login through the package's startup task instead of the Run key, which a
//! packaged app can't write. The same minuet.exe is used for both; this is decided when it runs.

/// True when running from an MSIX package (the Microsoft Store build).
pub fn is_packaged() -> bool {
    #[cfg(windows)]
    {
        use std::sync::OnceLock;
        static PACKAGED: OnceLock<bool> = OnceLock::new();
        *PACKAGED.get_or_init(|| windows::ApplicationModel::Package::Current().is_ok())
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// "store" or "direct", for the web view (it hides update buttons in the Store copy).
#[tauri::command]
pub fn app_distribution() -> &'static str {
    if is_packaged() {
        "store"
    } else {
        "direct"
    }
}

/// Must match the TaskId of the startup task in packaging/msix/AppxManifest.xml.
#[cfg(windows)]
const STARTUP_TASK_ID: &str = "MinuetStartup";

/// The Store copy was started by Windows at login (its startup task), so it should stay in the tray.
pub fn launched_at_startup() -> bool {
    #[cfg(windows)]
    {
        if !is_packaged() {
            return false;
        }
        use windows::ApplicationModel::Activation::ActivationKind;
        use windows::ApplicationModel::AppInstance;
        AppInstance::GetActivatedEventArgs()
            .and_then(|args| args.Kind())
            .map(|kind| kind == ActivationKind::StartupTask)
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Store copy: whether its startup task is on. Errors when not packaged.
pub fn startup_task_enabled() -> Result<bool, String> {
    #[cfg(windows)]
    {
        use windows::ApplicationModel::{StartupTask, StartupTaskState};
        let task = StartupTask::GetAsync(&windows::core::HSTRING::from(STARTUP_TASK_ID))
            .and_then(|op| op.get())
            .map_err(|e| format!("Could not read the startup setting: {e}"))?;
        let state = task.State().map_err(|e| e.to_string())?;
        Ok(matches!(state, StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy))
    }
    #[cfg(not(windows))]
    {
        Err("Only the Microsoft Store copy has a startup task".into())
    }
}

/// Store copy: turn its startup task on or off. Windows won't let an app turn it back on after the user
/// switched it off in Settings > Apps > Startup, so that case says where to go.
pub fn set_startup_task(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use windows::ApplicationModel::{StartupTask, StartupTaskState};
        let task = StartupTask::GetAsync(&windows::core::HSTRING::from(STARTUP_TASK_ID))
            .and_then(|op| op.get())
            .map_err(|e| format!("Could not change start with Windows: {e}"))?;
        if enabled {
            let state = task.RequestEnableAsync().and_then(|op| op.get()).map_err(|e| e.to_string())?;
            if state == StartupTaskState::DisabledByUser {
                return Err("Windows has Minuet switched off at startup. Turn it on in Windows Settings > Apps > Startup.".into());
            }
            if state == StartupTaskState::DisabledByPolicy {
                return Err("Your organization doesn't allow apps to start with Windows.".into());
            }
        } else {
            task.Disable().map_err(|e| e.to_string())?;
        }
        startup_task_enabled()
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Only the Microsoft Store copy has a startup task".into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_normal_run_is_the_direct_download() {
        // Tests never run inside an MSIX package.
        assert!(!super::is_packaged());
        assert_eq!(super::app_distribution(), "direct");
        assert!(!super::launched_at_startup());
    }
}
