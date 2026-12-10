//! Is another app (Zoom, Teams, a browser in a Meet call...) using the microphone right now? Minuet uses this
//! as one sign that a call has ended: the meeting app lets go of the mic when you leave.


/// Whether another app holds the microphone right now (polled every few seconds while recording).
#[tauri::command]
pub async fn meeting_mic_use() -> Result<MicUse, String> {
    tauri::async_runtime::spawn_blocking(mic_use).await.map_err(|e| e.to_string())
}
/// When you and the call last made sound, from the live audio (polled with meeting_mic_use while recording).
#[tauri::command]
pub fn meeting_audio_activity() -> crate::audio::activity::AudioActivity {
    crate::audio::activity::snapshot()
}

#[derive(Debug, Clone, serde::Serialize, Default)]
pub struct MicUse {
    /// False where the system can't tell (then the other signs decide).
    pub supported: bool,
    pub in_use: bool,
    /// Apps holding the mic, when the system names them (Windows does, macOS doesn't).
    pub apps: Vec<String>,
}

#[cfg(target_os = "windows")]
pub fn mic_use() -> MicUse {
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ, RRF_RT_REG_QWORD,
    };

    const BASE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    fn subkeys(parent: HKEY) -> Vec<String> {
        let mut out = Vec::new();
        for index in 0..512u32 {
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            let status = unsafe { RegEnumKeyExW(parent, index, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) };
            if status != ERROR_SUCCESS {
                break;
            }
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        out
    }

    fn qword(parent: HKEY, sub: &str, value: &str) -> Option<u64> {
        let mut data: u64 = 0;
        let mut size = std::mem::size_of::<u64>() as u32;
        let status = unsafe {
            RegGetValueW(
                parent,
                &HSTRING::from(sub),
                &HSTRING::from(value),
                RRF_RT_REG_QWORD,
                None,
                Some(&mut data as *mut u64 as *mut core::ffi::c_void),
                Some(&mut size),
            )
        };
        (status == ERROR_SUCCESS).then_some(data)
    }

    fn open(parent: HKEY, path: &str) -> Option<HKEY> {
        let mut key = HKEY::default();
        let status = unsafe { RegOpenKeyExW(parent, &HSTRING::from(path), Some(0), KEY_READ, &mut key) };
        (status == ERROR_SUCCESS).then_some(key)
    }

    // An app is using the mic when it has a start time and no stop time yet.
    fn holding(parent: HKEY, sub: &str) -> bool {
        matches!((qword(parent, sub, "LastUsedTimeStart"), qword(parent, sub, "LastUsedTimeStop")), (Some(start), Some(0)) if start > 0)
    }

    let Some(root) = open(HKEY_CURRENT_USER, BASE) else { return MicUse::default() };
    let me = std::env::current_exe().map(|p| p.to_string_lossy().replace('\\', "#").to_lowercase()).unwrap_or_default();
    let mut apps = Vec::new();
    for app in subkeys(root) {
        if app == "NonPackaged" {
            if let Some(non_packaged) = open(root, "NonPackaged") {
                for exe in subkeys(non_packaged) {
                    let lower = exe.to_lowercase();
                    if lower == me || lower.contains("minuet") {
                        continue;
                    }
                    if holding(non_packaged, &exe) {
                        let name = exe.rsplit('#').next().unwrap_or(&exe).trim_end_matches(".exe").to_string();
                        apps.push(name);
                    }
                }
                unsafe {
                    let _ = RegCloseKey(non_packaged);
                }
            }
        } else if app.to_lowercase().contains("minuet") {
            // The Store copy of Minuet is listed under its package name.
            continue;
        } else if holding(root, &app) {
            apps.push(app.split('_').next().unwrap_or(&app).to_string());
        }
    }
    unsafe {
        let _ = RegCloseKey(root);
    }
    MicUse { supported: true, in_use: !apps.is_empty(), apps }
}

#[cfg(target_os = "macos")]
pub fn mic_use() -> MicUse {
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let Some(audio) = (unsafe { AVMediaTypeAudio }) else { return MicUse::default() };
    let Some(device) = (unsafe { AVCaptureDevice::defaultDeviceWithMediaType(audio) }) else { return MicUse::default() };
    let in_use = unsafe { device.isInUseByAnotherApplication() };
    MicUse { supported: true, in_use, apps: Vec::new() }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn mic_use() -> MicUse {
    MicUse::default()
}
