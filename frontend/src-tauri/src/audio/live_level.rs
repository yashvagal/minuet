//! How much sound is coming in while recording: the meter on the floating recording timer and its "No sound for
//! 2 min" warning. The pipeline reports each mixing window (about 50 ms); the timer asks a few times a second.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

static MIC: AtomicU32 = AtomicU32::new(0);
static SYSTEM: AtomicU32 = AtomicU32::new(0);
static LAST_SOUND_MS: AtomicU64 = AtomicU64::new(0);

/// Quieter than this on both sides counts as no sound (about -54 dBFS): a muted or unplugged mic and a silent call
/// sit far below it, a person talking or call audio far above.
const SOUND_FLOOR: f32 = 0.002;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|&x| x * x).sum::<f32>() / samples.len() as f32).sqrt()
}

/// A new recording starts with a clean slate, so the silence count doesn't carry over from the last one.
pub fn reset() {
    MIC.store(0, Ordering::Relaxed);
    SYSTEM.store(0, Ordering::Relaxed);
    LAST_SOUND_MS.store(now_ms(), Ordering::Relaxed);
}

pub fn record(mic: &[f32], system: &[f32]) {
    let (m, s) = (rms(mic), rms(system));
    MIC.store(m.to_bits(), Ordering::Relaxed);
    SYSTEM.store(s.to_bits(), Ordering::Relaxed);
    if m.max(s) > SOUND_FLOOR {
        LAST_SOUND_MS.store(now_ms(), Ordering::Relaxed);
    }
}

/// 0..1 for the meter: a log scale from the floor to full scale, so quiet speech still moves it.
fn meter(level: f32) -> f32 {
    if level <= SOUND_FLOOR {
        return 0.0;
    }
    ((level / SOUND_FLOOR).log10() / (1.0 / SOUND_FLOOR).log10()).clamp(0.0, 1.0)
}

#[derive(Serialize)]
pub struct Levels {
    pub mic: f32,
    pub system: f32,
    /// Seconds since either side last had sound.
    pub silent_secs: u64,
}

#[tauri::command]
pub fn recording_levels() -> Levels {
    let last = LAST_SOUND_MS.load(Ordering::Relaxed);
    Levels {
        mic: meter(f32::from_bits(MIC.load(Ordering::Relaxed))),
        system: meter(f32::from_bits(SYSTEM.load(Ordering::Relaxed))),
        silent_secs: if last == 0 { 0 } else { now_ms().saturating_sub(last) / 1000 },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meter_is_zero_for_silence_and_rises_with_sound() {
        assert_eq!(meter(0.0), 0.0);
        assert_eq!(meter(0.001), 0.0);
        let quiet = meter(0.01);
        let loud = meter(0.3);
        assert!(quiet > 0.0 && quiet < loud && loud <= 1.0);
        assert_eq!(meter(2.0), 1.0);
    }

    #[test]
    fn sound_on_either_side_resets_the_silence_count() {
        reset();
        LAST_SOUND_MS.store(now_ms() - 130_000, Ordering::Relaxed);
        assert!(recording_levels().silent_secs >= 129);
        record(&[0.0; 480], &[0.0; 480]);
        assert!(recording_levels().silent_secs >= 129, "silence doesn't count as sound");
        record(&[0.0; 480], &[0.05; 480]);
        assert!(recording_levels().silent_secs <= 1);
    }
}
