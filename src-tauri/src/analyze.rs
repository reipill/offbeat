//! Tempo (BPM), first beat and loudness of a song, measured natively. The same method as the app's
//! tempo worker (src/tempo.worker.ts), but decoding here is many times faster than in the web
//! view and doesn't touch the interface. Formats symphonia can't decode (Opus) return an error,
//! and the app measures those in the web view instead.

use serde::Serialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const HOP: usize = 256;
/// Audio is brought down to about this rate (whole-number steps) before measuring.
const TARGET_SR: u32 = 22050;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    bpm: Option<f64>,
    /// Time of the first beat, seconds.
    offset: f64,
    /// dB (same measure as the web-view version, for Normalize volume).
    loudness: Option<f64>,
    duration_ms: u64,
}

/// Decoded audio: a mono mix, and the power (mean of the channels' squares) per sample.
struct Decoded {
    mono: Vec<f32>,
    power: Vec<f32>,
    sr: u32,
    duration_ms: u64,
}

fn decode(path: &str) -> Result<Decoded, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = std::path::Path::new(path).extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("unsupported: {e}"))?;
    let mut format = probed.format;
    let track = format.tracks().iter().find(|t| t.codec_params.codec != CODEC_TYPE_NULL).ok_or("unsupported: no audio track")?;
    let track_id = track.id;
    let sr = track.codec_params.sample_rate.ok_or("unsupported: unknown sample rate")?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("unsupported: {e}"))?;

    // Whole-number downsampling by averaging (also smooths away what can't be kept).
    let step = (sr / TARGET_SR).max(1) as usize;
    let mut mono = Vec::new();
    let mut power = Vec::new();
    let (mut acc_m, mut acc_p, mut n_acc) = (0f32, 0f32, 0usize);
    let mut frames: u64 = 0;
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(Error::ResetRequired) => break,
            Err(e) => return Err(e.to_string()),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(Error::DecodeError(_)) => continue, // a damaged packet: skip it
            Err(e) => return Err(e.to_string()),
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        if buf.as_ref().map(|b| b.capacity() < decoded.capacity() * ch).unwrap_or(true) {
            buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        }
        let sb = buf.as_mut().unwrap();
        sb.copy_interleaved_ref(decoded);
        for frame in sb.samples().chunks(ch) {
            let (mut m, mut p) = (0f32, 0f32);
            for &x in frame {
                m += x;
                p += x * x;
            }
            acc_m += m / ch as f32;
            acc_p += p / ch as f32;
            n_acc += 1;
            if n_acc == step {
                mono.push(acc_m / step as f32);
                power.push(acc_p / step as f32);
                acc_m = 0.0;
                acc_p = 0.0;
                n_acc = 0;
            }
        }
        frames += (sb.samples().len() / ch) as u64;
    }
    Ok(Decoded { mono, power, sr: sr / step as u32, duration_ms: frames * 1000 / sr as u64 })
}

/// Average power of 400 ms blocks, ignoring silence and quiet passages (like LUFS gating).
fn loudness(power: &[f32], sr: u32) -> Option<f64> {
    let block = (sr as f64 * 0.4).round() as usize;
    let hop = (block / 4).max(1);
    if block == 0 || power.len() < block {
        return None;
    }
    // Running sum, so each block is O(1).
    let mut prefix = Vec::with_capacity(power.len() + 1);
    prefix.push(0f64);
    for &p in power {
        prefix.push(prefix.last().unwrap() + p as f64);
    }
    let mut blocks = Vec::new();
    let mut s = 0;
    while s + block <= power.len() {
        blocks.push((prefix[s + block] - prefix[s]) / block as f64);
        s += hop;
    }
    let abs: Vec<f64> = blocks.into_iter().filter(|&p| p > 1e-7).collect(); // -70 dB
    if abs.is_empty() {
        return None;
    }
    let mean = abs.iter().sum::<f64>() / abs.len() as f64;
    let gated: Vec<f64> = abs.into_iter().filter(|&p| p > mean * 0.1).collect(); // within 10 dB
    let m = gated.iter().sum::<f64>() / gated.len().max(1) as f64;
    Some((10.0 * m.log10() * 10.0).round() / 10.0)
}

/// Autocorrelation tempo estimate over the onset curve, BPM in [lo, hi].
fn best_tempo(o: &[f32], lo: f64, hi: f64, ofps: f64) -> Option<f64> {
    let max_lag = ((ofps * 60.0) / lo).ceil() as usize * 2 + 2;
    let min_lag = (((ofps * 60.0) / (hi * 2.0)).floor() as isize - 1).max(1) as usize;
    let n = o.len();
    let mut r = vec![0f64; max_lag + 2];
    for l in min_lag..=max_lag {
        if l >= n {
            break;
        }
        let mut s = 0f64;
        for i in 0..n - l {
            s += o[i] as f64 * o[i + l] as f64;
        }
        r[l] = s / (n - l).max(1) as f64;
    }
    let at = |lag: f64| {
        let i = lag.floor() as usize;
        let f = lag - i as f64;
        r.get(i).copied().unwrap_or(0.0) * (1.0 - f) + r.get(i + 1).copied().unwrap_or(0.0) * f
    };
    let (mut best, mut best_score) = (0f64, f64::NEG_INFINITY);
    let mut bpm = lo;
    while bpm <= hi {
        let lag = (ofps * 60.0) / bpm;
        let mut score = at(lag) + 0.5 * at(lag * 2.0) + 0.25 * at(lag / 2.0);
        // Prefer common tempos (around 120) when two octaves score alike.
        score *= (-0.5 * ((bpm / 120.0).log2() / 0.9).powi(2)).exp();
        if score > best_score {
            best_score = score;
            best = bpm;
        }
        bpm += 0.25;
    }
    (best_score > 0.0).then_some(best)
}

fn tempo(mono: &[f32], sr: u32) -> (Option<f64>, f64) {
    let ofps = sr as f64 / HOP as f64;
    let n = mono.len();
    if n < 512 {
        return (None, 0.0);
    }
    let frames = (n - 512) / HOP;
    if (frames as f64) < ofps * 8.0 {
        return (None, 0.0);
    }
    // Onset strength: full band plus a low band (kick drums), positive log-energy change.
    let a = (-2.0 * std::f64::consts::PI * 150.0 / sr as f64).exp() as f32;
    let mut low = vec![0f32; n];
    for i in 1..n {
        low[i] = (1.0 - a) * mono[i] + a * low[i - 1];
    }
    let mut onset = vec![0f32; frames];
    let (mut pf, mut pl) = (0f32, 0f32);
    for (f, slot) in onset.iter_mut().enumerate() {
        let s = f * HOP;
        let (mut ef, mut el) = (0f32, 0f32);
        for i in s..s + 512 {
            ef += mono[i] * mono[i];
            el += low[i] * low[i];
        }
        let lf = (1e-7 + ef).ln();
        let ll = (1e-7 + el).ln();
        *slot = if f > 0 { (lf - pf).max(0.0) + 1.5 * (ll - pl).max(0.0) } else { 0.0 };
        pf = lf;
        pl = ll;
    }
    // Remove the slowly varying part so autocorrelation sees beats, not loudness.
    let win = (ofps * 0.4).round().max(1.0) as usize;
    let mut o = vec![0f32; frames];
    let mut acc = 0f32;
    for f in 0..frames {
        acc += onset[f];
        if f >= win {
            acc -= onset[f - win];
        }
        o[f] = (onset[f] - acc / (f + 1).min(win) as f32).max(0.0);
    }
    let Some(global) = best_tempo(&o, 60.0, 200.0, ofps) else { return (None, 0.0) };
    let period = (ofps * 60.0) / global;
    let (mut best_off, mut best_sum) = (0f64, -1f64);
    let mut off = 0f64;
    while off < period {
        let mut sum = 0f64;
        let mut k = off;
        while (k.round() as usize) < frames {
            sum += o[k.round() as usize] as f64;
            k += period;
        }
        if sum > best_sum {
            best_sum = sum;
            best_off = off;
        }
        off += 0.5;
    }
    (Some((global * 10.0).round() / 10.0), best_off / ofps)
}

#[tauri::command]
pub async fn analyze_audio(path: String) -> Result<Analysis, String> {
    let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !crate::extra::AUDIO_EXT.contains(&ext.as_str()) {
        return Err("Not an audio file".into());
    }
    tokio::task::spawn_blocking(move || {
        let d = decode(&path)?;
        let (bpm, offset) = tempo(&d.mono, d.sr);
        Ok(Analysis { bpm, offset, loudness: loudness(&d.power, d.sr), duration_ms: d.duration_ms })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    /// A click track at 120 BPM (made with ffmpeg) should measure as 120. Run with --ignored.
    #[test]
    #[ignore]
    fn measures_click_track() {
        let d = super::decode("/tmp/st/click.m4a").unwrap();
        let (bpm, _) = super::tempo(&d.mono, d.sr);
        assert!(bpm.map(|b| (b - 120.0).abs() < 1.5).unwrap_or(false), "{bpm:?}");
        eprintln!("native: bpm {bpm:?} loudness {:?} sr {} ms {}", super::loudness(&d.power, d.sr), d.sr, d.duration_ms);
        assert!(super::loudness(&d.power, d.sr).is_some());
    }
}
