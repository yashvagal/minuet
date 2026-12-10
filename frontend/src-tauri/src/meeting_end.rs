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
    /// Apps holding the mic, when the system names them (Windows exe names; macOS 14.2+ bundle IDs).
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
    // macOS 14.2+ lists which processes are using audio input (Core Audio process objects), so the
    // "Meeting detected" card can name Zoom or Teams and "Not for this app" works. Older versions only say the
    // mic is in use.
    if let Some(apps) = mac_input_apps() {
        return MicUse { supported: true, in_use: !apps.is_empty(), apps };
    }
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let Some(audio) = (unsafe { AVMediaTypeAudio }) else { return MicUse::default() };
    let Some(device) = (unsafe { AVCaptureDevice::defaultDeviceWithMediaType(audio) }) else { return MicUse::default() };
    let in_use = unsafe { device.isInUseByAnotherApplication() };
    MicUse { supported: true, in_use, apps: Vec::new() }
}

/// Bundle IDs of other processes running audio input right now, or None where the system can't tell.
#[cfg(target_os = "macos")]
fn mac_input_apps() -> Option<Vec<String>> {
    use objc2::rc::Retained;
    use objc2_foundation::NSString;
    use std::ffi::c_void;

    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }
    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyDataSize(object: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32) -> i32;
        fn AudioObjectGetPropertyData(object: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    }
    const fn code(c: &[u8; 4]) -> u32 {
        ((c[0] as u32) << 24) | ((c[1] as u32) << 16) | ((c[2] as u32) << 8) | (c[3] as u32)
    }
    const SYSTEM_OBJECT: u32 = 1;
    let global = code(b"glob");
    let address = |selector: u32| Address { selector, scope: global, element: 0 };

    let list = address(code(b"prs#"));
    let mut size: u32 = 0;
    // Not supported before macOS 14.2: fall back to the yes/no answer.
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &list, 0, std::ptr::null(), &mut size) } != 0 {
        return None;
    }
    let count = size as usize / std::mem::size_of::<u32>();
    let mut objects = vec![0u32; count];
    if count > 0 && unsafe { AudioObjectGetPropertyData(SYSTEM_OBJECT, &list, 0, std::ptr::null(), &mut size, objects.as_mut_ptr().cast()) } != 0 {
        return None;
    }
    objects.truncate(size as usize / std::mem::size_of::<u32>());

    let own_pid = std::process::id() as i32;
    let mut apps = Vec::new();
    for object in objects {
        let mut running: u32 = 0;
        let mut len = std::mem::size_of::<u32>() as u32;
        let addr = address(code(b"piri"));
        if unsafe { AudioObjectGetPropertyData(object, &addr, 0, std::ptr::null(), &mut len, (&mut running as *mut u32).cast()) } != 0 || running == 0 {
            continue;
        }
        let mut pid: i32 = 0;
        let mut len = std::mem::size_of::<i32>() as u32;
        let addr = address(code(b"ppid"));
        if unsafe { AudioObjectGetPropertyData(object, &addr, 0, std::ptr::null(), &mut len, (&mut pid as *mut i32).cast()) } == 0 && pid == own_pid {
            continue;
        }
        let mut bundle: *mut NSString = std::ptr::null_mut();
        let mut len = std::mem::size_of::<*mut NSString>() as u32;
        let addr = address(code(b"pbid"));
        let status = unsafe { AudioObjectGetPropertyData(object, &addr, 0, std::ptr::null(), &mut len, (&mut bundle as *mut *mut NSString).cast()) };
        // The CFString comes back retained (toll-free bridged to NSString); Retained releases it.
        let name = if status == 0 { unsafe { Retained::from_raw(bundle) }.map(|s| s.to_string()) } else { None };
        match name {
            Some(id) if !id.is_empty() && !id.to_lowercase().contains("minuet") => apps.push(id),
            Some(_) => {}
            None => apps.push(format!("pid {pid}")),
        }
    }
    apps.sort();
    apps.dedup();
    Some(apps)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn mic_use() -> MicUse {
    MicUse::default()
}
