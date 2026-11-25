//! Where the data key lives. Windows and macOS: the OS credential store, tied to the user's
//! sign-in. Elsewhere: a key file readable only by the user.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use tauri::{AppHandle, Manager, Runtime};

#[cfg(any(target_os = "windows", target_os = "macos"))]
const SERVICE: &str = "app.minuet.desktop";
#[cfg(any(target_os = "windows", target_os = "macos"))]
const ACCOUNT: &str = "minuet-data-key";

fn decode(text: &str) -> Result<[u8; 32], String> {
    let bytes = B64.decode(text.trim()).map_err(|_| "The stored encryption key is damaged".to_string())?;
    bytes.try_into().map_err(|_| "The stored encryption key has the wrong length".to_string())
}

fn new_key() -> [u8; 32] {
    let mut key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut key);
    key
}

/// True when Minuet already has data that only the old key can open, so a new key must not be made.
fn has_encrypted_data<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Ok(dir) = app.path().app_data_dir() else { return false };
    let db = dir.join("meeting_minutes.sqlite");
    match std::fs::read(&db) {
        Ok(bytes) => bytes.len() > 16 && !bytes.starts_with(b"SQLite format 3\0"),
        Err(_) => false,
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn get_or_create_key<R: Runtime>(app: &AppHandle<R>) -> Result<[u8; 32], String> {
    let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("Credential store unavailable: {e}"))?;
    match entry.get_password() {
        Ok(stored) => decode(&stored),
        Err(keyring::Error::NoEntry) => {
            if has_encrypted_data(app) {
                return Err(
                    "Minuet's encryption key is missing from this computer's credential store, so your encrypted meetings can't be opened. Nothing was changed.".into(),
                );
            }
            let key = new_key();
            entry
                .set_password(&B64.encode(key))
                .map_err(|e| format!("Couldn't save the encryption key: {e}"))?;
            log::info!("Created a new data key in the credential store");
            Ok(key)
        }
        Err(e) => Err(format!("Couldn't read the encryption key: {e}")),
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn get_or_create_key<R: Runtime>(app: &AppHandle<R>) -> Result<[u8; 32], String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = dir.join(".minuet-data-key");
    if let Ok(text) = std::fs::read_to_string(&path) {
        return decode(&text);
    }
    if has_encrypted_data(app) {
        return Err("Minuet's encryption key file is missing, so your encrypted meetings can't be opened.".into());
    }
    let key = new_key();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, B64.encode(key)).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(key)
}

/// A small value kept next to the data key (the activity log's latest entry marker).
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn get_value<R: Runtime>(_app: &AppHandle<R>, account: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, account).ok()?.get_password().ok()
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn set_value<R: Runtime>(_app: &AppHandle<R>, account: &str, value: &str) -> Result<(), String> {
    keyring::Entry::new(SERVICE, account)
        .and_then(|entry| entry.set_password(value))
        .map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn get_value<R: Runtime>(app: &AppHandle<R>, account: &str) -> Option<String> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::read_to_string(dir.join(format!(".{account}"))).ok()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn set_value<R: Runtime>(app: &AppHandle<R>, account: &str, value: &str) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = dir.join(format!(".{account}"));
    std::fs::write(&path, value).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}
