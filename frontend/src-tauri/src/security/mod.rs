//! Encryption at rest for Minuet's own files.
//!
//! One random 256-bit data key per user, kept in the operating system's credential store
//! (Windows Credential Manager, macOS Keychain). It encrypts:
//! - the meeting database, through SQLCipher (see `database::manager`);
//! - the app's JSON files (workspace, dictation settings and history, integrations, activity log),
//!   with AES-256-GCM through `read_secure` / `write_secure`.
//!
//! Files written before encryption are read as plain text once and rewritten encrypted.

pub mod keystore;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use std::path::Path;
use std::sync::OnceLock;
use tauri::{AppHandle, Runtime};

const MAGIC: &[u8] = b"MNENC1";
const NONCE_LEN: usize = 12;
/// Prefix for one encrypted line in an append-only file.
const LINE_PREFIX: &str = "enc1:";

static KEY: OnceLock<[u8; 32]> = OnceLock::new();

/// Loads (or creates) the data key. Called once at startup, before the database opens.
pub fn init<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if KEY.get().is_some() {
        return Ok(());
    }
    let key = keystore::get_or_create_key(app)?;
    let _ = KEY.set(key);
    Ok(())
}

fn key() -> Option<&'static [u8; 32]> {
    KEY.get()
}

/// Key in the hex form SQLCipher takes for a raw key: x'....'
pub fn sqlcipher_key_literal() -> Option<String> {
    key().map(|k| {
        let hex: String = k.iter().map(|b| format!("{b:02x}")).collect();
        format!("\"x'{hex}'\"")
    })
}

pub fn encrypt(plain: &[u8]) -> Result<Vec<u8>, String> {
    let key = key().ok_or("Encryption key is not loaded")?;
    encrypt_with(key, plain)
}

fn encrypt_with(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let mut nonce = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let sealed = cipher
        .encrypt(Nonce::from_slice(&nonce), plain)
        .map_err(|_| "Encryption failed".to_string())?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + sealed.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// Decrypts data written by `encrypt`. Data without the marker is returned as is (written before encryption).
pub fn decrypt(data: &[u8]) -> Result<Vec<u8>, String> {
    if !data.starts_with(MAGIC) {
        return Ok(data.to_vec());
    }
    let key = key().ok_or("Encryption key is not loaded")?;
    decrypt_with(key, data)
}

fn decrypt_with(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < MAGIC.len() + NONCE_LEN + 16 {
        return Err("Encrypted file is truncated".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let nonce = &data[MAGIC.len()..MAGIC.len() + NONCE_LEN];
    cipher
        .decrypt(Nonce::from_slice(nonce), &data[MAGIC.len() + NONCE_LEN..])
        .map_err(|_| "Could not decrypt (wrong key or damaged file)".to_string())
}

pub fn is_encrypted(data: &[u8]) -> bool {
    data.starts_with(MAGIC)
}

/// Reads a text file that may be encrypted. None when the file is missing or unreadable.
pub fn read_secure(path: &Path) -> Option<String> {
    let data = std::fs::read(path).ok()?;
    match decrypt(&data) {
        Ok(plain) => String::from_utf8(plain).ok(),
        Err(e) => {
            log::error!("Could not read {}: {e}", path.display());
            None
        }
    }
}

/// Writes a text file encrypted, through a temporary file so a crash never leaves half a file.
/// Without a loaded key (unit tests, or before startup finishes) it writes plain text.
pub fn write_secure(path: &Path, text: &str) -> Result<(), String> {
    let sealed = if key().is_some() { encrypt(text.as_bytes())? } else { text.as_bytes().to_vec() };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp-enc");
    std::fs::write(&tmp, sealed).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// One encrypted line for an append-only file.
pub fn seal_line(text: &str) -> Result<String, String> {
    if key().is_none() {
        return Ok(text.to_string());
    }
    Ok(format!("{LINE_PREFIX}{}", B64.encode(encrypt(text.as_bytes())?)))
}

/// Reverses `seal_line`; plain lines (written before encryption) pass through.
pub fn open_line(line: &str) -> Option<String> {
    match line.strip_prefix(LINE_PREFIX) {
        None => Some(line.to_string()),
        Some(encoded) => {
            let data = B64.decode(encoded.trim()).ok()?;
            String::from_utf8(decrypt(&data).ok()?).ok()
        }
    }
}

/// Rewrites Minuet's own plain-text files encrypted, once. Safe to run on every start.
pub fn migrate_plain_files<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Manager;
    if key().is_none() {
        return;
    }
    let mut files = Vec::new();
    if let Ok(dir) = app.path().app_data_dir() {
        files.extend(["dictation-history.json", "integrations.json", "workspace.enc"].map(|f| dir.join(f)));
    }
    if let Ok(dir) = app.path().app_config_dir() {
        files.push(dir.join("dictation.json"));
    }
    for path in files {
        let Ok(data) = std::fs::read(&path) else { continue };
        if data.is_empty() || is_encrypted(&data) {
            continue;
        }
        match String::from_utf8(data) {
            Ok(text) => match write_secure(&path, &text) {
                Ok(()) => log::info!("Encrypted {}", path.display()),
                Err(e) => log::warn!("Could not encrypt {}: {e}", path.display()),
            },
            Err(_) => log::warn!("Skipped {} (not text)", path.display()),
        }
    }
    // The activity log is append-only, so each plain line is sealed in place.
    if let Ok(dir) = app.path().app_data_dir() {
        let log_path = dir.join("activity-log.jsonl");
        if let Ok(text) = std::fs::read_to_string(&log_path) {
            if text.lines().any(|l| !l.trim().is_empty() && !l.starts_with(LINE_PREFIX)) {
                let sealed: Vec<String> = text
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .map(|l| if l.starts_with(LINE_PREFIX) { Ok(l.to_string()) } else { seal_line(l) })
                    .collect::<Result<_, _>>()
                    .unwrap_or_default();
                if !sealed.is_empty() {
                    let tmp = log_path.with_extension("tmp-enc");
                    if std::fs::write(&tmp, sealed.join("\n") + "\n").is_ok() {
                        let _ = std::fs::rename(&tmp, &log_path);
                    }
                }
            }
        }
    }
}

/// A separate key for the webview's crash-recovery store, derived so the main key never leaves Rust.
#[tauri::command]
pub fn security_recovery_key() -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let key = key().ok_or("Encryption key is not loaded")?;
    let mut hasher = Sha256::new();
    hasher.update(key);
    hasher.update(b"minuet-recovery-store-v1");
    Ok(B64.encode(hasher.finalize()))
}

#[derive(serde::Serialize)]
pub struct SecurityStatus {
    pub database_encrypted: bool,
    pub files_encrypted: bool,
    pub key_store: &'static str,
}

/// What is encrypted on this computer, for Settings > Privacy.
#[tauri::command]
pub fn security_status() -> SecurityStatus {
    SecurityStatus {
        database_encrypted: crate::database::manager::DATABASE_ENCRYPTED.load(std::sync::atomic::Ordering::Relaxed),
        files_encrypted: key().is_some(),
        key_store: if cfg!(target_os = "windows") {
            "Windows Credential Manager"
        } else if cfg!(target_os = "macos") {
            "macOS Keychain"
        } else {
            "a private key file"
        },
    }
}

#[derive(serde::Serialize)]
pub struct UnlockResult {
    pub unlocked: bool,
    /// Why it could not unlock, in plain words, when not unlocked.
    pub message: Option<String>,
}

/// Asks Windows Hello (PIN, face or fingerprint) or, on a Mac, Touch ID or the Mac's password to confirm it's the signed-in user.
#[tauri::command]
pub async fn security_unlock<R: Runtime>(window: tauri::WebviewWindow<R>) -> Result<UnlockResult, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        return tauri::async_runtime::spawn_blocking(move || windows_hello(hwnd, "Unlock Minuet"))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        return tauri::async_runtime::spawn_blocking(|| touch_id("unlock Minuet"))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[allow(unreachable_code)]
    {
        let _ = window;
        Ok(UnlockResult { unlocked: false, message: Some("App lock needs Windows Hello or Touch ID, which this computer doesn't have.".into()) })
    }
}

/// Touch ID, or the Mac's login password when Touch ID isn't available. Blocks until answered, so it runs off the main thread.
#[cfg(target_os = "macos")]
fn touch_id(reason: &str) -> Result<UnlockResult, String> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};
    use std::sync::mpsc;
    use std::time::Duration;

    // SAFETY: the context lives for this call; the reply block only sends on a channel it owns.
    unsafe {
        let context = LAContext::new();
        if context.canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthentication).is_err() {
            return Ok(UnlockResult {
                unlocked: false,
                message: Some("This Mac has no login password or Touch ID set up. Add one in System Settings > Touch ID & Password.".into()),
            });
        }
        let (tx, rx) = mpsc::channel::<bool>();
        let reply = RcBlock::new(move |ok: Bool, _error: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(reason), &reply);
        let verified = rx.recv_timeout(Duration::from_secs(180)).unwrap_or(false);
        Ok(if verified {
            UnlockResult { unlocked: true, message: None }
        } else {
            UnlockResult { unlocked: false, message: Some("Not verified. Try again.".into()) }
        })
    }
}

#[cfg(target_os = "windows")]
fn windows_hello(hwnd: isize, message: &str) -> Result<UnlockResult, String> {
    use windows::core::{factory, HSTRING};
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

    let availability = UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.get())
        .map_err(|e| e.to_string())?;
    if availability != UserConsentVerifierAvailability::Available {
        return Ok(UnlockResult {
            unlocked: false,
            message: Some("Windows Hello isn't set up. Add a PIN, face or fingerprint in Windows Settings > Accounts > Sign-in options.".into()),
        });
    }
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(|e| e.to_string())?;
    // SAFETY: hwnd is Minuet's own live window handle; the message string outlives the call.
    let op: windows_future::IAsyncOperation<UserConsentVerificationResult> =
        unsafe { interop.RequestVerificationForWindowAsync(HWND(hwnd as *mut core::ffi::c_void), &HSTRING::from(message)) }
            .map_err(|e| e.to_string())?;
    let result = op.get().map_err(|e| e.to_string())?;
    Ok(if result == UserConsentVerificationResult::Verified {
        UnlockResult { unlocked: true, message: None }
    } else {
        UnlockResult { unlocked: false, message: Some("Not verified. Try again.".into()) }
    })
}

/// A native error box for failures before the window exists (Windows); a log line elsewhere.
pub fn fatal_message(title: &str, text: &str) {
    log::error!("{title}: {text}");
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (title, text) = (wide(title), wide(text));
        // SAFETY: both buffers are NUL-terminated and outlive the call.
        unsafe {
            MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_rejects_wrong_key() {
        let key = [7u8; 32];
        let sealed = encrypt_with(&key, b"meeting notes").unwrap();
        assert!(is_encrypted(&sealed));
        assert_eq!(decrypt_with(&key, &sealed).unwrap(), b"meeting notes");
        assert!(decrypt_with(&[8u8; 32], &sealed).is_err());
        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 1;
        assert!(decrypt_with(&key, &tampered).is_err());
    }
}
