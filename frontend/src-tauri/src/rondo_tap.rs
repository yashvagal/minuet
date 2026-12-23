//! Rondo live captions: Minuet is the "tap" for a Rondo call. Rondo sends each person's microphone as its own
//! 16 kHz stream (so speaker names are exact and no bot joins the call); Minuet transcribes each one locally and
//! sends caption lines back, which Rondo shows to everyone and saves as a transcript. When the call ends the
//! lines are saved here as a normal meeting and the usual notes are written.
//!
//! Protocol (yashvagal/Rondo src/worker/room.ts, tap section):
//! - connect wss://rondo.studiko.app/tap/<room>?t=<token> (token: 8 hours, this room, tap only; a secret);
//! - from Rondo: JSON {"t":"speakers","speakers":[{"index":1,"pid":"h..","name":"Yash"}]} and binary frames
//!   [speaker index u16 LE][PCM s16le 16 kHz mono], about 20 ms each;
//! - to Rondo: {"t":"caption","index":1,"text":"...","final":false|true}.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::{mpsc, watch, Notify};
use tokio_tungstenite::tungstenite::Message;

pub const SAMPLE_RATE: usize = 16_000;
const RONDO_HOST: &str = "rondo.studiko.app";

// ---------------------------------------------------------------------------------------------------------
// Links

/// A tap link from Rondo. The token is kept in memory only and never logged or sent to the web view.
#[derive(Clone)]
pub struct TapLink {
    pub base_url: String,
    pub room: String,
    pub title: String,
    token: String,
}

impl std::fmt::Debug for TapLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TapLink").field("room", &self.room).field("title", &self.title).field("token", &"[hidden]").finish()
    }
}

impl TapLink {
    fn connect_url(&self) -> String {
        let mut url = url::Url::parse(&self.base_url).expect("validated");
        url.query_pairs_mut().append_pair("t", &self.token);
        url.to_string()
    }
}

fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 4096 && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'=' | b'~'))
}

/// Only Rondo's own tap address is accepted, so a link from anywhere else can't point Minuet at another server.
fn validate_tap_url(raw: &str) -> Result<(String, String), String> {
    let url = url::Url::parse(raw.trim()).map_err(|_| "That isn't a Rondo captions link.".to_string())?;
    let local_dev = cfg!(debug_assertions)
        && url.scheme() == "ws"
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"));
    if !(local_dev || (url.scheme() == "wss" && url.host_str() == Some(RONDO_HOST))) {
        return Err("Captions links have to come from rondo.studiko.app.".into());
    }
    let mut parts = url.path_segments().map(|p| p.collect::<Vec<_>>()).unwrap_or_default();
    parts.retain(|p| !p.is_empty());
    let room = match parts.as_slice() {
        ["tap", room] if !room.is_empty() && room.len() <= 64 && room.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') => room.to_string(),
        _ => return Err("That isn't a Rondo captions link.".into()),
    };
    let mut base = url.clone();
    base.set_query(None);
    base.set_fragment(None);
    Ok((base.to_string(), room))
}

fn clean_title(t: Option<&str>) -> String {
    let t: String = t.unwrap_or("").chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(120).collect();
    if t.is_empty() { "Rondo call".into() } else { t }
}

/// Reads a minuet://rondo?url=..&token=..&title=.. link, or the JSON Rondo's Copy button gives
/// ({url, token} with optional title and deepLink).
pub fn parse_link(input: &str) -> Result<TapLink, String> {
    let input = input.trim();
    if input.starts_with('{') {
        #[derive(Deserialize)]
        struct Pasted {
            url: Option<String>,
            token: Option<String>,
            title: Option<String>,
            #[serde(rename = "deepLink")]
            deep_link: Option<String>,
        }
        let p: Pasted = serde_json::from_str(input).map_err(|_| "That isn't a Rondo captions link.".to_string())?;
        if let (Some(url), Some(token)) = (p.url.as_deref(), p.token.as_deref()) {
            let (base_url, room) = validate_tap_url(url)?;
            if !valid_token(token) {
                return Err("The captions link is missing its key. Copy it again in Rondo.".into());
            }
            let title = p.title.or_else(|| p.deep_link.as_deref().and_then(|d| parse_link(d).ok()).map(|l| l.title));
            return Ok(TapLink { base_url, room, title: clean_title(title.as_deref()), token: token.to_string() });
        }
        if let Some(d) = p.deep_link {
            return parse_link(&d);
        }
        return Err("That isn't a Rondo captions link.".into());
    }
    let url = url::Url::parse(input).map_err(|_| "That isn't a Rondo captions link.".to_string())?;
    if url.scheme() != "minuet" || url.host_str() != Some("rondo") {
        return Err("That isn't a Rondo captions link.".into());
    }
    let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
    let (base_url, room) = validate_tap_url(q.get("url").map(String::as_str).unwrap_or(""))?;
    let token = q.get("token").cloned().unwrap_or_default();
    if !valid_token(&token) {
        return Err("The captions link is missing its key. Copy it again in Rondo.".into());
    }
    Ok(TapLink { base_url, room, title: clean_title(q.get("title").map(String::as_str)), token })
}

// ---------------------------------------------------------------------------------------------------------
// Frames and speakers

pub fn parse_frame(bytes: &[u8]) -> Option<(u16, Vec<f32>)> {
    if bytes.len() < 4 {
        return None;
    }
    let index = u16::from_le_bytes([bytes[0], bytes[1]]);
    let samples = bytes[2..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
    Some((index, samples))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Speaker {
    pub index: u16,
    #[serde(default)]
    pub pid: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Deserialize)]
struct ServerMessage {
    t: String,
    #[serde(default)]
    speakers: Vec<Speaker>,
}

// ---------------------------------------------------------------------------------------------------------
// Speech splitter, one per person. Each Rondo stream is one person's microphone (already cleaned by WebRTC),
// so a level-based splitter with a quiet-time hangover is enough and needs no model per speaker.

const FRAME: usize = SAMPLE_RATE / 50; // 20 ms
const PRE_ROLL: usize = SAMPLE_RATE * 3 / 10;
const HANGOVER: usize = SAMPLE_RATE * 7 / 10;
const MIN_SPEECH: usize = SAMPLE_RATE * 35 / 100;
const MAX_SEGMENT: usize = SAMPLE_RATE * 12;
const PARTIAL_EVERY: usize = SAMPLE_RATE * 5 / 2;

#[derive(Debug, Clone)]
pub struct Segment {
    pub samples: Vec<f32>,
    /// Seconds from the start of this person's stream.
    pub start: f64,
    pub end: f64,
}

pub struct Splitter {
    carry: Vec<f32>,
    pre: VecDeque<f32>,
    cur: Vec<f32>,
    in_speech: bool,
    quiet: usize,
    voiced: usize,
    noise: f32,
    clock: usize,
    seg_start: usize,
    last_partial: usize,
}

impl Default for Splitter {
    fn default() -> Self {
        Self { carry: Vec::new(), pre: VecDeque::new(), cur: Vec::new(), in_speech: false, quiet: 0, voiced: 0, noise: 0.002, clock: 0, seg_start: 0, last_partial: 0 }
    }
}

fn rms(s: &[f32]) -> f32 {
    if s.is_empty() { 0.0 } else { (s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32).sqrt() }
}

impl Splitter {
    fn threshold(&self) -> f32 {
        (self.noise * 3.0).max(0.008)
    }

    fn finish(&mut self, out: &mut Vec<Segment>) {
        let keep = self.cur.len().saturating_sub(self.quiet.saturating_sub(SAMPLE_RATE / 5));
        if self.voiced >= MIN_SPEECH {
            let samples: Vec<f32> = self.cur[..keep].to_vec();
            let start = self.seg_start as f64 / SAMPLE_RATE as f64;
            out.push(Segment { end: start + samples.len() as f64 / SAMPLE_RATE as f64, start, samples });
        }
        self.cur.clear();
        self.in_speech = false;
        self.quiet = 0;
        self.voiced = 0;
        self.last_partial = 0;
    }

    pub fn push(&mut self, samples: &[f32]) -> Vec<Segment> {
        let mut out = Vec::new();
        self.carry.extend_from_slice(samples);
        let whole = self.carry.len() / FRAME * FRAME;
        let frames: Vec<f32> = self.carry.drain(..whole).collect();
        for frame in frames.chunks_exact(FRAME) {
            let level = rms(frame);
            let loud = level >= self.threshold();
            if !self.in_speech {
                if loud {
                    self.in_speech = true;
                    self.seg_start = self.clock.saturating_sub(self.pre.len());
                    self.cur.extend(self.pre.drain(..));
                    self.cur.extend_from_slice(frame);
                    self.voiced = FRAME;
                } else {
                    self.noise = self.noise * 0.95 + level * 0.05;
                    self.pre.extend(frame.iter().copied());
                    while self.pre.len() > PRE_ROLL {
                        self.pre.pop_front();
                    }
                }
            } else {
                self.cur.extend_from_slice(frame);
                if loud {
                    self.voiced += FRAME;
                    self.quiet = 0;
                } else {
                    self.quiet += FRAME;
                }
                if self.quiet >= HANGOVER {
                    self.finish(&mut out);
                } else if self.cur.len() >= MAX_SEGMENT {
                    // A long stretch without a pause: send what there is so captions keep up.
                    self.quiet = 0;
                    self.finish(&mut out);
                    self.in_speech = true;
                    self.seg_start = self.clock + FRAME;
                    self.voiced = 0;
                }
            }
            self.clock += FRAME;
        }
        out
    }

    /// While someone is still talking, a copy of what they've said so far, for a live (not final) caption.
    pub fn partial(&mut self) -> Option<Segment> {
        if !self.in_speech || self.voiced < MIN_SPEECH || self.cur.len() < self.last_partial + PARTIAL_EVERY {
            return None;
        }
        self.last_partial = self.cur.len();
        let start = self.seg_start as f64 / SAMPLE_RATE as f64;
        Some(Segment { samples: self.cur.clone(), start, end: start + self.cur.len() as f64 / SAMPLE_RATE as f64 })
    }

    /// End of the call: whatever was being said.
    pub fn flush(&mut self) -> Vec<Segment> {
        let mut out = Vec::new();
        if self.in_speech {
            self.quiet = 0;
            self.finish(&mut out);
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------------------
// Work queue: one engine, every speaker's segments in arrival order. A speaker who falls behind loses their
// oldest audio instead of the queue growing forever; live (partial) captions only run when nothing final waits.

const MAX_BACKLOG_SECS: f64 = 40.0;
/// Rondo closes the tap when the host ends the call, but not when everyone just leaves.
const EMPTY_ROOM_GRACE: Duration = Duration::from_secs(60);
const NO_AUDIO_LIMIT: Duration = Duration::from_secs(30 * 60);

/// Whether the call is over even though Rondo kept the connection open.
pub fn call_looks_over(now: Instant, empty_since: Option<Instant>, last_audio: Instant) -> bool {
    empty_since.is_some_and(|t| now.duration_since(t) >= EMPTY_ROOM_GRACE) || now.duration_since(last_audio) >= NO_AUDIO_LIMIT
}

#[derive(Debug, Clone)]
pub struct Job {
    pub index: u16,
    pub samples: Vec<f32>,
    pub start: f64,
    pub end: f64,
    pub is_final: bool,
}

#[derive(Default)]
pub struct Queue {
    jobs: VecDeque<Job>,
    pub dropped_secs: f64,
}

impl Queue {
    pub fn push_final(&mut self, job: Job) {
        let index = job.index;
        self.jobs.retain(|j| j.is_final || j.index != index);
        self.jobs.push_back(job);
        loop {
            let backlog: f64 = self.jobs.iter().filter(|j| j.index == index).map(|j| j.end - j.start).sum();
            if backlog <= MAX_BACKLOG_SECS {
                break;
            }
            match self.jobs.iter().position(|j| j.index == index) {
                Some(pos) => {
                    let gone = self.jobs.remove(pos).expect("position exists");
                    self.dropped_secs += gone.end - gone.start;
                }
                None => break,
            }
        }
    }

    pub fn push_partial(&mut self, job: Job) {
        if self.jobs.iter().any(|j| j.is_final) {
            return;
        }
        self.jobs.retain(|j| j.is_final || j.index != job.index);
        self.jobs.push_back(job);
    }

    pub fn pop(&mut self) -> Option<Job> {
        self.jobs.pop_front()
    }
}

// ---------------------------------------------------------------------------------------------------------
// Session

#[derive(Debug, Clone, Serialize)]
pub struct CaptionLine {
    pub index: u16,
    pub name: String,
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TapSummary {
    pub title: String,
    pub room: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct TapStatus {
    pub active: bool,
    pub state: String,
    pub title: String,
    pub room: String,
    pub speakers: Vec<Speaker>,
    pub lines: Vec<CaptionLine>,
    pub dropped_secs: f64,
}

static PENDING: Mutex<Option<TapLink>> = Mutex::new(None);
static STATUS: Mutex<Option<TapStatus>> = Mutex::new(None);
static STOP: Mutex<Option<watch::Sender<bool>>> = Mutex::new(None);
static ACTIVE: AtomicBool = AtomicBool::new(false);

/// True while captions are running (the speech model must stay loaded).
pub fn is_active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

fn with_status<T>(f: impl FnOnce(&mut TapStatus) -> T) -> Option<T> {
    STATUS.lock().ok()?.as_mut().map(f)
}

fn emit_state<R: Runtime>(app: &AppHandle<R>, state: &str, message: Option<String>) {
    with_status(|s| s.state = state.to_string());
    let status = STATUS.lock().ok().and_then(|s| s.clone());
    let _ = app.emit(
        "rondo-tap-state",
        serde_json::json!({
            "state": state,
            "message": message,
            "speakers": status.as_ref().map(|s| s.speakers.clone()).unwrap_or_default(),
            "title": status.as_ref().map(|s| s.title.clone()).unwrap_or_default(),
        }),
    );
}

/// Called for minuet:// links (from the deep-link plugin) and when a second Minuet launch passes one.
pub fn handle_deep_link<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    if !raw.trim().to_ascii_lowercase().starts_with("minuet://rondo") {
        return;
    }
    match parse_link(raw) {
        Ok(link) => {
            log::info!("Rondo captions link received for room {}", link.room);
            let summary = TapSummary { title: link.title.clone(), room: link.room.clone() };
            if let Ok(mut p) = PENDING.lock() {
                *p = Some(link);
            }
            crate::tray::focus_main_window(app);
            let _ = app.emit("rondo-tap-request", summary);
        }
        Err(e) => {
            log::warn!("Rondo captions link rejected: {e}");
            let _ = app.emit("rondo-tap-state", serde_json::json!({ "state": "error", "message": e }));
        }
    }
}

#[tauri::command]
pub fn rondo_tap_pending() -> Option<TapSummary> {
    PENDING.lock().ok()?.as_ref().map(|l| TapSummary { title: l.title.clone(), room: l.room.clone() })
}

/// A link pasted by hand (minuet:// link or Rondo's copied JSON).
#[tauri::command]
pub fn rondo_tap_prepare(text: String) -> Result<TapSummary, String> {
    let link = parse_link(&text)?;
    let summary = TapSummary { title: link.title.clone(), room: link.room.clone() };
    *PENDING.lock().map_err(|_| "busy")? = Some(link);
    Ok(summary)
}

#[tauri::command]
pub fn rondo_tap_cancel() {
    if let Ok(mut p) = PENDING.lock() {
        *p = None;
    }
}

#[tauri::command]
pub fn rondo_tap_status() -> TapStatus {
    STATUS.lock().ok().and_then(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
pub fn rondo_tap_stop() {
    if let Ok(s) = STOP.lock() {
        if let Some(tx) = s.as_ref() {
            let _ = tx.send(true);
        }
    }
}

/// Starts captions for the pending link. `my_name` is the user's profile name: their stream is saved as "Me".
#[tauri::command]
pub async fn rondo_tap_start<R: Runtime>(app: AppHandle<R>, my_name: Option<String>) -> Result<TapSummary, String> {
    if is_active() {
        return Err("Captions are already running for a call.".into());
    }
    if crate::audio::recording_commands::is_recording().await {
        return Err("Stop the current recording first. Rondo captions record the call for you.".into());
    }
    let link = PENDING.lock().map_err(|_| "busy")?.take().ok_or("Open the captions link from Rondo again.")?;

    crate::audio::transcription::validate_transcription_model_ready(&app)
        .await
        .map_err(|_| "Set up a transcription model first (Settings > Transcription).".to_string())?;
    let engine = crate::audio::transcription::get_or_init_transcription_engine(&app)
        .await
        .map_err(|e| format!("Could not load the transcription model: {e}"))?;

    ACTIVE.store(true, Ordering::SeqCst);
    let (stop_tx, stop_rx) = watch::channel(false);
    *STOP.lock().map_err(|_| "busy")? = Some(stop_tx);
    *STATUS.lock().map_err(|_| "busy")? = Some(TapStatus {
        active: true,
        state: "connecting".into(),
        title: link.title.clone(),
        room: link.room.clone(),
        ..Default::default()
    });
    let summary = TapSummary { title: link.title.clone(), room: link.room.clone() };
    let my_name = my_name.map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty());

    // Screens shared in the call are caught the same way as in a recorded meeting (the Rondo window is watched).
    crate::meeting_speakers::meeting_speakers_start();
    crate::assistant::slides::start(&app);

    tauri::async_runtime::spawn(async move {
        run_session(app.clone(), link, engine, stop_rx).await;
        let saved = save_meeting(&app, my_name.as_deref()).await;
        ACTIVE.store(false, Ordering::SeqCst);
        if !crate::audio::recording_commands::is_recording_now() {
            crate::meeting_speakers::stop_watching();
        }
        if let Ok(mut s) = STOP.lock() {
            *s = None;
        }
        crate::audio::common::touch_engine_use();
        match saved {
            Ok(Some(meeting_id)) => {
                with_status(|s| s.active = false);
                emit_state(&app, "ended", None);
                let _ = app.emit("rondo-tap-saved", serde_json::json!({ "meetingId": meeting_id }));
            }
            Ok(None) => {
                with_status(|s| s.active = false);
                emit_state(&app, "ended", Some("Nothing was said, so no meeting was saved.".into()));
            }
            Err(e) => {
                with_status(|s| s.active = false);
                log::error!("Rondo captions: saving the meeting failed: {e}");
                emit_state(&app, "error", Some(format!("The captions couldn't be saved as a meeting: {e}")));
            }
        }
    });
    Ok(summary)
}

fn connect_error(e: &tokio_tungstenite::tungstenite::Error) -> String {
    use tokio_tungstenite::tungstenite::Error as E;
    match e {
        E::Http(resp) if resp.status().as_u16() == 401 => "Rondo didn't accept the captions key. It lasts 8 hours; open Live captions in the call again.".into(),
        E::Http(resp) => format!("Rondo answered with an error ({}).", resp.status().as_u16()),
        E::Io(_) | E::Tls(_) => "Couldn't reach Rondo. Check your connection.".into(),
        _ => "Couldn't connect to Rondo.".into(),
    }
}

async fn transcribe(engine: &crate::audio::transcription::TranscriptionEngine, samples: Vec<f32>) -> Result<String, String> {
    use crate::audio::transcription::TranscriptionEngine as T;
    let language = crate::get_language_preference_internal();
    let text = match engine {
        T::Whisper(e) => e.transcribe_audio(samples, language).await.map_err(|e| e.to_string())?,
        T::Parakeet(e) => e.transcribe_audio(samples).await.map_err(|e| e.to_string())?,
        T::Provider(p) => p.transcribe(samples, language).await.map(|r| r.text).map_err(|e| e.to_string())?,
    };
    Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

async fn run_session<R: Runtime>(
    app: AppHandle<R>,
    link: TapLink,
    engine: crate::audio::transcription::TranscriptionEngine,
    mut stop_rx: watch::Receiver<bool>,
) {
    let started = Instant::now();
    let queue = Arc::new(Mutex::new(Queue::default()));
    let wake = Arc::new(Notify::new());
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let speakers: Arc<Mutex<HashMap<u16, Speaker>>> = Arc::new(Mutex::new(HashMap::new()));
    let done = Arc::new(AtomicBool::new(false));

    // Transcription worker.
    let worker = {
        let (queue, wake, out_tx, speakers, done, app) = (queue.clone(), wake.clone(), out_tx.clone(), speakers.clone(), done.clone(), app.clone());
        tauri::async_runtime::spawn(async move {
            loop {
                let job = queue.lock().ok().and_then(|mut q| q.pop());
                let Some(job) = job else {
                    if done.load(Ordering::SeqCst) {
                        break;
                    }
                    let _ = tokio::time::timeout(Duration::from_millis(500), wake.notified()).await;
                    continue;
                };
                crate::audio::common::touch_engine_use();
                let text = match transcribe(&engine, job.samples).await {
                    Ok(t) if !t.is_empty() => t,
                    Ok(_) => continue,
                    Err(e) => {
                        log::warn!("Rondo captions: transcription failed: {e}");
                        continue;
                    }
                };
                let msg = serde_json::json!({ "t": "caption", "index": job.index, "text": text, "final": job.is_final });
                let _ = out_tx.send(msg.to_string());
                let name = speakers.lock().ok().and_then(|s| s.get(&job.index).map(|p| p.name.clone())).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("Speaker {}", job.index));
                let line = CaptionLine { index: job.index, name: name.clone(), text: text.clone(), start: job.start, end: job.end, at: chrono::Utc::now().to_rfc3339() };
                if job.is_final {
                    let dropped = queue.lock().map(|q| q.dropped_secs).unwrap_or(0.0);
                    with_status(|s| {
                        s.lines.push(line.clone());
                        s.dropped_secs = dropped;
                    });
                }
                let _ = app.emit("rondo-tap-caption", serde_json::json!({ "index": job.index, "name": name, "text": text, "final": job.is_final, "start": job.start }));
            }
        })
    };

    let mut splitters: HashMap<u16, (Splitter, f64)> = HashMap::new();
    let mut attempts = 0u32;
    let mut last_audio = Instant::now();
    let mut empty_since: Option<Instant> = None;
    'outer: loop {
        emit_state(&app, "connecting", None);
        let conn = tokio::select! {
            r = tokio_tungstenite::connect_async(link.connect_url()) => r,
            _ = stop_rx.changed() => break 'outer,
        };
        let (ws, _) = match conn {
            Ok(c) => c,
            Err(e) => {
                let msg = connect_error(&e);
                let fatal = matches!(&e, tokio_tungstenite::tungstenite::Error::Http(r) if r.status().is_client_error());
                attempts += 1;
                if fatal || attempts > 5 {
                    emit_state(&app, "error", Some(msg));
                    break 'outer;
                }
                emit_state(&app, "reconnecting", Some(msg));
                let wait = Duration::from_secs(2u64.pow(attempts.min(4)));
                tokio::select! {
                    _ = tokio::time::sleep(wait) => continue 'outer,
                    _ = stop_rx.changed() => break 'outer,
                }
            }
        };
        attempts = 0;
        emit_state(&app, "live", None);
        let (mut sink, mut stream) = ws.split();
        let mut ping = tokio::time::interval(Duration::from_secs(25));
        let mut check = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    let _ = sink.send(Message::Close(None)).await;
                    break 'outer;
                }
                _ = check.tick() => {
                    if call_looks_over(Instant::now(), empty_since, last_audio) {
                        let _ = sink.send(Message::Close(None)).await;
                        break 'outer;
                    }
                }
                Some(text) = out_rx.recv() => {
                    if sink.send(Message::Text(text)).await.is_err() { break; }
                }
                _ = ping.tick() => {
                    if sink.send(Message::Ping(Vec::new())).await.is_err() { break; }
                }
                msg = stream.next() => match msg {
                    Some(Ok(Message::Binary(bytes))) => {
                        let Some((index, samples)) = parse_frame(&bytes) else { continue };
                        last_audio = Instant::now();
                        let elapsed = started.elapsed().as_secs_f64();
                        let (splitter, offset) = splitters.entry(index).or_insert_with(|| (Splitter::default(), elapsed));
                        let offset = *offset;
                        let finals = splitter.push(&samples);
                        let partial = if finals.is_empty() { splitter.partial() } else { None };
                        if let Ok(mut q) = queue.lock() {
                            for seg in finals {
                                q.push_final(Job { index, start: offset + seg.start, end: offset + seg.end, samples: seg.samples, is_final: true });
                            }
                            if let Some(seg) = partial {
                                q.push_partial(Job { index, start: offset + seg.start, end: offset + seg.end, samples: seg.samples, is_final: false });
                            }
                        }
                        wake.notify_one();
                    }
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(m) = serde_json::from_str::<ServerMessage>(&text) {
                            if m.t == "speakers" {
                                if let Ok(mut s) = speakers.lock() {
                                    for sp in &m.speakers { s.insert(sp.index, sp.clone()); }
                                }
                                empty_since = if m.speakers.is_empty() { empty_since.or(Some(Instant::now())) } else { None };
                                with_status(|st| st.speakers = m.speakers.clone());
                                emit_state(&app, "live", None);
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => {
                        // Rondo closes the tap when the call ends (or the host turns captions off).
                        break 'outer;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
        // The connection dropped without the call ending: try again.
        attempts += 1;
        if attempts > 5 {
            emit_state(&app, "error", Some("Lost the connection to Rondo.".into()));
            break;
        }
        emit_state(&app, "reconnecting", Some("Lost the connection to Rondo; trying again.".into()));
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(2u64.pow(attempts.min(4)))) => {}
            _ = stop_rx.changed() => break,
        }
    }

    // Whatever was being said when the call ended.
    if let Ok(mut q) = queue.lock() {
        for (index, (splitter, offset)) in splitters.iter_mut() {
            for seg in splitter.flush() {
                q.push_final(Job { index: *index, start: *offset + seg.start, end: *offset + seg.end, samples: seg.samples, is_final: true });
            }
        }
    }
    emit_state(&app, "saving", None);
    done.store(true, Ordering::SeqCst);
    wake.notify_one();
    let _ = worker.await;
}

fn speaker_label(name: &str, my_name: Option<&str>) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(60).collect();
    if my_name.is_some_and(|me| clean.to_lowercase() == me) {
        "mic".into()
    } else {
        clean
    }
}

async fn save_meeting<R: Runtime>(app: &AppHandle<R>, my_name: Option<&str>) -> Result<Option<String>, String> {
    let status = STATUS.lock().map_err(|_| "busy")?.clone().ok_or("no session")?;
    if status.lines.is_empty() {
        return Ok(None);
    }
    let mut lines = status.lines.clone();
    lines.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    let segments: Vec<crate::api::TranscriptSegment> = lines
        .iter()
        .map(|l| crate::api::TranscriptSegment {
            id: String::new(),
            text: l.text.clone(),
            timestamp: l.at.clone(),
            audio_start_time: Some(l.start),
            audio_end_time: Some(l.end),
            duration: Some(l.end - l.start),
            speaker: Some(speaker_label(&l.name, my_name)),
        })
        .collect();
    let state = app.state::<crate::state::AppState>();
    crate::database::repositories::transcript::TranscriptsRepository::save_named_transcript(state.db_manager.pool(), &status.title, &segments)
        .await
        .map(Some)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_deep_links_and_pasted_json() {
        let deep = "minuet://rondo?url=wss%3A%2F%2Frondo.studiko.app%2Ftap%2Fabc-123&token=eyJ.payload.sig&title=Team%20sync";
        let l = parse_link(deep).unwrap();
        assert_eq!((l.room.as_str(), l.title.as_str()), ("abc-123", "Team sync"));
        assert_eq!(l.base_url, "wss://rondo.studiko.app/tap/abc-123");
        assert!(l.connect_url().ends_with("?t=eyJ.payload.sig"));
        assert!(!format!("{l:?}").contains("payload"));

        let json = r#"{"url":"wss://rondo.studiko.app/tap/abc-123","token":"eyJ.p.s","deepLink":"minuet://rondo?url=wss%3A%2F%2Frondo.studiko.app%2Ftap%2Fabc-123&token=eyJ.p.s&title=Board"}"#;
        assert_eq!(parse_link(json).unwrap().title, "Board");
        assert_eq!(parse_link(r#"{"url":"wss://rondo.studiko.app/tap/r1","token":"a.b"}"#).unwrap().title, "Rondo call");
    }

    #[test]
    fn refuses_links_to_other_servers_or_without_a_key() {
        assert!(parse_link("minuet://rondo?url=wss%3A%2F%2Fevil.example%2Ftap%2Fx&token=a.b").is_err());
        assert!(parse_link("minuet://rondo?url=ws%3A%2F%2Frondo.studiko.app%2Ftap%2Fx&token=a.b").is_err());
        assert!(parse_link("minuet://rondo?url=wss%3A%2F%2Frondo.studiko.app%2Fother%2Fx&token=a.b").is_err());
        assert!(parse_link("minuet://rondo?url=wss%3A%2F%2Frondo.studiko.app%2Ftap%2Fx").is_err());
        assert!(parse_link("minuet://rondo?url=wss%3A%2F%2Frondo.studiko.app%2Ftap%2Fx&token=a%20b").is_err());
        assert!(parse_link("https://rondo.studiko.app/tap/x").is_err());
    }

    #[test]
    fn frames_carry_the_speaker_and_pcm() {
        let (i, s) = parse_frame(&[2, 0, 0x00, 0x40, 0x00, 0xC0]).unwrap();
        assert_eq!(i, 2);
        assert_eq!(s, vec![0.5, -0.5]);
        assert!(parse_frame(&[1, 0]).is_none());
    }

    fn tone(secs: f64, amp: f32) -> Vec<f32> {
        (0..(secs * SAMPLE_RATE as f64) as usize).map(|i| amp * ((i as f32) * 0.07).sin()).collect()
    }

    #[test]
    fn splits_speech_at_pauses_and_caps_long_turns() {
        let mut s = Splitter::default();
        let mut out = s.push(&tone(1.0, 0.0));
        out.extend(s.push(&tone(1.5, 0.2)));
        out.extend(s.push(&tone(1.0, 0.0)));
        assert_eq!(out.len(), 1);
        assert!((out[0].start - 0.7).abs() < 0.05, "start {}", out[0].start);
        assert!(out[0].end - out[0].start > 1.4 && out[0].end - out[0].start < 2.4);

        let mut s = Splitter::default();
        let long = s.push(&tone(25.0, 0.2));
        assert_eq!(long.len(), 2, "a 25 s monologue is sent in 12 s pieces");
        assert_eq!(s.flush().len(), 1);

        let mut s = Splitter::default();
        assert!(s.push(&tone(0.2, 0.2)).is_empty());
        assert!(s.push(&tone(1.0, 0.0)).is_empty(), "a 200 ms blip is not speech");
    }

    #[test]
    fn partial_captions_while_someone_is_still_talking() {
        let mut s = Splitter::default();
        s.push(&tone(1.0, 0.2));
        assert!(s.partial().is_none());
        s.push(&tone(2.0, 0.2));
        assert!(s.partial().is_some());
        assert!(s.partial().is_none(), "not again until 2.5 s more");
    }

    #[test]
    fn a_speaker_who_falls_behind_loses_the_oldest_audio() {
        let mut q = Queue::default();
        for k in 0..6 {
            q.push_final(Job { index: 1, samples: vec![], start: k as f64 * 10.0, end: k as f64 * 10.0 + 10.0, is_final: true });
        }
        q.push_final(Job { index: 2, samples: vec![], start: 0.0, end: 5.0, is_final: true });
        assert_eq!(q.dropped_secs, 20.0);
        assert_eq!(q.pop().unwrap().start, 20.0);
        q.push_partial(Job { index: 3, samples: vec![], start: 0.0, end: 1.0, is_final: false });
        assert_eq!(q.jobs.iter().filter(|j| !j.is_final).count(), 0, "no live captions while finals wait");
    }

    #[test]
    fn a_call_everyone_left_ends_on_its_own() {
        let t0 = Instant::now();
        assert!(!call_looks_over(t0, None, t0));
        assert!(!call_looks_over(t0 + Duration::from_secs(30), Some(t0), t0 + Duration::from_secs(30)));
        assert!(call_looks_over(t0 + Duration::from_secs(61), Some(t0), t0 + Duration::from_secs(61)));
        assert!(call_looks_over(t0 + Duration::from_secs(31 * 60), None, t0));
    }

    #[test]
    fn your_own_stream_is_saved_as_me() {
        assert_eq!(speaker_label("Yash Vagal", Some("yash vagal")), "mic");
        assert_eq!(speaker_label("Gokul", Some("yash vagal")), "Gokul");
    }
}
