// sounds.js: builds HopUp's alarm sounds in code (no audio files to download).
// Five loops, each harsher and louder than the last. Level 4 is full-scale clipped
// square waves: the loudest a phone speaker can be driven at a given volume setting.

export const SR = 44100;

function tone(buf, start, dur, freqAt, amp, drive) {
  const i0 = Math.floor(start * SR);
  const n = Math.floor(dur * SR);
  const fade = Math.floor(0.004 * SR);
  let phase = 0;
  for (let i = 0; i < n && i0 + i < buf.length; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * freqAt(t / dur)) / SR;
    // drive > 0 turns a sine into a near-square wave (louder, harsher)
    let v = drive > 0 ? Math.tanh(drive * Math.sin(phase)) / Math.tanh(drive) : Math.sin(phase);
    const env = Math.min(1, i / fade, (n - i) / fade);
    buf[i0 + i] += v * amp * env;
  }
}

function clip(buf) {
  for (let i = 0; i < buf.length; i++) buf[i] = Math.max(-1, Math.min(1, buf[i]));
  return buf;
}

// Returns Float32Array samples (mono, SR) for loudness level 0..4.
export function renderLevel(level) {
  const len = 4; // seconds per loop
  const buf = new Float32Array(len * SR);
  const steady = (f) => () => f;
  const sweep = (a, b) => (x) => a + (b - a) * x;

  if (level === 0) {
    // beep-beep-beep-beep ... pause
    for (let p = 0; p < len; p += 1) for (let k = 0; k < 4; k++) tone(buf, p + k * 0.15, 0.09, steady(2300), 0.5, 3);
  } else if (level === 1) {
    for (let p = 0; p < len; p += 0.8) for (let k = 0; k < 4; k++) tone(buf, p + k * 0.12, 0.08, steady(2700), 0.66, 6);
  } else if (level === 2) {
    // wailing siren
    for (let p = 0; p < len; p += 1) {
      tone(buf, p, 0.5, sweep(900, 2600), 0.8, 5);
      tone(buf, p + 0.5, 0.5, sweep(2600, 900), 0.8, 5);
    }
  } else if (level === 3) {
    // fast whoop + piercing beeps on top
    for (let p = 0; p < len; p += 0.6) {
      tone(buf, p, 0.3, sweep(1200, 3000), 0.7, 8);
      tone(buf, p + 0.3, 0.3, sweep(3000, 1200), 0.7, 8);
      tone(buf, p + 0.05, 0.08, steady(3150), 0.35, 10);
      tone(buf, p + 0.35, 0.08, steady(3150), 0.35, 10);
    }
  } else {
    // MAX: two-tone alarm, hard clipped square waves at full scale
    for (let p = 0; p < len; p += 0.25) {
      tone(buf, p, 0.125, steady(2900), 1.4, 20);
      tone(buf, p + 0.125, 0.125, steady(2050), 1.4, 20);
    }
  }
  return clip(buf);
}

// Nearly silent loop. Playing it keeps iPhone's audio session open all night,
// so the alarm can start later without a tap and plays through the silent switch.
export function renderSilence() {
  const buf = new Float32Array(SR); // 1 s
  for (let i = 0; i < buf.length; i++) buf[i] = (i % 2 ? 1 : -1) / 32768; // inaudible dither
  return buf;
}

export function wavBlob(samples) {
  const n = samples.length;
  const ab = new ArrayBuffer(44 + n * 2);
  const v = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  return new Blob([ab], { type: 'audio/wav' });
}
