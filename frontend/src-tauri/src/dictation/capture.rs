//! Microphone capture for dictation.
//!
//! cpal streams are not Send, so each recording owns a dedicated thread that opens
//! the microphone, collects mono samples until told to stop, then hands them back.

use cpal::traits::{DeviceTrait, StreamTrait};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

/// Hard cap on buffered audio (matches the 3 minute clip limit, plus slack).
const MAX_SECONDS: usize = 200;

pub struct Recorder {
    stop_tx: mpsc::Sender<()>,
    handle: Option<JoinHandle<Result<(Vec<f32>, u32), String>>>,
    live: LiveAudio,
}

/// A read-only view of what has been recorded so far, at the microphone's own rate, so long dictations can be
/// transcribed in pieces while the user is still talking.
#[derive(Clone)]
pub struct LiveAudio {
    buffer: Arc<Mutex<Vec<f32>>>,
    pub rate: u32,
}

impl LiveAudio {
    /// Samples recorded from `from` on (mono, microphone rate).
    pub fn since(&self, from: usize) -> Vec<f32> {
        self.buffer.lock().map(|b| b.get(from..).map(|s| s.to_vec()).unwrap_or_default()).unwrap_or_default()
    }
}

impl Recorder {
    /// Opens the microphone (the one picked in Recording settings, else the system
    /// default) and starts buffering. Returns once the stream is running.
    pub fn start(preferred_mic: Option<String>) -> Result<Self, String> {
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<LiveAudio, String>>();
        let handle = std::thread::Builder::new()
            .name("minuet-dictation-mic".into())
            .spawn(move || run_capture(preferred_mic, stop_rx, ready_tx))
            .map_err(|e| format!("Could not start the microphone thread: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(live)) => Ok(Self { stop_tx, handle: Some(handle), live }),
            Ok(Err(e)) => {
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                let _ = stop_tx.send(());
                Err("The microphone did not start in time".to_string())
            }
        }
    }

    pub fn live(&self) -> LiveAudio {
        self.live.clone()
    }

    /// Stops recording and returns mono 16 kHz samples.
    pub fn stop(mut self) -> Result<Vec<f32>, String> {
        let _ = self.stop_tx.send(());
        let handle = self
            .handle
            .take()
            .ok_or_else(|| "Recorder was already stopped".to_string())?;
        let (mono, rate) = handle
            .join()
            .map_err(|_| "The microphone thread stopped unexpectedly".to_string())??;
        crate::audio::audio_processing::resample(&mono, rate, 16_000).map_err(|e| e.to_string())
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        // A recorder dropped without stop() (for example on cancel) still closes the mic.
        let _ = self.stop_tx.send(());
    }
}

fn open_device(preferred_mic: Option<String>) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
    tauri::async_runtime::block_on(async move {
        if let Some(name) = preferred_mic.filter(|n| !n.trim().is_empty()) {
            // Saved names may or may not carry the "(input)" suffix the parser wants.
            let name = if name.to_lowercase().ends_with("(input)") { name } else { format!("{name} (input)") };
            match crate::audio::parse_audio_device(&name) {
                Ok(device) => match crate::audio::get_device_and_config(&device).await {
                    Ok(found) => return Ok(found),
                    Err(e) => log::warn!("Dictation: preferred mic '{name}' unavailable ({e}); using the default"),
                },
                Err(e) => log::warn!("Dictation: could not parse mic '{name}' ({e}); using the default"),
            }
        }
        let device = crate::audio::default_input_device().map_err(|e| format!("No microphone found: {e}"))?;
        crate::audio::get_device_and_config(&device)
            .await
            .map_err(|e| format!("Could not open the microphone: {e}"))
    })
}

fn run_capture(
    preferred_mic: Option<String>,
    stop_rx: mpsc::Receiver<()>,
    ready_tx: mpsc::Sender<Result<LiveAudio, String>>,
) -> Result<(Vec<f32>, u32), String> {
    let fail = |msg: String, ready_tx: &mpsc::Sender<Result<LiveAudio, String>>| {
        let _ = ready_tx.send(Err(msg.clone()));
        Err(msg)
    };

    let (device, config) = match open_device(preferred_mic) {
        Ok(v) => v,
        Err(e) => return fail(e, &ready_tx),
    };
    let rate = config.sample_rate().0;
    let channels = config.channels().max(1) as usize;
    let cap = rate as usize * MAX_SECONDS;
    let buffer: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(rate as usize * 20)));

    let stream = match build_stream(&device, &config, channels, cap, buffer.clone()) {
        Ok(s) => s,
        Err(e) => return fail(e, &ready_tx),
    };
    if let Err(e) = stream.play() {
        return fail(format!("Could not start the microphone: {e}"), &ready_tx);
    }
    let _ = ready_tx.send(Ok(LiveAudio { buffer: buffer.clone(), rate }));

    // Wait for stop (or the Recorder being dropped, which closes the channel).
    let _ = stop_rx.recv();
    drop(stream);

    let samples = buffer.lock().map(|mut b| std::mem::take(&mut *b)).unwrap_or_default();
    Ok((samples, rate))
}

fn push_mono<T: Copy>(data: &[T], channels: usize, cap: usize, buffer: &Mutex<Vec<f32>>, to_f32: impl Fn(T) -> f32) {
    let Ok(mut buf) = buffer.lock() else { return };
    if buf.len() >= cap {
        return;
    }
    if channels <= 1 {
        buf.extend(data.iter().map(|&s| to_f32(s)));
    } else {
        for frame in data.chunks(channels) {
            let sum: f32 = frame.iter().map(|&s| to_f32(s)).sum();
            buf.push(sum / frame.len() as f32);
        }
    }
}

fn build_stream(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    channels: usize,
    cap: usize,
    buffer: Arc<Mutex<Vec<f32>>>,
) -> Result<cpal::Stream, String> {
    let stream_config: cpal::StreamConfig = config.clone().into();
    let on_error = |err: cpal::StreamError| log::error!("Dictation microphone stream error: {err}");

    let result = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &stream_config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| push_mono(data, channels, cap, &buffer, |s| s),
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &stream_config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                push_mono(data, channels, cap, &buffer, |s| s as f32 / i16::MAX as f32)
            },
            on_error,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream(
            &stream_config,
            move |data: &[i32], _: &cpal::InputCallbackInfo| {
                push_mono(data, channels, cap, &buffer, |s| s as f32 / i32::MAX as f32)
            },
            on_error,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &stream_config,
            move |data: &[u16], _: &cpal::InputCallbackInfo| {
                push_mono(data, channels, cap, &buffer, |s| (s as f32 - 32_768.0) / 32_768.0)
            },
            on_error,
            None,
        ),
        other => return Err(format!("Unsupported microphone sample format: {other:?}")),
    };
    result.map_err(|e| format!("Could not open the microphone stream: {e}"))
}
