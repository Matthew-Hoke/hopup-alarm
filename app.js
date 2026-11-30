// app.js: HopUp alarm. Screens: setup -> armed -> ringing -> challenge -> done.
import { renderLevel, renderSilence, wavBlob, SR } from './sounds.js';
import { standingCheck, HopCounter, MotionHopCounter, nextOccurrence, levelAt } from './hop.js';

// Google's MediaPipe pose model (loaded by the phone, cached by sw.js for offline use).
const VISION_VER = '0.10.14';
const VISION_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VER}/vision_bundle.mjs`;
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VER}/wasm`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const HOPS_NEEDED = 3;
const STAND_HOLD_MS = 1500;
const RING_MAX_AGE = 3 * 3600e3;

const $ = (id) => document.getElementById(id);
const KEY = 'hopup.v1';
const state = Object.assign(
  { name: '', time: '07:00', ramp: 40, alarmAt: null, ringingSince: null, facing: 'user',
    stopWith: 'hops', lastDoneAt: null, fromWake: false },
  safeJSON(localStorage.getItem(KEY)) || {}
);
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
const spokenName = () => (state.name || '').trim();
const shownName = () => (spokenName() || 'hey you').toUpperCase();

// ---------------------------------------------------------------- screens
const SCREENS = ['setup', 'armed', 'ringing', 'challenge', 'done'];
let current = 'setup';
function show(id) {
  current = id;
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  document.body.classList.toggle('night', id === 'armed');
  document.body.classList.toggle('challenge', id === 'challenge');
  window.scrollTo(0, 0);
}
function showGate(title, text) { $('gateTitle').textContent = title; $('gateText').textContent = text || ''; $('gate').classList.remove('hidden'); }
function hideGate() { $('gate').classList.add('hidden'); }

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function fmtIn(ms) {
  if (ms < 60000) return `${Math.max(0, Math.ceil(ms / 1000))} sec`;
  const m = Math.round(ms / 60000), h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

// ---------------------------------------------------------------- sound
// Main path: one <audio> element, unlocked by the tap that arms the alarm. It loops near-silence
// all night (keeps the audio session open, so it plays even with the silent switch on), then
// swaps to louder and louder alarm loops. Backup path: Web Audio, unlocked by the same tap.
const player = $('player');
let urls = null, silentUrl = null, raw = null;
function buildSounds() {
  if (urls) return;
  raw = [0, 1, 2, 3, 4].map(renderLevel);
  urls = raw.map((s) => URL.createObjectURL(wavBlob(s)));
  silentUrl = URL.createObjectURL(wavBlob(renderSilence()));
}

const audio = {
  ctx: null, src: null, buffers: [], level: -1, mode: 'off', usingCtx: false,

  unlock() { // call only inside a tap handler
    buildSounds();
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    try {
      if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.ctx.resume();
      const s = this.ctx.createBufferSource();
      s.buffer = this.ctx.createBuffer(1, 1, 22050);
      s.connect(this.ctx.destination);
      s.start(0);
    } catch {}
    if (this.mode !== 'alarm') this.playSilent();
  },

  playSilent() {
    this.mode = 'silent'; this.level = -1; this.stopCtx(); this.usingCtx = false;
    player.loop = true; player.src = silentUrl;
    player.play().catch(() => {});
  },

  setLevel(n) {
    if (this.mode === 'alarm' && n === this.level) return;
    buildSounds();
    this.mode = 'alarm'; this.level = n;
    if (this.usingCtx) { this.playCtx(n); return; }
    player.loop = true; player.src = urls[n];
    player.play().then(hideGate).catch((e) => { if (e.name !== 'AbortError') this.fallback(); });
  },

  fallback() { // the <audio> element was blocked: try Web Audio, otherwise ask for a tap
    const ctx = this.ctx;
    if (ctx && ctx.state === 'running') { this.usingCtx = true; this.playCtx(this.level); return; }
    if (ctx) ctx.resume().then(() => {
      if (ctx.state === 'running' && this.mode === 'alarm') { this.usingCtx = true; this.playCtx(this.level); hideGate(); }
    }).catch(() => {});
    showGate('TAP ANYWHERE', 'iPhone needs one tap to let the alarm make sound.');
  },

  playCtx(n) {
    this.stopCtx();
    const ctx = this.ctx;
    if (!this.buffers[n]) {
      const b = ctx.createBuffer(1, raw[n].length, SR);
      b.copyToChannel(raw[n], 0);
      this.buffers[n] = b;
    }
    const s = ctx.createBufferSource();
    s.buffer = this.buffers[n]; s.loop = true;
    s.connect(ctx.destination); s.start();
    this.src = s;
  },
  stopCtx() { try { this.src && this.src.stop(); } catch {} this.src = null; },

  ensure() { // restart whatever should be playing (after interruptions, camera start, etc.)
    if (this.mode === 'alarm') {
      if (this.usingCtx) { if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); }
      else if (player.paused) player.play().catch((e) => { if (e.name !== 'AbortError') this.fallback(); });
    } else if (this.mode === 'silent' && player.paused) player.play().catch(() => {});
  },

  stop() {
    this.mode = 'off'; this.level = -1; this.usingCtx = false; this.stopCtx();
    player.pause(); player.removeAttribute('src'); player.load();
  },
};
// Pausing from the lock screen / Control Center doesn't work while ringing.
player.addEventListener('pause', () => { if (audio.mode !== 'off') setTimeout(() => audio.ensure(), 150); });
if ('mediaSession' in navigator) {
  for (const a of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack', 'seekto']) {
    try { navigator.mediaSession.setActionHandler(a, () => audio.ensure()); } catch {}
  }
}
function setMediaTitle(title) {
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title, artist: 'HopUp', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  } catch {}
}

// ---------------------------------------------------------------- voice
const speech = {
  ok: 'speechSynthesis' in window, on: false, timer: null, i: 0, voice: null,
  pickVoice() {
    const vs = speechSynthesis.getVoices();
    this.voice = vs.find((v) => /en[-_]US/i.test(v.lang) && /Samantha|Aaron|Alex|Nicky|Evan/i.test(v.name))
      || vs.find((v) => /^en/i.test(v.lang)) || null;
  },
  say(text, { rate = 1.05, pitch = 1.3, volume = 1 } = {}) {
    if (!this.ok) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US'; u.rate = rate; u.pitch = pitch; u.volume = volume;
      if (!this.voice) this.pickVoice();
      if (this.voice) u.voice = this.voice;
      speechSynthesis.speak(u);
    } catch {}
  },
  phrases() {
    const n = spokenName() || 'Hey you';
    if (current === 'challenge') return [`${n}! Stand up and hop!`, `Three hops, ${n}! Go!`, `${n}! Hop! Hop! Hop!`];
    return [`${n}! Wake up!`, `${n}! Get out of bed!`, `${n}! This alarm is not going to stop!`,
      `Wake up, ${n}! Wake up!`, `${n}! Stand up and do three hops!`];
  },
  startYelling() {
    if (this.on || !this.ok) return;
    this.on = true;
    const tick = () => {
      if (!this.on) return;
      if (!speechSynthesis.speaking && !speechSynthesis.pending) {
        const p = this.phrases();
        this.say(p[this.i++ % p.length], { rate: 1.1, pitch: 1.45 });
      }
    };
    tick();
    this.timer = setInterval(tick, 1200);
  },
  stopAll() { this.on = false; clearInterval(this.timer); if (this.ok) speechSynthesis.cancel(); },
};
if (speech.ok) speechSynthesis.addEventListener?.('voiceschanged', () => speech.pickVoice());

// ---------------------------------------------------------------- keep the screen on
let wakeLock = null, wakeOk = null;
async function keepAwake() {
  if (wakeLock) return true;
  if (!('wakeLock' in navigator)) { wakeOk = false; return false; }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
    wakeOk = true;
  } catch { wakeOk = false; }
  return wakeOk;
}
function releaseAwake() { if (wakeLock) wakeLock.release().catch(() => {}); wakeLock = null; }

// ---------------------------------------------------------------- pose model
let posePromise = null;
function loadPose() {
  if (!posePromise) {
    posePromise = (async () => {
      const vision = await import(VISION_URL);
      const files = await vision.FilesetResolver.forVisionTasks(WASM_URL);
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO', numPoses: 1,
        minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      try { return await vision.PoseLandmarker.createFromOptions(files, opts('CPU')); }
      catch { return await vision.PoseLandmarker.createFromOptions(files, opts('GPU')); }
    })();
    posePromise.catch(() => { posePromise = null; });
  }
  return posePromise;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
function poseStatus() {
  const el = $('poseStatus');
  el.className = 'status'; el.textContent = 'Hop checker: loading (needs internet the first time)…';
  withTimeout(loadPose(), 45000).then(() => {
    el.className = 'status ok'; el.textContent = 'Hop checker: ready ✓ (pose AI)';
  }).catch(() => {
    el.className = 'status bad'; el.textContent = 'Hop checker: pose AI didn\'t load, so it will use basic motion mode. Connect to the internet and reopen to retry.';
  });
}

// ---------------------------------------------------------------- arming
function readInputs() {
  state.name = $('name').value.trim();
  state.time = $('time').value || '07:00';
  state.ramp = Number($('ramp').value) || 40;
  save();
}

function arm(test) {
  readInputs();
  audio.unlock();
  keepAwake().then(updateArmed);
  state.alarmAt = test ? Date.now() + 10000 : nextOccurrence(state.time);
  state.ringingSince = null;
  state.fromWake = false;
  save();
  const n = spokenName();
  if (test) speech.say('Test alarm in ten seconds.', { rate: 1, pitch: 1 });
  else speech.say(`Alarm set for ${fmtTime(state.alarmAt)}. Good night${n ? ', ' + n : ''}.`, { rate: 1, pitch: 1 });
  setMediaTitle(`Alarm set for ${fmtTime(state.alarmAt)}`);
  show('armed');
  updateArmed();
  loadPose().catch(() => {});
}

function updateArmed() {
  if (!state.alarmAt) return;
  $('armedNow').textContent = fmtTime(Date.now());
  $('armedInfo').textContent = `Alarm ${fmtTime(state.alarmAt)} · rings in ${fmtIn(state.alarmAt - Date.now())}`;
  const warn = $('armedWarn');
  if (wakeOk === false) {
    warn.textContent = 'Screen may auto-lock and stop the alarm. Tap here, or set Settings › Display & Brightness › Auto-Lock › Never.';
    warn.classList.remove('hidden');
  } else warn.classList.add('hidden');
}

function disarm() {
  state.alarmAt = null; save();
  audio.stop(); speech.stopAll(); releaseAwake();
  show('setup');
}

// ---------------------------------------------------------------- ringing
function ring() {
  state.alarmAt = null;
  state.ringingSince = Date.now();
  save();
  startRinging();
}
function startRinging() {
  if (current !== 'challenge') show('ringing');
  $('ringName').textContent = shownName() + '!';
  const hops = state.stopWith !== 'hold';
  $('imup').classList.toggle('hidden', !hops);
  $('holdStop').classList.toggle('hidden', hops);
  $('ringHelp').textContent = hops
    ? 'Prop the phone up, step back so it can see you from head to toe, then do 3 hops. The alarm only stops when you do.'
    : 'Hold the button for 3 seconds to turn the alarm off.';
  setMediaTitle('WAKE UP');
  keepAwake();
  escalate();
}
function escalate() {
  if (!state.ringingSince) return;
  const lvl = levelAt(Date.now() - state.ringingSince, state.ramp);
  audio.setLevel(lvl);
  document.body.dataset.level = String(lvl);
  if (lvl >= 4) speech.startYelling();
}

// ---------------------------------------------------------------- camera challenge
const cam = $('cam');
const view = $('view');
const vctx = view.getContext('2d');
const small = document.createElement('canvas');
const sctx = small.getContext('2d', { willReadFrequently: true });
let ch = null;

const REASONS = {
  none: 'Step back so I can see you head to toe',
  body: 'Step back. I need your whole body',
  feet: 'I can\'t see your feet. Step back or tilt the phone',
  far: 'Come a little closer',
  upright: 'Stand up straight!',
  sitting: 'Get UP! Standing, not sitting',
};
function coach(t) { if ($('coach').textContent !== t) $('coach').textContent = t; }
function step(id, on) { $(id).classList.toggle('on', on); }

async function startCamera() {
  stopCamera();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: state.facing, width: { ideal: 640 }, height: { ideal: 480 } },
  });
  cam.srcObject = stream;
  cam.muted = true;
  await cam.play().catch(() => {});
  const t0 = Date.now();
  while (!cam.videoWidth && Date.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 50));
  if (!cam.videoWidth) throw new Error('no video');
  view.width = cam.videoWidth;
  view.height = cam.videoHeight;
  small.width = 48;
  small.height = Math.max(24, Math.round((48 * cam.videoHeight) / cam.videoWidth));
}
function stopCamera() {
  const s = cam.srcObject;
  if (s) s.getTracks().forEach((t) => t.stop());
  cam.srcObject = null;
}

async function startChallenge() {
  show('challenge');
  $('retry').classList.add('hidden');
  $('hopCount').textContent = `0/${HOPS_NEEDED}`;
  step('stepStand', false); step('stepPhoto', false); step('stepHop', false);
  if (ch) ch.active = false;
  const me = (ch = {
    active: true, phase: 'stand', standSince: 0, lastT: 0, prev: null,
    hop: new HopCounter(), motion: new MotionHopCounter(),
    standPhoto: null, airPhoto: null, mode: 'pose', pose: null, phaseStart: 0,
  });
  coach('Starting camera…');
  try {
    await startCamera();
  } catch (e) {
    me.active = false;
    coach(e && e.name === 'NotAllowedError'
      ? 'Camera blocked. Tap "Try camera again" and press Allow.'
      : 'Camera didn\'t start. Tap "Try camera again".');
    $('retry').classList.remove('hidden');
    audio.ensure();
    return;
  }
  audio.ensure(); // the camera can interrupt sound on iPhone; restart it
  setTimeout(() => audio.ensure(), 800);
  if (!me.active) return;
  coach('Loading hop checker…');
  try { me.pose = await withTimeout(loadPose(), 15000); } catch { me.pose = null; }
  if (!me.active) return;
  me.mode = me.pose ? 'pose' : 'motion';
  me.phaseStart = performance.now();
  requestAnimationFrame(loop);
}

function loop(t) {
  const me = ch;
  if (!me || !me.active) return;
  requestAnimationFrame(loop);
  if (cam.readyState < 2 || t - me.lastT < 33) return;
  me.lastT = t;
  const mirror = state.facing === 'user';
  const w = view.width, h = view.height;
  vctx.save();
  if (mirror) { vctx.translate(w, 0); vctx.scale(-1, 1); }
  vctx.drawImage(cam, 0, 0, w, h);
  vctx.restore();
  if (me.mode === 'pose') posePass(me, t, mirror);
  else motionPass(me, t);
}

function posePass(me, t, mirror) {
  let lm = null;
  try { lm = me.pose.detectForVideo(cam, t).landmarks?.[0] || null; }
  catch { me.mode = 'motion'; me.phaseStart = t; return; }

  if (me.phase === 'stand') {
    const st = standingCheck(lm);
    drawSkeleton(lm, mirror, st.ok);
    step('stepStand', st.ok);
    if (st.ok) {
      if (!me.standSince) me.standSince = t;
      const left = STAND_HOLD_MS - (t - me.standSince);
      if (left <= 0) gotStanding(me);
      else coach(`Hold still… ${Math.ceil(left / 500)}`);
    } else {
      me.standSince = 0;
      coach(REASONS[st.reason] || REASONS.none);
    }
  } else if (me.phase === 'hop') {
    const r = me.hop.update(lm, t);
    drawSkeleton(lm, mirror, r.tracked);
    if (r.event === 'air') me.airPhoto = snap('MID-HOP');
    if (r.event === 'hop') onHop(me, r.hops);
    else if (!r.tracked) coach('Stay in frame, head to toe!');
    else if (r.hops === 0) coach('Now HOP! 3 times');
  }
}

function motionPass(me, t) {
  sctx.drawImage(cam, 0, 0, small.width, small.height);
  const d = sctx.getImageData(0, 0, small.width, small.height).data;
  const g = new Uint8Array(d.length / 4);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  let changed = 0;
  if (me.prev) for (let i = 0; i < g.length; i++) if (Math.abs(g[i] - me.prev[i]) > 28) changed++;
  const frac = me.prev ? changed / g.length : 0;
  me.prev = g;

  if (me.phase === 'stand') {
    const left = 5000 - (t - me.phaseStart);
    if (left > 0) coach(`Basic mode: stand back, whole body in view… ${Math.ceil(left / 1000)}`);
    else { step('stepStand', true); gotStanding(me); }
  } else if (me.phase === 'hop') {
    const r = me.motion.update(frac, t);
    if (r.event === 'air') me.airPhoto = snap('MID-HOP');
    if (r.event === 'hop') onHop(me, r.hops);
    else if (r.hops === 0) coach('HOP 3 times! Pause between hops');
  }
}

function gotStanding(me) {
  me.standPhoto = snap('STANDING');
  me.phase = 'hop';
  me.hop.reset(); me.motion.reset();
  step('stepPhoto', true);
  coach('📸 Got you! Now HOP 3 times');
  speech.say('Got you. Now hop three times!', { rate: 1.1, pitch: 1.3 });
}

function onHop(me, n) {
  const el = $('hopCount');
  el.textContent = `${Math.min(n, HOPS_NEEDED)}/${HOPS_NEEDED}`;
  el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  if (speech.ok) speechSynthesis.cancel();
  speech.say(['One!', 'Two!', 'Three!'][Math.min(n, 3) - 1] || 'Hop!', { rate: 1.2, pitch: 1.5 });
  if (n >= HOPS_NEEDED) finishAlarm(me);
  else coach(`${n}! Keep going`);
}

function snap(label) {
  const c = document.createElement('canvas');
  const w = Math.min(480, cam.videoWidth || 480);
  const h = Math.round(((cam.videoHeight || 640) * w) / (cam.videoWidth || 480));
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  if (state.facing === 'user') { x.translate(w, 0); x.scale(-1, 1); }
  x.drawImage(cam, 0, 0, w, h);
  x.setTransform(1, 0, 0, 1, 0, 0);
  const bar = Math.round(h * 0.07);
  x.fillStyle = '#000000'; x.fillRect(0, h - bar, w, bar);
  x.fillStyle = '#ffffff'; x.font = `bold ${Math.round(bar * 0.5)}px -apple-system, sans-serif`;
  x.textBaseline = 'middle';
  const when = new Date().toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  x.fillText(`HOPUP · ${label} ✓ · ${when}`, Math.round(bar * 0.3), h - bar / 2);
  return c;
}

const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [11, 13], [13, 15], [12, 14], [14, 16]];
function drawSkeleton(lm, mirror, good) {
  if (!lm) return;
  const w = view.width, h = view.height;
  const P = (i) => [(mirror ? 1 - lm[i].x : lm[i].x) * w, lm[i].y * h];
  vctx.lineWidth = Math.max(3, w / 120);
  vctx.strokeStyle = good ? '#2fd27a' : '#ff9a1f';
  vctx.fillStyle = vctx.strokeStyle;
  for (const [a, b] of BONES) {
    if ((lm[a].visibility ?? 1) < 0.4 || (lm[b].visibility ?? 1) < 0.4) continue;
    const [x1, y1] = P(a), [x2, y2] = P(b);
    vctx.beginPath(); vctx.moveTo(x1, y1); vctx.lineTo(x2, y2); vctx.stroke();
  }
  for (const i of [0, 11, 12, 23, 24, 25, 26, 27, 28]) {
    if ((lm[i].visibility ?? 1) < 0.4) continue;
    const [x, y] = P(i);
    vctx.beginPath(); vctx.arc(x, y, vctx.lineWidth * 1.6, 0, 7); vctx.fill();
  }
}

let lastProof = null;
// me = the camera challenge (hops mode), or null when turned off with the hold button.
function finishAlarm(me) {
  if (me) { me.active = false; step('stepHop', true); }
  const rangFor = state.ringingSince ? Date.now() - state.ringingSince : 0;
  if (state.fromWake) state.lastDoneAt = Date.now();
  state.ringingSince = null; state.fromWake = false; save();
  speech.stopAll(); audio.stop(); releaseAwake();
  setTimeout(stopCamera, 300);
  delete document.body.dataset.level;
  const n = spokenName();
  speech.say(`Nice. You're up${n ? ', ' + n : ''}. Good morning!`, { rate: 1, pitch: 1.1 });

  const mins = Math.floor(rangFor / 60000), secs = Math.round((rangFor % 60000) / 1000);
  $('doneTitle').textContent = 'You\'re up.';
  $('doneInfo').textContent = `Alarm off at ${fmtTime(Date.now())} after ${mins ? mins + ' min ' : ''}${secs} sec of ringing.`
    + (me && me.mode === 'motion' ? ' (Checked with basic motion mode.)' : '');
  if (me) {
    const stand = me.standPhoto ? me.standPhoto.toDataURL('image/jpeg', 0.72) : '';
    const air = me.airPhoto ? me.airPhoto.toDataURL('image/jpeg', 0.72) : '';
    lastProof = { t: Date.now(), stand, air };
    $('photoStand').src = stand; $('photoAir').src = air;
    saveProof(lastProof);
  }
  $('photos').classList.toggle('hidden', !me);
  $('save').classList.toggle('hidden', !me);
  $('ringAnyway').classList.add('hidden');
  show('done');
}

// Opened from a backup Clock alarm after already passing the check: stay quiet.
function showAlreadyUp() {
  $('doneTitle').textContent = 'You\'re already up.';
  $('doneInfo').textContent = `You turned HopUp off at ${fmtTime(state.lastDoneAt)}, so it stays quiet. `
    + 'Your backup alarms in Clock still ring unless you switch them off there.';
  $('photos').classList.add('hidden');
  $('save').classList.add('hidden');
  $('ringAnyway').classList.remove('hidden');
  show('done');
}

function saveProof(p) {
  const list = safeJSON(localStorage.getItem('hopup.proofs')) || [];
  list.unshift(p);
  while (list.length) {
    try { localStorage.setItem('hopup.proofs', JSON.stringify(list)); break; } catch { list.pop(); }
  }
}
function renderProofs() {
  const list = (safeJSON(localStorage.getItem('hopup.proofs')) || []).slice(0, 7);
  $('proofs').classList.toggle('hidden', !list.length);
  $('proofList').innerHTML = '';
  for (const p of list) {
    const f = document.createElement('figure');
    const img = document.createElement('img');
    img.src = p.stand || p.air; img.alt = 'Proof photo';
    const cap = document.createElement('figcaption');
    cap.textContent = new Date(p.t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    f.append(img, cap);
    $('proofList').append(f);
  }
}

async function savePhotos() {
  if (!lastProof) return;
  const files = [];
  for (const [name, src] of [['hopup-standing.jpg', lastProof.stand], ['hopup-midhop.jpg', lastProof.air]]) {
    if (src) files.push(new File([await (await fetch(src)).blob()], name, { type: 'image/jpeg' }));
  }
  if (files.length && navigator.canShare && navigator.canShare({ files })) {
    navigator.share({ files }).catch(() => {});
  } else if (files.length) {
    const a = document.createElement('a');
    a.href = lastProof.stand || lastProof.air; a.download = files[0].name; a.click();
  }
}

// ---------------------------------------------------------------- wiring
$('arm').addEventListener('click', () => arm(false));
$('test').addEventListener('click', () => arm(true));
$('imup').addEventListener('click', () => { audio.ensure(); startChallenge(); });
$('retry').addEventListener('click', () => { audio.ensure(); startChallenge(); });
$('flip').addEventListener('click', () => {
  state.facing = state.facing === 'user' ? 'environment' : 'user'; save();
  audio.ensure(); startChallenge();
});
$('back').addEventListener('click', () => { speech.stopAll(); renderProofs(); show('setup'); });
$('save').addEventListener('click', savePhotos);
$('ringAnyway').addEventListener('click', () => {
  state.lastDoneAt = null; state.fromWake = true; save();
  audio.unlock(); speech.say(' ', { volume: 0 });
  ring();
});
$('armed').addEventListener('click', (e) => { if (e.target.closest('#disarm')) return; keepAwake().then(updateArmed); audio.ensure(); });
for (const id of ['name', 'time', 'ramp']) {
  $(id).addEventListener('change', () => { readInputs(); updateLink(); });
}
$('name').addEventListener('input', () => { readInputs(); updateLink(); });

// "Turn off with" choice
function showStopWith() {
  for (const b of $('stopWith').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === state.stopWith);
  $('poseStatus').classList.toggle('hidden', state.stopWith === 'hold');
}
$('stopWith').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.stopWith = b.dataset.v; save();
  showStopWith(); updateLink();
});

// The link the Shortcuts automation opens. It carries the settings because a link opens in
// Safari, which doesn't share storage with the home-screen copy of HopUp.
function wakeLink() {
  const p = new URLSearchParams({ wake: '1' });
  if (spokenName()) p.set('n', spokenName());
  p.set('s', state.stopWith === 'hold' ? 'b' : 'h');
  p.set('r', String(state.ramp));
  return `${location.origin}${location.pathname}?${p}`;
}
function speakText() {
  const n = spokenName() || 'Hey';
  return state.stopWith === 'hold' ? `${n}! Wake up! ${n}! Wake up!` : `${n}! Wake up! ${n}! Get up and do three hops!`;
}
function updateLink() { $('wakeLink').value = wakeLink(); $('speakText').value = speakText(); }
function copyButton(btnId, inputId) {
  $(btnId).addEventListener('click', () => {
    const input = $(inputId), btn = $(btnId);
    const ok = () => { btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy'; }, 2000); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(ok, () => { input.select(); });
    else { input.select(); document.execCommand('copy'); ok(); }
  });
}
copyButton('copyLink', 'wakeLink');
copyButton('copySpeak', 'speakText');

function makeHold(el, ms, onDone) {
  let timer = null;
  el.style.setProperty('--hold', `${ms}ms`);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.classList.add('holding');
    timer = setTimeout(() => { el.classList.remove('holding'); onDone(); }, ms);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
    el.addEventListener(ev, () => { el.classList.remove('holding'); clearTimeout(timer); });
  }
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
makeHold($('disarm'), 1500, disarm);
makeHold($('holdStop'), 3000, () => { if (state.ringingSince) finishAlarm(null); });

$('gate').addEventListener('click', () => {
  hideGate();
  audio.unlock();
  speech.say(' ', { volume: 0 });
  keepAwake().then(updateArmed);
  if (state.ringingSince) { audio.level = -1; escalate(); }
  else if (state.alarmAt) { show('armed'); updateArmed(); }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (state.alarmAt || state.ringingSince) keepAwake().then(updateArmed);
  audio.ensure();
  tick();
});

function tick() {
  const now = Date.now();
  $('now').textContent = fmtTime(now);
  if (current === 'ringing') $('ringNow').textContent = fmtTime(now);
  if (state.alarmAt) {
    if (now >= state.alarmAt) ring();
    else if (current === 'armed') updateArmed();
  }
  if (state.ringingSince) { escalate(); audio.ensure(); }
}

function boot() {
  // Settings carried in the wake link (?wake=1&n=Name&s=h|b&r=40)
  const params = new URLSearchParams(location.search);
  const wake = params.has('wake');
  if (params.has('n')) state.name = params.get('n').trim().slice(0, 24);
  if (params.get('s') === 'b') state.stopWith = 'hold';
  if (params.get('s') === 'h') state.stopWith = 'hops';
  if ([20, 40, 90].includes(Number(params.get('r')))) state.ramp = Number(params.get('r'));
  if (location.search) { save(); history.replaceState(null, '', location.pathname); }

  $('name').value = state.name;
  $('time').value = state.time;
  $('ramp').value = String(state.ramp);
  showStopWith();
  updateLink();
  renderProofs();
  poseStatus();

  const now = Date.now();
  if (wake) {
    state.alarmAt = null; state.fromWake = true; save();
    if (state.lastDoneAt && now - state.lastDoneAt < 45 * 60e3) showAlreadyUp();
    else if (state.ringingSince && now - state.ringingSince < RING_MAX_AGE) startRinging();
    else ring(); // sound needs one tap first (iPhone rule); the gate asks for it
  } else if (state.ringingSince && now - state.ringingSince < RING_MAX_AGE) {
    startRinging(); // sound needs a tap after a restart; the gate asks for it
  } else if (state.alarmAt && now >= state.alarmAt && now - state.alarmAt < RING_MAX_AGE) {
    ring();
  } else if (state.alarmAt && now < state.alarmAt) {
    show('armed'); updateArmed();
    showGate('TAP TO KEEP YOUR ALARM ON', 'HopUp restarted. iPhone needs one tap before it can make sound later.');
  } else {
    state.alarmAt = null; state.ringingSince = null; save();
    show('setup');
  }
  setInterval(tick, 1000);
  tick();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
