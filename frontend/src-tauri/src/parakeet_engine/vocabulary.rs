//! Which words Parakeet leans toward right now: the dictation dictionary (always, unless word boosting is
//! off) plus the names on the invite of the meeting being recorded. Every Parakeet transcription (meetings,
//! dictation, imports, live captions) reads `current_terms()`; the model rebuilds its boost only when the
//! list changes.

use std::sync::Mutex;
use std::time::{Duration, Instant};

struct State {
    enabled: bool,
    dictionary: Vec<String>,
    meeting: Vec<String>,
    meeting_set_at: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State { enabled: true, dictionary: Vec::new(), meeting: Vec::new(), meeting_set_at: None });

/// Names for one recording stop counting after this long (a long call plus its notes).
const MEETING_TERMS_TTL: Duration = Duration::from_secs(6 * 60 * 60);

fn lock() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|p| p.into_inner())
}

/// The dictation dictionary's words and whether boosting is on (Settings > Dictation > Dictionary).
pub fn set_dictionary(terms: Vec<String>, enabled: bool) {
    let mut s = lock();
    s.dictionary = super::boost::clean_terms(terms);
    s.enabled = enabled;
}

/// Names for the recording that's starting (the invite's people, the meeting title's names).
pub fn set_meeting_terms(terms: Vec<String>) {
    let mut s = lock();
    s.meeting = super::boost::clean_terms(terms);
    s.meeting_set_at = Some(Instant::now());
}

/// Meeting names first (they matter most on this call), then the dictionary; deduplicated and capped.
pub fn current_terms() -> Vec<String> {
    let s = lock();
    if !s.enabled {
        return Vec::new();
    }
    let fresh = s.meeting_set_at.map(|t| t.elapsed() < MEETING_TERMS_TTL).unwrap_or(false);
    let meeting = if fresh { s.meeting.clone() } else { Vec::new() };
    super::boost::clean_terms(meeting.into_iter().chain(s.dictionary.iter().cloned()))
}

/// The words of a dictionary to boost: each entry's term. Its "sounds like" forms are the mishearings, so
/// they are never boosted.
pub fn dictionary_terms(entries: &[crate::dictation::settings::DictionaryEntry]) -> Vec<String> {
    entries.iter().map(|e| e.term.clone()).collect()
}

/// A recording is starting: the people on its invite and any names in its title.
#[tauri::command]
pub async fn transcription_set_meeting_terms(terms: Vec<String>) -> Result<usize, String> {
    set_meeting_terms(terms);
    Ok(lock().meeting.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meeting_names_first_and_off_switch() {
        set_dictionary(vec!["Medidata".into(), "Gokul".into()], true);
        set_meeting_terms(vec!["Gokul".into(), "David Cole".into()]);
        assert_eq!(current_terms(), vec!["Gokul", "David Cole", "Medidata"]);
        set_dictionary(vec!["Medidata".into()], false);
        assert!(current_terms().is_empty());
        set_dictionary(Vec::new(), true);
        set_meeting_terms(Vec::new());
    }
}
