//! Screen snapshots for meeting notes: Minuet steps out of the way, captures the main screen, and keeps
//! the picture encrypted in the app data folder. The notes UI shows it under the meeting.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

const MAX_WIDTH: u32 = 1920;

#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub id: String,
    pub at: String,
    /// Text read from a caught slide.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

fn dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("snapshots"))
        .map_err(|e| format!("Can't find the app data folder: {e}"))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn file_for<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("Unknown snapshot".into());
    }
    Ok(dir(app)?.join(format!("{id}.jpg.enc")))
}

#[cfg(target_os = "windows")]
pub(crate) fn capture_main_screen() -> Result<(u32, u32, Vec<u8>), String> {
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    // SAFETY: plain GDI calls on handles created and released here; the buffer is sized for the bitmap.
    unsafe {
        let width = GetSystemMetrics(SM_CXSCREEN);
        let height = GetSystemMetrics(SM_CYSCREEN);
        if width <= 0 || height <= 0 {
            return Err("No screen found".into());
        }
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Err("Couldn't read the screen".into());
        }
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(memory, bitmap);
        let copied = BitBlt(memory, 0, 0, width, height, screen, 0, 0, SRCCOPY | CAPTUREBLT);

        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height; // top-down rows
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bgra = vec![0u8; width as usize * height as usize * 4];
        let rows = GetDIBits(memory, bitmap, 0, height as u32, bgra.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS);

        SelectObject(memory, previous);
        DeleteObject(bitmap);
        DeleteDC(memory);
        ReleaseDC(std::ptr::null_mut(), screen);

        if copied == 0 || rows == 0 {
            return Err("Couldn't read the screen".into());
        }
        let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
        for px in bgra.chunks_exact(4) {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
        Ok((width as u32, height as u32, rgb))
    }
}

/// macOS: the built-in screencapture tool (the same Screen Recording permission Minuet already needs for call
/// audio). The temporary file sits in the user's private temp folder for a moment and is deleted right away.
#[cfg(target_os = "macos")]
pub(crate) fn capture_main_screen() -> Result<(u32, u32, Vec<u8>), String> {
    const NEEDS_PERMISSION: &str =
        "Couldn't capture the screen. Allow Minuet in System Settings > Privacy & Security > Screen Recording, then try again.";
    let path = std::env::temp_dir().join(format!("minuet-snapshot-{}-{:08x}.jpg", std::process::id(), rand::random::<u32>()));
    let status = std::process::Command::new("/usr/sbin/screencapture")
        .args(["-x", "-m", "-t", "jpg"])
        .arg(&path)
        .status()
        .map_err(|e| format!("Couldn't run the screen capture: {e}"))?;
    let bytes = std::fs::read(&path);
    let _ = std::fs::remove_file(&path);
    let bytes = match (status.success(), bytes) {
        (true, Ok(bytes)) if !bytes.is_empty() => bytes,
        _ => return Err(NEEDS_PERMISSION.into()),
    };
    let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg)
        .map_err(|e| format!("Couldn't read the screen capture: {e}"))?
        .to_rgb8();
    let (width, height) = image.dimensions();
    Ok((width, height, image.into_raw()))
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(crate) fn capture_main_screen() -> Result<(u32, u32, Vec<u8>), String> {
    Err("Screen snapshots are available on Windows and Mac for now.".into())
}

pub(crate) fn to_jpeg(width: u32, height: u32, rgb: Vec<u8>) -> Result<Vec<u8>, String> {
    let image = image::RgbImage::from_raw(width, height, rgb).ok_or("Screen capture had the wrong size")?;
    let image = if width > MAX_WIDTH {
        let new_height = (height as u64 * MAX_WIDTH as u64 / width as u64) as u32;
        image::imageops::resize(&image, MAX_WIDTH, new_height.max(1), image::imageops::FilterType::Triangle)
    } else {
        image
    };
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82)
        .encode_image(&image)
        .map_err(|e| format!("Couldn't save the snapshot: {e}"))?;
    Ok(out)
}

/// Hides Minuet for a moment so the snapshot shows the meeting, not Minuet.
#[tauri::command]
pub async fn snapshot_capture<R: Runtime>(app: AppHandle<R>, window: tauri::WebviewWindow<R>) -> Result<Snapshot, String> {
    let was_visible = window.is_visible().unwrap_or(true);
    if was_visible {
        let _ = window.hide();
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    }
    let captured = tauri::async_runtime::spawn_blocking(capture_main_screen).await.map_err(|e| e.to_string());
    if was_visible {
        let _ = window.show();
        let _ = window.set_focus();
    }
    let (width, height, rgb) = captured??;
    let jpeg = tauri::async_runtime::spawn_blocking(move || to_jpeg(width, height, rgb))
        .await
        .map_err(|e| e.to_string())??;
    save(&app, &jpeg, None)
}

/// Seals and stores a JPEG, returning its new id.
pub(crate) fn save<R: Runtime>(app: &AppHandle<R>, jpeg: &[u8], text: Option<String>) -> Result<Snapshot, String> {
    let sealed = crate::security::encrypt(jpeg)?;
    let now = chrono::Utc::now();
    let id = format!("{}-{:08x}", now.format("%Y%m%d%H%M%S"), rand::random::<u32>());
    let path = file_for(app, &id)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, sealed).map_err(|e| format!("Couldn't save the snapshot: {e}"))?;
    Ok(Snapshot { id, at: now.to_rfc3339(), text })
}

/// The picture as a data URL for an <img>.
#[tauri::command]
pub async fn snapshot_image<R: Runtime>(app: AppHandle<R>, id: String) -> Result<String, String> {
    let data = std::fs::read(file_for(&app, &id)?).map_err(|_| "Snapshot not found".to_string())?;
    let jpeg = crate::security::decrypt(&data)?;
    Ok(format!("data:image/jpeg;base64,{}", B64.encode(jpeg)))
}

#[tauri::command]
pub async fn snapshot_delete<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    remove(&app, &id);
    Ok(())
}

pub fn remove<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Ok(path) = file_for(app, id) {
        let _ = std::fs::remove_file(path);
    }
}
