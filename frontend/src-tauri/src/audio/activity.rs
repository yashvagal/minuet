//! When each side of the call last made sound, from the live audio (not the transcript, which can run minutes
//! behind on a slow computer). The meeting-end check uses it to tell a quiet call from one that is over.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::recording_state::DeviceType;

static LAST_MIC_SOUND_MS: AtomicU64 = AtomicU64::new(0);
static LAST_SYSTEM_SOUND_MS: AtomicU64 = AtomicU64::new(0);

/// Microphone audio arrives cleaned and normalized, so it needs a higher bar than raw call audio; call audio
/// that is truly silent (nobody talking, nothing playing) reads as zero or close to it.
const MIC_THRESHOLD: f32 = 0.012;
const SYSTEM_THRESHOLD: f32 = 0.004;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|&x| x * x).sum::<f32>() / samples.len() as f32).sqrt()
}

/// Called for every chunk the pipeline receives.
pub fn note(device: &DeviceType, samples: &[f32]) {
    let level = rms(samples);
    match device {
        DeviceType::Microphone if level >= MIC_THRESHOLD => LAST_MIC_SOUND_MS.store(now_ms(), Ordering::Relaxed),
        DeviceType::System if level >= SYSTEM_THRESHOLD => LAST_SYSTEM_SOUND_MS.store(now_ms(), Ordering::Relaxed),
        _ => {}
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AudioActivity {
    /// Wall-clock milliseconds of the last sound from you and from the call (None: none heard yet).
    pub last_mic_sound: Option<u64>,
    pub last_call_sound: Option<u64>,
}

pub fn snapshot() -> AudioActivity {
    let read = |a: &AtomicU64| match a.load(Ordering::Relaxed) {
        0 => None,
        v => Some(v),
    };
    AudioActivity { last_mic_sound: read(&LAST_MIC_SOUND_MS), last_call_sound: read(&LAST_SYSTEM_SOUND_MS) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_call_audio_is_not_sound_but_speech_level_is() {
        let before = snapshot().last_call_sound;
        note(&DeviceType::System, &vec![0.0005; 480]);
        assert_eq!(snapshot().last_call_sound, before);
        note(&DeviceType::System, &vec![0.05; 480]);
        assert!(snapshot().last_call_sound.is_some());
    }
}
