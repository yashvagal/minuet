//! Minuet's paid plan: license keys sold through Polar (merchant of record for StudiUp, LLC).
//!
//! The paid plan is on (a build with `MINUET_PAID_PLAN=0` turns it off). Without a key, Minuet runs a 7-day
//! free trial from the first time this version of the app opens; after it, new recordings, imports and notes need
//! a key, while existing meetings stay readable and exportable.
//! Keys are checked against StudiUp LLC's Polar organization (`MINUET_POLAR_ORG_ID` can override it at build
//! time) with Polar's public customer-portal endpoints, which need no secret, so nothing
//! sensitive ships in the app. A checked key stays valid offline for `OFFLINE_GRACE_DAYS`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};

const POLAR_API: &str = "https://api.polar.sh/v1/customer-portal/license-keys";
const FILE: &str = "license.json";
const TRIAL_FILE: &str = "trial.json";
const TRIAL_DAYS: i64 = 7;
const OFFLINE_GRACE_DAYS: i64 = 14;
const RECHECK_HOURS: i64 = 24;

/// StudiUp LLC's Polar organization (public identifier, not a secret). A build-time variable can override it.
const POLAR_ORG_ID: &str = "c8c09d26-5a40-4eff-b566-af85a0922a6d";
const CHECKOUT_URL: &str = "https://buy.polar.sh/polar_cl_qABttIz86yHclX7kNiJCwOmAKJRnw230eYtXZ2XE7HU";

fn org_id() -> Option<&'static str> {
    Some(option_env!("MINUET_POLAR_ORG_ID").filter(|s| !s.trim().is_empty()).unwrap_or(POLAR_ORG_ID))
}

fn paid_plan_on() -> bool {
    !matches!(option_env!("MINUET_PAID_PLAN"), Some("0") | Some("false"))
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

#[derive(Serialize, Deserialize)]
struct Trial {
    /// Unix seconds when this computer's free trial began.
    started_at: i64,
}

/// When the free trial began here, starting it now if it hasn't. Kept encrypted next to the license.
fn trial_started(dir: &Path, at: i64) -> i64 {
    let file = dir.join(TRIAL_FILE);
    if let Some(t) = crate::security::read_secure(&file).and_then(|s| serde_json::from_str::<Trial>(&s).ok()) {
        return t.started_at.min(at);
    }
    let _ = std::fs::create_dir_all(dir);
    let _ = crate::security::write_secure(&file, &serde_json::to_string(&Trial { started_at: at }).unwrap_or_default());
    at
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
    /// "beta" (paid plan off), "active" (good key), "trial" (no key, free trial running) or "needed" (trial over).
    pub plan: &'static str,
    /// Whole days left in the free trial (only while it runs).
    pub trial_days_left: Option<i64>,
    /// Unix seconds when the free trial ends (paid plan on and no good key).
    pub trial_ends_at: Option<i64>,
    pub paid_plan_on: bool,
    pub keys_available: bool,
    pub checkout_url: String,
    pub display_key: Option<String>,
    pub email: Option<String>,
    pub expires_at: Option<String>,
    pub checked_at: Option<i64>,
}

fn status_of(saved: Option<&Saved>, trial_started_at: Option<i64>, at: i64) -> LicenseStatus {
    let good = saved.filter(|s| usable(s, at));
    let trial_ends_at = trial_started_at.filter(|_| good.is_none() && paid_plan_on()).map(|t| t + TRIAL_DAYS * 86_400);
    let plan = if good.is_some() {
        "active"
    } else if !paid_plan_on() {
        "beta"
    } else if trial_ends_at.is_some_and(|end| at < end) {
        "trial"
    } else {
        "needed"
    };
    let trial_days_left = trial_ends_at.filter(|_| plan == "trial").map(|end| (end - at + 86_399) / 86_400);
    LicenseStatus {
        plan,
        trial_days_left,
        trial_ends_at,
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

fn current<R: Runtime>(app: &AppHandle<R>, saved: Option<&Saved>) -> Result<LicenseStatus, String> {
    let dir = app_dir(app)?;
    let at = now();
    let trial = paid_plan_on().then(|| trial_started(&dir, at));
    Ok(status_of(saved, trial, at))
}

#[tauri::command]
pub async fn license_status<R: Runtime>(app: AppHandle<R>) -> Result<LicenseStatus, String> {
    let saved = read(&app_dir(&app)?);
    current(&app, saved.as_ref())
}

/// Called before a new recording, import or set of notes: fine with a key or during the trial.
pub fn require_plan<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let dir = app_dir(app)?;
    let status = current(app, read(&dir).as_ref())?;
    if status.plan == "needed" {
        return Err("Your 7-day free trial has ended. Get Minuet ($10 a month or $96 a year), or add your license key, in Settings > General. Your meetings are all still here.".into());
    }
    Ok(())
}

/// A key pasted from an email often brings spaces, a line break where the mail wrapped it, quotes or
/// invisible characters. Keep only what a key can contain, so those pastes still work.
fn clean_key(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect::<String>()
        .trim_matches('-')
        .to_ascii_uppercase()
}

/// Adds a key bought through Polar: reserves this computer if the product limits computers, otherwise just checks it.
#[tauri::command]
pub async fn license_activate<R: Runtime>(app: AppHandle<R>, key: String) -> Result<LicenseStatus, String> {
    let org = org_id().ok_or("License keys aren't available in this build.")?;
    let key = clean_key(&key);
    if key.len() < 8 || key.len() > 200 {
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
    current(&app, Some(&saved))
}

/// Checks the saved key again (at most once a day unless forced). Offline, the last good answer stands for 14 days.
#[tauri::command]
pub async fn license_refresh<R: Runtime>(app: AppHandle<R>, force: Option<bool>) -> Result<LicenseStatus, String> {
    let dir = app_dir(&app)?;
    let Some(mut saved) = read(&dir) else { return current(&app, None) };
    let Some(org) = org_id() else { return current(&app, Some(&saved)) };
    if !force.unwrap_or(false) && now() - saved.checked_at < RECHECK_HOURS * 3600 {
        return current(&app, Some(&saved));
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
    current(&app, Some(&saved))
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
    current(&app, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(checked_at: i64, expires_at: Option<&str>) -> Saved {
        Saved { key: "MINUET-TEST-KEY".into(), checked_at, expires_at: expires_at.map(str::to_string), ..Default::default() }
    }

    #[test]
    fn seven_day_trial_then_a_key_is_needed() {
        if !paid_plan_on() {
            assert_eq!(status_of(None, Some(0), 1_000_000).plan, "beta");
            return;
        }
        let start = 1_000_000;
        let first_day = status_of(None, Some(start), start);
        assert_eq!((first_day.plan, first_day.trial_days_left), ("trial", Some(7)));
        let last_hour = status_of(None, Some(start), start + 7 * 86_400 - 3600);
        assert_eq!((last_hour.plan, last_hour.trial_days_left), ("trial", Some(1)));
        assert_eq!(status_of(None, Some(start), start + 7 * 86_400).plan, "needed");
        let keyed = status_of(Some(&saved(start + 10 * 86_400, None)), Some(start), start + 10 * 86_400);
        assert_eq!((keyed.plan, keyed.trial_ends_at), ("active", None));
    }

    #[test]
    fn pasted_keys_are_cleaned_up() {
        let key = "MINUET-CBFCE489-920F-4965-AB97-F8DEA72AEE69";
        assert_eq!(clean_key(key), key);
        assert_eq!(clean_key(" \u{200b}\"MINUET-CBFCE489-920F-\n4965-AB97-F8DEA72AEE69\".\n"), key);
        assert_eq!(clean_key("minuet-cbfce489-920f-4965-ab97-f8dea72aee69"), key);
    }

    #[test]
    fn a_checked_key_lasts_two_weeks_offline() {
        let t = 2_000_000_000;
        assert!(usable(&saved(t - 13 * 86_400, None), t));
        assert!(!usable(&saved(t - 15 * 86_400, None), t));
        assert_eq!(status_of(Some(&saved(t, None)), Some(0), t).plan, "active");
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
