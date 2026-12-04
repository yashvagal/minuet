//! Live progress of the summary being written right now, so the notes screen can say "Reading part 1 of 2, 40%"
//! instead of an endless spinner. The processor sets the step; the built-in engine reports tokens read and written.

use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;

#[derive(Clone, Serialize, Default, Debug, PartialEq)]
pub struct SummaryProgress {
    pub meeting_id: Option<String>,
    /// 1-based step and how many steps this summary has (each part of a long meeting, then the final notes).
    pub step: u32,
    pub steps: u32,
    /// How many sections a long meeting was split into (0 or 1 when it was read in one go).
    pub parts: u32,
    /// "part" while reading a section of a long meeting, "notes" for the final write-up, "translate" after.
    pub stage: String,
    /// "reading" or "writing" while the built-in engine works; empty for cloud and Ollama models.
    pub phase: String,
    pub done: u32,
    pub total: u32,
    pub seconds: u64,
}

struct State {
    progress: SummaryProgress,
    started: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State { progress: SummaryProgress { meeting_id: None, step: 0, steps: 0, parts: 0, stage: String::new(), phase: String::new(), done: 0, total: 0, seconds: 0 }, started: None });

pub fn begin(meeting_id: &str) {
    if let Ok(mut s) = STATE.lock() {
        s.progress = SummaryProgress { meeting_id: Some(meeting_id.to_string()), ..Default::default() };
        s.started = Some(Instant::now());
    }
}

pub fn step(step: u32, steps: u32, stage: &str) {
    if let Ok(mut s) = STATE.lock() {
        s.progress.step = step;
        s.progress.steps = steps;
        s.progress.stage = stage.to_string();
        s.progress.phase.clear();
        s.progress.done = 0;
        s.progress.total = 0;
    }
}

pub fn parts(parts: u32) {
    if let Ok(mut s) = STATE.lock() {
        s.progress.parts = parts;
    }
}

pub fn engine(phase: &str, done: u32, total: u32) {
    if let Ok(mut s) = STATE.lock() {
        s.progress.phase = phase.to_string();
        s.progress.done = done;
        s.progress.total = total;
    }
}

pub fn finish(meeting_id: &str) {
    if let Ok(mut s) = STATE.lock() {
        if s.progress.meeting_id.as_deref() == Some(meeting_id) {
            s.progress = SummaryProgress::default();
            s.started = None;
        }
    }
}

pub fn current() -> Option<SummaryProgress> {
    let s = STATE.lock().ok()?;
    s.progress.meeting_id.as_ref()?;
    let mut p = s.progress.clone();
    p.seconds = s.started.map(|t| t.elapsed().as_secs()).unwrap_or(0);
    Some(p)
}

#[tauri::command]
pub async fn summary_progress(meeting_id: String) -> Result<Option<SummaryProgress>, String> {
    Ok(current().filter(|p| p.meeting_id.as_deref() == Some(meeting_id.as_str())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_steps_and_engine_progress_for_one_meeting() {
        begin("m1");
        step(1, 3, "part");
        engine("reading", 512, 2048);
        let p = current().unwrap();
        assert_eq!((p.step, p.steps, p.stage.as_str(), p.phase.as_str(), p.done, p.total), (1, 3, "part", "reading", 512, 2048));
        step(3, 3, "notes");
        assert_eq!(current().unwrap().phase, "");
        finish("other");
        assert!(current().is_some());
        finish("m1");
        assert!(current().is_none());
    }
}
