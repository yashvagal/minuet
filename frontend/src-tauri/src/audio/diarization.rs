//! Speaker names, step one: tell the voices on the call apart. Each stretch of "Them" speech gets a voice
//! fingerprint from a small on-device model (WeSpeaker ResNet34, 26 MB, VoxCeleb, CC BY 4.0), and fingerprints
//! that sound alike are grouped as Speaker 1, Speaker 2 and so on. Fingerprints only live in memory for the
//! current recording; nothing about anyone's voice is saved. Names come later from the calendar invite or the user.

use std::path::Path;

use ndarray::Array3;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::TensorRef;
use realfft::RealFftPlanner;

pub const MODEL_FILE: &str = "wespeaker_en_voxceleb_resnet34.onnx";
pub const MODEL_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx";
pub const MODEL_SHA256: &str = "5ef208a9da1453335308a6b6f4e6dfbd7e183a38b604de0a57664f45d257fe94";
pub const MODEL_BYTES: u64 = 26_534_365;

const SAMPLE_RATE: usize = 16_000;
const FRAME_LEN: usize = 400; // 25 ms
const FRAME_SHIFT: usize = 160; // 10 ms
const FFT_LEN: usize = 512;
const MEL_BINS: usize = 80;
/// Shorter stretches don't carry enough voice to fingerprint reliably.
pub const MIN_SECONDS: f32 = 1.0;
/// At most this many seconds go into one fingerprint (long turns are trimmed to keep it quick).
const MAX_SECONDS: f32 = 8.0;

/// Kaldi-style log mel filterbank (80 bins, 25 ms frames every 10 ms, Povey window, pre-emphasis 0.97), with the
/// per-utterance mean removed, which is what the WeSpeaker models were trained on.
pub struct Fbank {
    window: Vec<f32>,
    mel: Vec<Vec<(usize, f32)>>,
    planner: RealFftPlanner<f32>,
}

impl Fbank {
    pub fn new() -> Self {
        let window = (0..FRAME_LEN)
            .map(|i| {
                let hann = 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FRAME_LEN as f32 - 1.0)).cos();
                hann.powf(0.85)
            })
            .collect();
        let mel_of = |f: f32| 1127.0 * (1.0 + f / 700.0).ln();
        let (low, high) = (mel_of(20.0), mel_of(SAMPLE_RATE as f32 / 2.0));
        let delta = (high - low) / (MEL_BINS as f32 + 1.0);
        let bins = FFT_LEN / 2 + 1;
        let mel = (0..MEL_BINS)
            .map(|m| {
                let (left, center, right) = (low + m as f32 * delta, low + (m as f32 + 1.0) * delta, low + (m as f32 + 2.0) * delta);
                (0..bins)
                    .filter_map(|k| {
                        let freq = k as f32 * SAMPLE_RATE as f32 / FFT_LEN as f32;
                        let x = mel_of(freq);
                        let w = if x > left && x <= center {
                            (x - left) / (center - left)
                        } else if x > center && x < right {
                            (right - x) / (right - center)
                        } else {
                            0.0
                        };
                        (w > 0.0).then_some((k, w))
                    })
                    .collect()
            })
            .collect();
        Self { window, mel, planner: RealFftPlanner::new() }
    }

    /// Frames x 80 features, mean-normalised. Samples are 16 kHz mono in -1..1.
    pub fn compute(&mut self, samples: &[f32]) -> Vec<[f32; MEL_BINS]> {
        if samples.len() < FRAME_LEN {
            return Vec::new();
        }
        let frames = 1 + (samples.len() - FRAME_LEN) / FRAME_SHIFT;
        let fft = self.planner.plan_fft_forward(FFT_LEN);
        let mut input = fft.make_input_vec();
        let mut spectrum = fft.make_output_vec();
        let mut out = Vec::with_capacity(frames);
        let mut frame = [0f32; FRAME_LEN];
        for f in 0..frames {
            let start = f * FRAME_SHIFT;
            for (i, v) in frame.iter_mut().enumerate() {
                *v = samples[start + i] * 32768.0;
            }
            let mean = frame.iter().sum::<f32>() / FRAME_LEN as f32;
            frame.iter_mut().for_each(|v| *v -= mean);
            for i in (1..FRAME_LEN).rev() {
                frame[i] -= 0.97 * frame[i - 1];
            }
            frame[0] -= 0.97 * frame[0];
            input.iter_mut().for_each(|v| *v = 0.0);
            for i in 0..FRAME_LEN {
                input[i] = frame[i] * self.window[i];
            }
            if fft.process(&mut input, &mut spectrum).is_err() {
                continue;
            }
            let power: Vec<f32> = spectrum.iter().map(|c| c.norm_sqr()).collect();
            let mut row = [0f32; MEL_BINS];
            for (m, filter) in self.mel.iter().enumerate() {
                let energy: f32 = filter.iter().map(|(k, w)| power[*k] * w).sum();
                row[m] = energy.max(f32::EPSILON).ln();
            }
            out.push(row);
        }
        if !out.is_empty() {
            let mut mean = [0f32; MEL_BINS];
            for row in &out {
                for (m, v) in row.iter().enumerate() {
                    mean[m] += v;
                }
            }
            mean.iter_mut().for_each(|v| *v /= out.len() as f32);
            for row in &mut out {
                for (m, v) in row.iter_mut().enumerate() {
                    *v -= mean[m];
                }
            }
        }
        out
    }
}

/// The voice-fingerprint model.
pub struct VoiceModel {
    session: Session,
    fbank: Fbank,
}

impl VoiceModel {
    pub fn load(path: &Path) -> Result<Self, String> {
        let session = Session::builder()
            .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
            .and_then(|b| b.with_intra_threads(2))
            .and_then(|b| b.commit_from_file(path))
            .map_err(|e| format!("Couldn't load the voice model: {e}"))?;
        Ok(Self { session, fbank: Fbank::new() })
    }

    /// A unit-length 256-number fingerprint, or None when the stretch is too short.
    pub fn embed(&mut self, samples: &[f32]) -> Result<Option<Vec<f32>>, String> {
        if (samples.len() as f32) < MIN_SECONDS * SAMPLE_RATE as f32 {
            return Ok(None);
        }
        let max = (MAX_SECONDS * SAMPLE_RATE as f32) as usize;
        let samples = if samples.len() > max {
            let skip = (samples.len() - max) / 2;
            &samples[skip..skip + max]
        } else {
            samples
        };
        let feats = self.fbank.compute(samples);
        if feats.len() < 50 {
            return Ok(None);
        }
        let flat: Vec<f32> = feats.iter().flat_map(|r| r.iter().copied()).collect();
        let array = Array3::from_shape_vec((1, feats.len(), MEL_BINS), flat).map_err(|e| e.to_string())?;
        let outputs = self
            .session
            .run(ort::inputs!["feats" => TensorRef::from_array_view(array.view()).map_err(|e| e.to_string())?])
            .map_err(|e| format!("Voice model failed: {e}"))?;
        let embs = outputs
            .get("embs")
            .ok_or("Voice model gave no output")?
            .try_extract_array::<f32>()
            .map_err(|e| e.to_string())?;
        let mut v: Vec<f32> = embs.iter().copied().collect();
        let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm <= f32::EPSILON {
            return Ok(None);
        }
        v.iter_mut().for_each(|x| *x /= norm);
        Ok(Some(v))
    }
}

pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Groups fingerprints into speakers as they arrive. A voice joins the closest known speaker when it is similar
/// enough, otherwise it starts a new one (up to MAX_SPEAKERS; after that it joins the closest).
pub struct SpeakerClusters {
    centroids: Vec<(Vec<f32>, u32)>,
    threshold: f32,
    last: Option<(usize, f64)>,
    max: usize,
}

pub const MAX_SPEAKERS: usize = 8;
/// Short stretches right after a speaker's turn are taken to be the same speaker.
const CARRY_OVER_SECS: f64 = 4.0;

impl SpeakerClusters {
    pub fn new(threshold: f32) -> Self {
        Self { centroids: Vec::new(), threshold, last: None, max: MAX_SPEAKERS }
    }

    /// Caps how many voices this recording can have (for example the other people on the calendar invite).
    /// Voices beyond the cap join the closest one.
    pub fn set_max(&mut self, max: usize) {
        self.max = max.clamp(1, MAX_SPEAKERS);
    }

    /// After a recording: which speaker numbers to fold into which, so voices that are really one person become
    /// one label. Pairs more alike than `merge_at` always merge; with `expected`, the closest pairs keep merging
    /// until no more than that many remain. Returns (from, to) pairs of 1-based numbers, with the survivors
    /// renumbered 1, 2, 3 in order of first appearance.
    pub fn merge_plan(&self, merge_at: f32, expected: Option<usize>) -> Vec<(usize, usize)> {
        let n = self.centroids.len();
        if n < 2 {
            return Vec::new();
        }
        // Each group: weighted centroid, weight, member indices (0-based).
        let mut groups: Vec<(Vec<f32>, f32, Vec<usize>)> =
            self.centroids.iter().enumerate().map(|(i, (c, w))| (c.clone(), *w as f32, vec![i])).collect();
        loop {
            let mut best: Option<(usize, usize, f32)> = None;
            for a in 0..groups.len() {
                for b in a + 1..groups.len() {
                    let score = cosine(&groups[a].0, &groups[b].0);
                    if best.map_or(true, |(_, _, s)| score > s) {
                        best = Some((a, b, score));
                    }
                }
            }
            let Some((a, b, score)) = best else { break };
            let too_many = expected.map_or(false, |e| groups.len() > e.max(1));
            if score < merge_at && !too_many {
                break;
            }
            let (cb, wb, mb) = groups.remove(b);
            let (ca, wa, ma) = &mut groups[a];
            let total = *wa + wb;
            for (x, y) in ca.iter_mut().zip(&cb) {
                *x = (*x * *wa + y * wb) / total;
            }
            let norm = ca.iter().map(|x| x * x).sum::<f32>().sqrt().max(f32::EPSILON);
            ca.iter_mut().for_each(|x| *x /= norm);
            *wa = total;
            ma.extend(mb);
        }
        groups.iter_mut().for_each(|g| g.2.sort_unstable());
        groups.sort_by_key(|g| g.2[0]);
        let mut plan = Vec::new();
        for (new_index, group) in groups.iter().enumerate() {
            for &old in &group.2 {
                if old != new_index {
                    plan.push((old + 1, new_index + 1));
                }
            }
        }
        plan
    }

    /// 1-based speaker number for a fingerprint taken at `end_secs` into the recording.
    pub fn assign(&mut self, embedding: &[f32], end_secs: f64) -> usize {
        let best = self
            .centroids
            .iter()
            .enumerate()
            .map(|(i, (c, _))| (i, cosine(c, embedding)))
            .max_by(|a, b| a.1.total_cmp(&b.1));
        let index = match best {
            Some((i, score)) if score >= self.threshold || self.centroids.len() >= self.max => {
                let (centroid, count) = &mut self.centroids[i];
                let n = *count as f32;
                for (c, e) in centroid.iter_mut().zip(embedding) {
                    *c = (*c * n + e) / (n + 1.0);
                }
                let norm = centroid.iter().map(|x| x * x).sum::<f32>().sqrt().max(f32::EPSILON);
                centroid.iter_mut().for_each(|x| *x /= norm);
                *count += 1;
                i
            }
            _ => {
                self.centroids.push((embedding.to_vec(), 1));
                self.centroids.len() - 1
            }
        };
        self.last = Some((index, end_secs));
        index + 1
    }

    /// For stretches too short to fingerprint: the previous speaker if they were talking a moment ago.
    pub fn carry_over(&mut self, start_secs: f64, end_secs: f64) -> Option<usize> {
        let (index, last_end) = self.last?;
        if start_secs - last_end <= CARRY_OVER_SECS {
            self.last = Some((index, end_secs));
            Some(index + 1)
        } else {
            None
        }
    }

    pub fn speaker_count(&self) -> usize {
        self.centroids.len()
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    fn unit(v: &[f32]) -> Vec<f32> {
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.iter().map(|x| x / n).collect()
    }

    #[test]
    fn similar_voices_group_and_different_ones_split() {
        let mut c = SpeakerClusters::new(0.5);
        let a = unit(&[1.0, 0.1, 0.0]);
        let a2 = unit(&[0.9, 0.2, 0.05]);
        let b = unit(&[0.0, 0.1, 1.0]);
        assert_eq!(c.assign(&a, 2.0), 1);
        assert_eq!(c.assign(&b, 5.0), 2);
        assert_eq!(c.assign(&a2, 9.0), 1);
        assert_eq!(c.speaker_count(), 2);
    }

    #[test]
    fn short_stretches_carry_over_only_right_after_a_turn() {
        let mut c = SpeakerClusters::new(0.5);
        assert_eq!(c.carry_over(0.0, 0.5), None);
        c.assign(&unit(&[1.0, 0.0]), 10.0);
        assert_eq!(c.carry_over(11.0, 11.5), Some(1));
        assert_eq!(c.carry_over(30.0, 30.5), None);
    }

    #[test]
    fn a_lower_cap_folds_extra_voices_into_the_closest() {
        let mut c = SpeakerClusters::new(0.9);
        c.set_max(2);
        assert_eq!(c.assign(&unit(&[1.0, 0.0, 0.0]), 1.0), 1);
        assert_eq!(c.assign(&unit(&[0.0, 1.0, 0.0]), 2.0), 2);
        assert_eq!(c.assign(&unit(&[0.1, 0.9, 0.0]), 3.0), 2);
        assert_eq!(c.speaker_count(), 2);
    }

    #[test]
    fn merge_plan_folds_alike_voices_and_honours_the_expected_count() {
        let mut c = SpeakerClusters::new(0.95);
        c.assign(&unit(&[1.0, 0.0, 0.0]), 1.0); // 1
        c.assign(&unit(&[0.0, 1.0, 0.0]), 2.0); // 2
        c.assign(&unit(&[0.9, 0.3, 0.0]), 3.0); // 3, close to 1
        c.assign(&unit(&[0.0, 0.0, 1.0]), 4.0); // 4
        assert_eq!(c.speaker_count(), 4);
        // Only 1 and 3 are alike enough on their own.
        let plan = c.merge_plan(0.9, None);
        assert_eq!(plan, vec![(3, 1), (4, 3)]);
        // Expecting two people: keep merging the closest pairs.
        let plan = c.merge_plan(0.9, Some(2));
        let survivors: std::collections::HashSet<usize> = (1..=4).map(|n| plan.iter().find(|p| p.0 == n).map_or(n, |p| p.1)).collect();
        assert_eq!(survivors.len(), 2);
        assert!(plan.contains(&(3, 1)));
    }

    #[test]
    fn speaker_count_is_capped() {
        let mut c = SpeakerClusters::new(0.99);
        for i in 0..20 {
            let mut v = vec![0.0f32; 20];
            v[i] = 1.0;
            c.assign(&v, i as f64);
        }
        assert_eq!(c.speaker_count(), MAX_SPEAKERS);
    }

    #[test]
    fn fbank_shape_and_mean_removed() {
        let samples: Vec<f32> = (0..16_000).map(|i| (i as f32 * 0.05).sin() * 0.3).collect();
        let feats = Fbank::new().compute(&samples);
        assert_eq!(feats.len(), 1 + (16_000 - FRAME_LEN) / FRAME_SHIFT);
        let mean0: f32 = feats.iter().map(|r| r[0]).sum::<f32>() / feats.len() as f32;
        assert!(mean0.abs() < 1e-3);
    }
}
