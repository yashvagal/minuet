//! Minuet's paid plan: license keys sold through Polar (merchant of record for StudiUp, LLC).
//!
//! During the beta nothing is locked. The paid plan switches on only in builds made with
//! `MINUET_PAID_PLAN=1`. Keys are checked against StudiUp LLC's Polar organization (`MINUET_POLAR_ORG_ID` can
//! override it at build time). Keys are checked with Polar's public customer-portal endpoints, which need no secret, so nothing
//! sensitive ships in the app. A checked key stays valid offline for `OFFLINE_GRACE_DAYS`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};

const POLAR_API: &str = "https://api.polar.sh/v1/customer-portal/license-keys";
const FILE: &str = "license.json";
const OFFLINE_GRACE_DAYS: i64 = 14;
const RECHECK_HOURS: i64 = 24;

/// StudiUp LLC's Polar organization (public identifier, not a secret). A build-time variable can override it.
const POLAR_ORG_ID: &str = "c8c09d26-5a40-4eff-b566-af85a0922a6d";
const CHECKOUT_URL: &str = "https://buy.polar.sh/polar_cl_qABttIz86yHclX7kNiJCwOmAKJRnw230eYtXZ2XE7HU";

fn org_id() -> Option<&'static str> {
    Some(option_env!("MINUET_POLAR_ORG_ID").filter(|s| !s.trim().is_empty()).unwrap_or(POLAR_ORG_ID))
}

fn paid_plan_on() -> bool {
    matches!(option_env!("MINUET_PAID_PLAN"), Some("1") | Some("true"))
}

fn checkout_url() -> &'static str {
    option_env!("MINUET_CHECKOUT_URL").filter(|s| s.starts_with("https://")).unwrap_or(CHECKOUT_URL)
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Saved {
    key: String,
    activation_id: Option<String>,
    display_key: Option<String>,
    email: Option<String>,
    expires_at: Option<String>,
    /// Unix seconds of the last answer from Polar that said the key is good.
    checked_at: i64,
}

fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

fn read(dir: &Path) -> Option<Saved> {
    serde_json::from_str::<Saved>(&crate::security::read_secure(&path(dir))?).ok().filter(|s| !s.key.is_empty())
}

fn write(dir: &Path, s: &Saved) -> Result<(), String> {
    crate::security::write_secure(&path(dir), &serde_json::to_string(s).map_err(|e| e.to_string())?)
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn expired(expires_at: Option<&str>, at: i64) -> bool {
    expires_at
        .and_then(|e| chrono::DateTime::parse_from_rfc3339(e).ok())
        .map(|e| e.timestamp() <= at)
        .unwrap_or(false)
}

/// Whether a saved key still counts: checked recently enough and not past its end date.
fn usable(s: &Saved, at: i64) -> bool {
    at - s.checked_at <= OFFLINE_GRACE_DAYS * 86_400 && !expired(s.expires_at.as_deref(), at)
}

#[derive(Serialize)]
pub struct LicenseStatus {
    /// "beta" (paid plan not started), "active" (good key) or "needed" (paid plan on, no good key).
    pub plan: &'static str,
    pub paid_plan_on: bool,
    pub keys_available: bool,
    pub checkout_url: String,
    pub display_key: Option<String>,
    pub email: Option<String>,
    pub expires_at: Option<String>,
    pub checked_at: Option<i64>,
}

fn status_of(saved: Option<&Saved>, at: i64) -> LicenseStatus {
    let good = saved.filter(|s| usable(s, at));
    let plan = if good.is_some() {
        "active"
    } else if paid_plan_on() {
        "needed"
    } else {
        "beta"
    };
    LicenseStatus {
        plan,
        paid_plan_on: paid_plan_on(),
        keys_available: org_id().is_some(),
        checkout_url: checkout_url().to_string(),
        display_key: saved.and_then(|s| s.display_key.clone()),
        email: saved.and_then(|s| s.email.clone()),
        expires_at: saved.and_then(|s| s.expires_at.clone()),
        checked_at: saved.map(|s| s.checked_at),
    }
}

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("Minuet/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

enum Answer {
    Good(Value),
    Refused(String),
    Unreachable(String),
}

async fn post(endpoint: &str, body: Value) -> Answer {
    let client = match http() {
        Ok(c) => c,
        Err(e) => return Answer::Unreachable(e),
    };
    let r = match client.post(format!("{POLAR_API}/{endpoint}")).json(&body).send().await {
        Ok(r) => r,
        Err(e) => return Answer::Unreachable(format!("Couldn't reach the license server: {e}")),
    };
    let status = r.status().as_u16();
    let v: Value = r.json().await.unwrap_or(Value::Null);
    match status {
        200 => Answer::Good(v),
        403 | 404 => Answer::Refused(refusal(status, &v)),
        _ => Answer::Unreachable(format!("The license server answered with an error ({status})")),
    }
}

fn refusal(status: u16, v: &Value) -> String {
    let detail = v.get("detail").and_then(Value::as_str).unwrap_or("").to_lowercase();
    if detail.contains("limit") {
        "This key is already in use on its maximum number of computers. Remove it from one of them first.".into()
    } else if status == 404 {
        "That key wasn't found, or it has expired or been revoked.".into()
    } else {
        "That key can't be used on this computer.".into()
    }
}

fn computer_label() -> String {
    let host = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
    let os = if cfg!(target_os = "macos") { "Mac" } else if cfg!(windows) { "Windows" } else { "Linux" };
    if host.trim().is_empty() {
        format!("Minuet on {os}")
    } else {
        format!("Minuet on {host} ({os})")
    }
}

fn saved_from(key: &str, activation_id: Option<String>, lk: &Value) -> Saved {
    Saved {
        key: key.to_string(),
        activation_id,
        display_key: lk.get("display_key").and_then(Value::as_str).map(str::to_string),
        email: lk.pointer("/customer/email").and_then(Value::as_str).map(str::to_string),
        expires_at: lk.get("expires_at").and_then(Value::as_str).map(str::to_string),
        checked_at: now(),
    }
}

fn app_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn license_status<R: Runtime>(app: AppHandle<R>) -> Result<LicenseStatus, String> {
    Ok(status_of(read(&app_dir(&app)?).as_ref(), now()))
}

/// Adds a key bought through Polar: reserves this computer if the product limits computers, otherwise just checks it.
#[tauri::command]
pub async fn license_activate<R: Runtime>(app: AppHandle<R>, key: String) -> Result<LicenseStatus, String> {
    let org = org_id().ok_or("License keys aren't available yet. Minuet is free during the beta.")?;
    let key = key.trim().to_string();
    if key.len() < 8 || key.len() > 200 || key.chars().any(char::is_whitespace) {
        return Err("That doesn't look like a Minuet license key. Copy it from your purchase email.".into());
    }
    let saved = match post("activate", json!({ "key": key, "organization_id": org, "label": computer_label() })).await {
        Answer::Good(v) => {
            let id = v.get("id").and_then(Value::as_str).map(str::to_string);
            saved_from(&key, id, v.get("license_key").unwrap_or(&Value::Null))
        }
        // Keys without per-computer limits can't be activated; checking them is enough.
        Answer::Refused(msg) if !msg.contains("maximum") => match post("validate", json!({ "key": key, "organization_id": org })).await {
            Answer::Good(v) => saved_from(&key, None, &v),
            Answer::Refused(m) | Answer::Unreachable(m) => return Err(m),
        },
        Answer::Refused(m) | Answer::Unreachable(m) => return Err(m),
    };
    let dir = app_dir(&app)?;
    write(&dir, &saved)?;
    crate::assistant::audit::record(&app, "license_added", saved.display_key.as_deref().unwrap_or("license key"));
    Ok(status_of(Some(&saved), now()))
}

/// Checks the saved key again (at most once a day unless forced). Offline, the last good answer stands for 14 days.
#[tauri::command]
pub async fn license_refresh<R: Runtime>(app: AppHandle<R>, force: Option<bool>) -> Result<LicenseStatus, String> {
    let dir = app_dir(&app)?;
    let Some(mut saved) = read(&dir) else { return Ok(status_of(None, now())) };
    let Some(org) = org_id() else { return Ok(status_of(Some(&saved), now())) };
    if !force.unwrap_or(false) && now() - saved.checked_at < RECHECK_HOURS * 3600 {
        return Ok(status_of(Some(&saved), now()));
    }
    let mut body = json!({ "key": saved.key, "organization_id": org });
    if let Some(id) = &saved.activation_id {
        body["activation_id"] = json!(id);
    }
    match post("validate", body).await {
        Answer::Good(v) => {
            saved.checked_at = now();
            saved.expires_at = v.get("expires_at").and_then(Value::as_str).map(str::to_string);
            write(&dir, &saved)?;
        }
        Answer::Refused(_) => {
            saved.checked_at = 0;
            write(&dir, &saved)?;
        }
        Answer::Unreachable(_) => {}
    }
    Ok(status_of(Some(&saved), now()))
}

/// Frees this computer's slot and forgets the key here.
#[tauri::command]
pub async fn license_remove<R: Runtime>(app: AppHandle<R>) -> Result<LicenseStatus, String> {
    let dir = app_dir(&app)?;
    if let (Some(saved), Some(org)) = (read(&dir), org_id()) {
        if let Some(id) = &saved.activation_id {
            let _ = post("deactivate", json!({ "key": saved.key, "organization_id": org, "activation_id": id })).await;
        }
    }
    let _ = std::fs::remove_file(path(&dir));
    crate::assistant::audit::record(&app, "license_removed", "");
    Ok(status_of(None, now()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(checked_at: i64, expires_at: Option<&str>) -> Saved {
        Saved { key: "MINUET-TEST-KEY".into(), checked_at, expires_at: expires_at.map(str::to_string), ..Default::default() }
    }

    #[test]
    fn beta_unless_the_paid_plan_is_switched_on() {
        let s = status_of(None, 1_000_000);
        assert_eq!(s.plan, if paid_plan_on() { "needed" } else { "beta" });
    }

    #[test]
    fn a_checked_key_lasts_two_weeks_offline() {
        let t = 2_000_000_000;
        assert!(usable(&saved(t - 13 * 86_400, None), t));
        assert!(!usable(&saved(t - 15 * 86_400, None), t));
        assert_eq!(status_of(Some(&saved(t, None)), t).plan, "active");
    }

    #[test]
    fn an_expired_key_stops_counting() {
        let t = chrono::DateTime::parse_from_rfc3339("2027-02-01T00:00:00Z").unwrap().timestamp();
        assert!(!usable(&saved(t, Some("2027-01-31T00:00:00Z")), t));
        assert!(usable(&saved(t, Some("2027-03-01T00:00:00Z")), t));
    }

    #[test]
    fn refusals_read_plainly() {
        assert!(refusal(403, &json!({ "detail": "License key activation limit reached" })).contains("maximum"));
        assert!(refusal(404, &Value::Null).contains("wasn't found"));
    }
}
