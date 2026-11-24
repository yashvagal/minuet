use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqlitePoolOptions};
use sqlx::{Connection, Result, Sqlite, SqlitePool, Transaction};
use std::fs;
use std::path::Path;
use tauri::Manager;

/// Whether the open database is SQLCipher-encrypted; shown in Settings > Privacy.
pub static DATABASE_ENCRYPTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Clone)]
pub struct DatabaseManager {
    pool: SqlitePool,
}

impl DatabaseManager {
    pub async fn new(tauri_db_path: &str, backend_db_path: &str) -> Result<Self> {
        if let Some(parent_dir) = Path::new(tauri_db_path).parent() {
            if !parent_dir.exists() {
                fs::create_dir_all(parent_dir).map_err(|e| sqlx::Error::Io(e))?;
            }
        }

        if !Path::new(tauri_db_path).exists() {
            if Path::new(backend_db_path).exists() {
                log::info!(
                    "Copying database from {} to {}",
                    backend_db_path,
                    tauri_db_path
                );
                fs::copy(backend_db_path, tauri_db_path).map_err(|e| sqlx::Error::Io(e))?;
            } else {
                log::info!("Creating encrypted database at {}", tauri_db_path);
            }
        }

        let mut key = crate::security::sqlcipher_key_literal();
        if let Some(k) = key.clone() {
            if let Err(e) = Self::encrypt_if_plain(tauri_db_path, &k).await {
                // Keep the app usable on the plain file rather than locking the user out; retried next start.
                log::error!("Database encryption failed, opening unencrypted for now: {e}");
                key = None;
            }
        } else {
            log::warn!("No data key loaded; the meeting database stays unencrypted");
        }

        let mut options = SqliteConnectOptions::new().filename(tauri_db_path).create_if_missing(true);
        if let Some(key) = &key {
            options = options.pragma("key", key.clone());
        }
        let pool = SqlitePoolOptions::new().connect_with(options).await?;
        let cipher: Option<String> = sqlx::query_scalar("PRAGMA cipher_version").fetch_optional(&pool).await.ok().flatten();
        DATABASE_ENCRYPTED.store(key.is_some() && cipher.is_some(), std::sync::atomic::Ordering::Relaxed);
        log::info!("Meeting database encryption: {}", if key.is_some() && cipher.is_some() { "on (SQLCipher)" } else { "off" });

        sqlx::migrate!("./migrations").run(&pool).await?;

        Ok(DatabaseManager { pool })
    }

    /// Converts a plain SQLite file into an SQLCipher one with the same contents, once.
    /// The plain copy is removed only after the encrypted copy opens and holds the same tables.
    async fn encrypt_if_plain(path: &str, key: &str) -> Result<()> {
        let header = match fs::read(path) {
            Ok(bytes) => bytes.into_iter().take(16).collect::<Vec<u8>>(),
            Err(_) => return Ok(()),
        };
        if header.as_slice() != b"SQLite format 3\0" {
            return Ok(()); // empty, or already encrypted
        }
        log::info!("Encrypting the meeting database (one-time)");
        let encrypted_path = format!("{path}.encrypting");
        let _ = fs::remove_file(&encrypted_path);
        let quoted = encrypted_path.replace('\'', "''");

        let mut plain = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path).create_if_missing(true)).await?;
        let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&mut plain).await;
        let tables: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master").fetch_one(&mut plain).await?;
        sqlx::query(&format!("ATTACH DATABASE '{quoted}' AS encrypted KEY {key}")).execute(&mut plain).await?;
        sqlx::query("SELECT sqlcipher_export('encrypted')").fetch_all(&mut plain).await?;
        sqlx::query("DETACH DATABASE encrypted").execute(&mut plain).await?;
        plain.close().await?;

        let mut check = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&encrypted_path).pragma("key", key.to_string())).await?;
        let copied: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master").fetch_one(&mut check).await?;
        check.close().await?;
        if copied != tables {
            let _ = fs::remove_file(&encrypted_path);
            return Err(sqlx::Error::Protocol(format!("Encrypted copy has {copied} of {tables} tables; kept the original")));
        }

        let old = format!("{path}.plain-old");
        fs::rename(path, &old).map_err(sqlx::Error::Io)?;
        if let Err(e) = fs::rename(&encrypted_path, path) {
            let _ = fs::rename(&old, path);
            return Err(sqlx::Error::Io(e));
        }
        for leftover in [old, format!("{path}-wal"), format!("{path}-shm")] {
            let _ = fs::remove_file(leftover);
        }
        log::info!("Meeting database encrypted");
        Ok(())
    }

    // NOTE: So for the first time users they needs to start the application
    // after they can just delete the existing .sqlite file and then copy the existing .db file to
    // the current app dir, So the system detects legacy db and copy it and starts with that data
    // (Newly created .sqlite with the copied content from .db)
    pub async fn new_from_app_handle(app_handle: &tauri::AppHandle) -> Result<Self> {
        // Resolve the app's data directory
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");
        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Define database paths
        let tauri_db_path = app_data_dir
            .join("meeting_minutes.sqlite")
            .to_string_lossy()
            .to_string();
        // Legacy backend DB path (for auto-migration if exists)
        let backend_db_path = app_data_dir
            .join("meeting_minutes.db")
            .to_string_lossy()
            .to_string();

        // WAL file paths for defensive cleanup
        let wal_path = app_data_dir.join("meeting_minutes.sqlite-wal");
        let shm_path = app_data_dir.join("meeting_minutes.sqlite-shm");

        log::info!("Tauri DB path: {}", tauri_db_path);
        log::info!("Legacy backend DB path: {}", backend_db_path);

        // Try to open database with defensive WAL handling
        match Self::new(&tauri_db_path, &backend_db_path).await {
            Ok(db_manager) => {
                log::info!("Database opened successfully");
                Ok(db_manager)
            }
            Err(e) => {
                // Check if error is due to corrupted WAL file
                let error_msg = e.to_string();
                if error_msg.contains("malformed") || error_msg.contains("corrupt") {
                    log::warn!("Database appears corrupted, likely due to orphaned WAL file. Attempting recovery...");
                    log::warn!("Error details: {}", error_msg);

                    // Delete potentially corrupted WAL/SHM files
                    if wal_path.exists() {
                        match fs::remove_file(&wal_path) {
                            Ok(_) => log::info!("Removed orphaned WAL file: {:?}", wal_path),
                            Err(e) => log::warn!("Failed to remove WAL file: {}", e),
                        }
                    }
                    if shm_path.exists() {
                        match fs::remove_file(&shm_path) {
                            Ok(_) => log::info!("Removed orphaned SHM file: {:?}", shm_path),
                            Err(e) => log::warn!("Failed to remove SHM file: {}", e),
                        }
                    }

                    // Retry connection without WAL files
                    log::info!("Retrying database connection after WAL cleanup...");
                    match Self::new(&tauri_db_path, &backend_db_path).await {
                        Ok(db_manager) => {
                            log::info!("Database opened successfully after WAL recovery");
                            Ok(db_manager)
                        }
                        Err(retry_err) => {
                            log::error!("Database connection failed even after WAL cleanup: {}", retry_err);
                            Err(retry_err)
                        }
                    }
                } else {
                    // Not a WAL-related error, propagate original error
                    log::error!("Database connection failed: {}", error_msg);
                    Err(e)
                }
            }
        }
    }

    /// Check if this is the first launch (sqlite database doesn't exist yet)
    pub async fn is_first_launch(app_handle: &tauri::AppHandle) -> Result<bool> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        let tauri_db_path = app_data_dir.join("meeting_minutes.sqlite");

        Ok(!tauri_db_path.exists())
    }

    /// Import a legacy database from the specified path and initialize
    pub async fn import_legacy_database(
        app_handle: &tauri::AppHandle,
        legacy_db_path: &str,
    ) -> Result<Self> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Copy legacy database to app data directory as meeting_minutes.db
        let target_legacy_path = app_data_dir.join("meeting_minutes.db");
        log::info!(
            "Copying legacy database from {} to {}",
            legacy_db_path,
            target_legacy_path.display()
        );

        fs::copy(legacy_db_path, &target_legacy_path).map_err(|e| sqlx::Error::Io(e))?;

        // Now use the standard initialization which will detect and migrate the legacy db
        Self::new_from_app_handle(app_handle).await
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn with_transaction<T, F, Fut>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Transaction<'_, Sqlite>) -> Fut,
        Fut: std::future::Future<Output = Result<T>>,
    {
        let mut tx = self.pool.begin().await?;
        let result = f(&mut tx).await;

        match result {
            Ok(val) => {
                tx.commit().await?;
                Ok(val)
            }
            Err(err) => {
                tx.rollback().await?;
                Err(err)
            }
        }
    }

    /// Cleanup database connection and checkpoint WAL
    /// This should be called on application shutdown to ensure:
    /// - All WAL changes are written to the main database file
    /// - The .wal and .shm files are deleted
    /// - Connection pool is gracefully closed
    pub async fn cleanup(&self) -> Result<()> {
        log::info!("Starting database cleanup...");

        // Force checkpoint of WAL to main database file and remove WAL file
        // TRUNCATE mode: checkpoints all pages AND deletes the WAL file
        match sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.pool)
            .await
        {
            Ok(_) => log::info!("WAL checkpoint completed successfully"),
            Err(e) => log::warn!("WAL checkpoint failed (non-fatal): {}", e),
        }

        // Close the connection pool gracefully
        self.pool.close().await;
        log::info!("Database connection pool closed");

        Ok(())
    }
}
