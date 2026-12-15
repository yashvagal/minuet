//! Transcribes a long dictation in pieces while the user is still talking, so at release only the last few
//! seconds are left to transcribe. Every 1.5 s the audio recorded since the last piece is checked for speech
//! that has ended in a pause; when there is at least 3 s of it, that part is transcribed now and the rest waits.
//! Nothing is lost if a piece fails: its audio is simply transcribed at release. (Same idea as Utter's
//! pipeline/pieces.rs; written for Minuet.)

/// Audio is only checked once this much is new (seconds).
pub const MIN_NEW_SECONDS: f32 = 6.0;
/// A piece needs at least this much speech to be worth transcribing early (ms).
const MIN_PIECE_SPEECH_MS: f64 = 3000.0;
/// The pause after a piece's last word must be this long in the audio already recorded (ms), past the end the
/// speech detector reports (which itself waits 400 ms of quiet).
const PAUSE_AFTER_MS: f64 = 300.0;
/// Cut this far into the pause, so a trailing sound isn't clipped (ms).
const CUT_INTO_PAUSE_MS: f64 = 150.0;

/// Where to cut the new audio, in ms from its start, given its speech segments (start, end in ms) and its
/// length. None when no stretch of at least 3 s of speech has ended in a pause yet.
pub fn pick_cut(segments: &[(f64, f64)], total_ms: f64) -> Option<f64> {
    let mut speech = 0.0;
    let mut cut = None;
    for &(start, end) in segments {
        if end + PAUSE_AFTER_MS > total_ms {
            break;
        }
        speech += (end - start).max(0.0);
        if speech >= MIN_PIECE_SPEECH_MS {
            cut = Some((end + CUT_INTO_PAUSE_MS).min(total_ms - 200.0));
        }
    }
    cut
}

/// A cut in 16 kHz samples, mapped back to the microphone's own rate.
pub fn to_native(samples_16k: usize, rate: u32) -> usize {
    ((samples_16k as u64 * rate as u64) / 16_000) as usize
}

/// A position at the microphone's rate, in 16 kHz samples.
pub fn to_16k(native: usize, rate: u32) -> usize {
    if rate == 0 {
        return 0;
    }
    ((native as u64 * 16_000) / rate as u64) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_enough_finished_speech() {
        assert_eq!(pick_cut(&[(0.0, 1000.0)], 5000.0), None, "1 s of speech isn't worth a piece");
        assert_eq!(pick_cut(&[(0.0, 4000.0)], 4100.0), None, "still talking (no pause yet)");
        assert_eq!(pick_cut(&[(0.0, 4000.0)], 5000.0), Some(4150.0));
    }

    #[test]
    fn cuts_after_the_last_finished_segment() {
        let segs = [(0.0, 2000.0), (2500.0, 4000.0), (4500.0, 7000.0), (7200.0, 9900.0)];
        // The last segment ends 100 ms before the end: not finished, so the cut is after the third.
        assert_eq!(pick_cut(&segs, 10_000.0), Some(7150.0));
    }

    #[test]
    fn rate_mapping_round_trips() {
        assert_eq!(to_native(16_000, 48_000), 48_000);
        assert_eq!(to_16k(48_000, 48_000), 16_000);
        assert_eq!(to_16k(44_100, 44_100), 16_000);
        assert_eq!(to_16k(10, 0), 0);
    }
}
