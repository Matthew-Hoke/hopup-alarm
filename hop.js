// hop.js: the "are you really up?" logic for HopUp.
// Pure functions, no DOM, so it can be tested in Node (see test/hop.test.mjs).
//
// Pose landmarks come from MediaPipe Pose (33 points, x/y normalised 0..1, y grows DOWN).
// We only use: nose 0, shoulders 11/12, hips 23/24, knees 25/26, ankles 27/28.

const vis = (p) => (p ? (typeof p.visibility === 'number' ? p.visibility : 1) : 0);

export function bodyMetrics(lm) {
  if (!lm || lm.length < 29) return null;
  const core = [11, 12, 23, 24];
  for (const i of core) if (vis(lm[i]) < 0.5) return { missing: 'body' };
  if (vis(lm[27]) < 0.5 || vis(lm[28]) < 0.5) return { missing: 'feet' };
  const sh = (lm[11].y + lm[12].y) / 2;
  const hip = (lm[23].y + lm[24].y) / 2;
  const ank = (lm[27].y + lm[28].y) / 2;
  const shX = (lm[11].x + lm[12].x) / 2;
  const hipX = (lm[23].x + lm[24].x) / 2;
  const top = vis(lm[0]) >= 0.5 ? Math.min(sh, lm[0].y) : sh;
  return { sh, hip, ank, shX, hipX, top, height: ank - top };
}

// Is this a person standing up, head to feet in frame?
// Returns { ok, reason } where reason is one of:
// 'none' | 'body' | 'feet' | 'far' | 'upright' | 'sitting'
export function standingCheck(lm) {
  if (!lm) return { ok: false, reason: 'none' };
  const m = bodyMetrics(lm);
  if (!m) return { ok: false, reason: 'none' };
  if (m.missing) return { ok: false, reason: m.missing };
  if (m.ank > 0.985) return { ok: false, reason: 'feet' };
  if (m.height < 0.25) return { ok: false, reason: 'far' };
  const torso = m.hip - m.sh;
  const legs = m.ank - m.hip;
  if (torso < 0.04 || legs <= 0) return { ok: false, reason: 'upright' };
  if (Math.abs(m.shX - m.hipX) > 0.6 * torso) return { ok: false, reason: 'upright' };
  if (legs < 0.9 * torso) return { ok: false, reason: 'sitting' };
  return { ok: true, reason: 'ok' };
}

// Counts hops from pose landmarks.
// A hop = ankles AND hips rise above their recent ground level by a fraction of body
// height, then come back down within a hop-like time. Squats (hips go down) and
// walking (too slow, ankles alternate) do not count.
export class HopCounter {
  constructor(o = {}) {
    this.liftOn = o.liftOn ?? 0.06;   // ankle lift (fraction of body height) to be "in the air"
    this.hipOn = o.hipOn ?? 0.045;    // hip lift needed at the same time
    this.liftOff = o.liftOff ?? 0.03; // below this the feet are "back down"
    this.minAirMs = o.minAirMs ?? 60;
    this.maxAirMs = o.maxAirMs ?? 1200;
    this.minGapMs = o.minGapMs ?? 250;
    this.windowMs = o.windowMs ?? 2000;
    this.reset();
  }

  reset() {
    this.hops = 0;
    this.state = 'ground';
    this.hist = [];
    this.airStart = 0;
    this.peak = 0;
    this.lastHop = -1e9;
    this.H = null;
    this.s = null;
  }

  update(lm, t) {
    const m = bodyMetrics(lm);
    if (!m || m.missing) return { hops: this.hops, tracked: false, state: this.state, event: null };

    const a = 0.6; // light smoothing against landmark jitter
    if (!this.s) this.s = { ank: m.ank, hip: m.hip, h: m.height };
    else {
      this.s.ank = a * m.ank + (1 - a) * this.s.ank;
      this.s.hip = a * m.hip + (1 - a) * this.s.hip;
      this.s.h = a * m.height + (1 - a) * this.s.h;
    }
    const s = this.s;

    this.hist.push({ t, ank: s.ank, hip: s.hip });
    while (this.hist.length && t - this.hist[0].t > this.windowMs) this.hist.shift();

    if (this.state === 'ground') this.H = this.H == null ? s.h : 0.9 * this.H + 0.1 * s.h;
    const H = Math.max(this.H, 0.05);

    let groundAnk = -1, groundHip = -1;
    for (const h of this.hist) {
      if (h.ank > groundAnk) groundAnk = h.ank;
      if (h.hip > groundHip) groundHip = h.hip;
    }
    const lift = (groundAnk - s.ank) / H;
    const hipLift = (groundHip - s.hip) / H;

    let event = null;
    if (this.state === 'ground') {
      if (lift > this.liftOn && hipLift > this.hipOn && t - this.lastHop > this.minGapMs) {
        this.state = 'air';
        this.airStart = t;
        this.peak = lift;
        event = 'air';
      }
    } else {
      this.peak = Math.max(this.peak, lift);
      if (lift < this.liftOff) {
        this.state = 'ground';
        const dur = t - this.airStart;
        if (dur >= this.minAirMs && dur <= this.maxAirMs) {
          this.hops++;
          this.lastHop = t;
          event = 'hop';
        }
      } else if (t - this.airStart > this.maxAirMs) {
        this.state = 'ground'; // drifted (walked away from camera), not a hop
      }
    }
    return { hops: this.hops, tracked: true, state: this.state, lift, hipLift, event };
  }
}

// Fallback when the pose model can't load: counts bursts of whole-frame motion.
// frac = fraction of pixels that changed since the previous frame (0..1).
export class MotionHopCounter {
  constructor(o = {}) {
    this.on = o.on ?? 0.10;
    this.off = o.off ?? 0.035;
    this.minMs = o.minMs ?? 120;
    this.maxMs = o.maxMs ?? 1600;
    this.quietMs = o.quietMs ?? 200;
    this.reset();
  }
  reset() {
    this.hops = 0;
    this.state = 'quiet';
    this.start = 0;
    this.lastActive = 0;
  }
  update(frac, t) {
    let event = null;
    if (this.state === 'quiet') {
      if (frac > this.on) {
        this.state = 'active';
        this.start = t;
        this.lastActive = t;
        event = 'air';
      }
    } else if (frac > this.off) {
      this.lastActive = t;
    } else if (t - this.lastActive > this.quietMs) {
      this.state = 'quiet';
      const dur = this.lastActive - this.start;
      if (dur >= this.minMs && dur <= this.maxMs) {
        this.hops++;
        event = 'hop';
      }
    }
    return { hops: this.hops, state: this.state, event };
  }
}

// Next time the clock reads hh:mm (today if still ahead, else tomorrow).
export function nextOccurrence(hhmm, from = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(from.getTime());
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= from.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// Which loudness level (0..4) the alarm is at, `elapsedMs` after it started,
// when it should reach max after `rampSec` seconds.
export function levelAt(elapsedMs, rampSec) {
  const f = elapsedMs / (rampSec * 1000);
  if (f >= 1) return 4;
  return Math.max(0, Math.floor(f * 4));
}
