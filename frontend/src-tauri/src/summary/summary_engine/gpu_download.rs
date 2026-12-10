// The graphics card copy of the notes engine (llama-helper built with Vulkan, about 60 MB) is no longer in every
// installer: most people write notes on Cloudflare or never use the graphics card. On Windows it is downloaded
// the first time the local notes engine is used (or the graphics card is picked in Settings), from the same
// release folder as the installer, gzipped (about 10 MB). The build pins its SHA-256 (MINUET_GPU_HELPER_SHA256,
// set by the Windows workflow), and a file that doesn't match is thrown away. Builds without the pin (local dev,
// Mac, Linux) never download. A copy shipped next to the app (the Microsoft Store package) is used as is.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{anyhow, Context, Result};
use sha2::{Digest, Sha256};

const PINNED_SHA256: Option<&str> = option_env!("MINUET_GPU_HELPER_SHA256");
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// A gzipped engine bigger than this, or an unpacked one bigger than MAX_UNPACKED, is not the right file.
const MAX_DOWNLOAD: usize = 64 * 1024 * 1024;
const MAX_UNPACKED: u64 = 256 * 1024 * 1024;

static DOWNLOADING: AtomicBool = AtomicBool::new(false);

fn pinned() -> Option<&'static str> {
    PINNED_SHA256.map(str::trim).filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// This build can fetch the graphics card engine.
pub fn available() -> bool {
    cfg!(target_os = "windows") && pinned().is_some()
}

pub fn is_downloading() -> bool {
    DOWNLOADING.load(Ordering::SeqCst)
}

fn folder(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("engines")
}

/// Same file name as the bundled copy used to have, so the installer and startup clean-up (taskkill
/// llama-helper-gpu.exe) still find a running one; one folder per app version.
fn path_for(app_data_dir: &Path) -> PathBuf {
    folder(app_data_dir).join(VERSION).join("llama-helper-gpu.exe")
}

/// The downloaded engine for this version, once it's on disk.
pub fn ready_path(app_data_dir: &Path) -> Option<PathBuf> {
    if !available() {
        return None;
    }
    let path = path_for(app_data_dir);
    path.is_file().then_some(path)
}

fn url() -> String {
    format!("https://downloads.studiko.app/minuet/{VERSION}/llama-helper-gpu-windows.exe.gz")
}

/// Starts the download in the background if this build can fetch it and it isn't here yet.
pub fn ensure_in_background(app_data_dir: &Path) {
    if !available() || ready_path(app_data_dir).is_some() || is_downloading() {
        return;
    }
    let dir = app_data_dir.to_path_buf();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = download(&dir).await {
            log::warn!("Graphics card notes engine download failed: {e}");
        }
    });
}

/// Downloads, checks and installs the engine, and returns its path. A second call while one is running returns
/// an error instead of downloading twice.
pub async fn download(app_data_dir: &Path) -> Result<PathBuf> {
    if let Some(path) = ready_path(app_data_dir) {
        return Ok(path);
    }
    let expected = pinned().ok_or_else(|| anyhow!("this copy of Minuet can't download the graphics card engine"))?;
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err(anyhow!("the graphics card engine is already downloading"));
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            DOWNLOADING.store(false, Ordering::SeqCst);
        }
    }
    let _done = Done;

    log::info!("Downloading the graphics card notes engine");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .context("couldn't start the download")?;
    let response = client.get(url()).send().await.context("couldn't reach downloads.studiko.app")?;
    if !response.status().is_success() {
        return Err(anyhow!("downloads.studiko.app answered {}", response.status()));
    }
    if response.content_length().is_some_and(|len| len as usize > MAX_DOWNLOAD) {
        return Err(anyhow!("the download is larger than expected"));
    }
    let packed = response.bytes().await.context("the download stopped")?;
    if packed.len() > MAX_DOWNLOAD {
        return Err(anyhow!("the download is larger than expected"));
    }

    let unpacked = tauri::async_runtime::spawn_blocking(move || unpack(&packed))
        .await
        .map_err(|e| anyhow!("unpacking stopped: {e}"))??;
    let got = hex(&Sha256::digest(&unpacked));
    if !got.eq_ignore_ascii_case(expected) {
        return Err(anyhow!("the downloaded engine didn't match this version of Minuet, so it was not used"));
    }

    let target = path_for(app_data_dir);
    let parent = target.parent().expect("engine path has a folder");
    std::fs::create_dir_all(parent).context("couldn't make the engines folder")?;
    let partial = target.with_extension("part");
    std::fs::write(&partial, &unpacked).context("couldn't save the engine")?;
    std::fs::rename(&partial, &target).context("couldn't save the engine")?;
    remove_other_versions(app_data_dir);
    log::info!("Graphics card notes engine ready ({} MB)", unpacked.len() / (1024 * 1024));
    Ok(target)
}

fn unpack(packed: &[u8]) -> Result<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(packed)
        .take(MAX_UNPACKED + 1)
        .read_to_end(&mut out)
        .context("the download isn't a valid gzip file")?;
    if out.len() as u64 > MAX_UNPACKED {
        return Err(anyhow!("the unpacked engine is larger than expected"));
    }
    Ok(out)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Engines downloaded by earlier versions are never used again.
fn remove_other_versions(app_data_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(folder(app_data_dir)) else { return };
    for entry in entries.flatten() {
        if entry.file_name() != VERSION && entry.path().is_dir() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn unpacks_gzip_and_refuses_junk() {
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(b"engine bytes").unwrap();
        let packed = gz.finish().unwrap();
        assert_eq!(unpack(&packed).unwrap(), b"engine bytes");
        assert!(unpack(b"not gzip").is_err());
        assert_eq!(hex(&Sha256::digest(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn old_versions_are_removed_and_this_one_kept() {
        let dir = std::env::temp_dir().join(format!("minuet-gpu-dl-{}", std::process::id()));
        std::fs::create_dir_all(folder(&dir).join("0.0.1")).unwrap();
        std::fs::create_dir_all(folder(&dir).join(VERSION)).unwrap();
        remove_other_versions(&dir);
        assert!(!folder(&dir).join("0.0.1").exists());
        assert!(folder(&dir).join(VERSION).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dev_builds_without_a_pin_never_download() {
        if PINNED_SHA256.is_none() {
            assert!(!available());
            assert!(ready_path(Path::new("/nonexistent")).is_none());
        }
    }
}
