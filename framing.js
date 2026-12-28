// Live framing checks for the guided camera: a light body tracker (MediaPipe Pose Landmarker, runs on the phone)
// checks the lifter is fully in the box, at a good distance, and filmed from the angle chosen in setup.
// Nothing leaves the phone. Plates are not detected live; that happens in the full analysis afterwards.
import { FilesetResolver, PoseLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';

const $ = id => document.getElementById(id);
const BOX = { x0: 0.1, x1: 0.9, y0: 10 / 160, y1: 150 / 160, floor: 136 / 160 };   // matches the SVG overlay
const TARGET = { side: 0, '45': 45, front: 90 };                                    // camera angle from setup, degrees off side-on
const EDGES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];

// One Euro filter: smooths jitter when still, follows quickly when moving
class OneEuro { constructor(minCut = 0.6, beta = 4, dCut = 1) { Object.assign(this, { minCut, beta, dCut, x: null, dx: 0, t: 0 }) }
  a(c, dt) { const r = 2 * Math.PI * c * dt; return r / (r + 1) }
  f(v, t) { if (this.x === null) { this.x = v; this.t = t; return v } const dt = Math.max(1e-3, t - this.t); this.t = t;
    const d = (v - this.x) / dt; this.dx += this.a(this.dCut, dt) * (d - this.dx);
    const c = this.minCut + this.beta * Math.abs(this.dx); this.x += this.a(c, dt) * (v - this.x); return this.x } }
let filt = null, votes = {};
function smooth(L, t) {
  if (!filt) filt = L.map(() => ({ x: new OneEuro(), y: new OneEuro(), z: new OneEuro(), v: null }));
  return L.map((p, i) => { const F = filt[i]; F.v = F.v == null ? p.v : F.v + 0.3 * (p.v - F.v);
    return { x: F.x.f(p.x, t), y: F.y.f(p.y, t), z: F.z.f(p.z, t), v: F.v } });
}
// a check only flips after it has held its new state for most of the last ~0.8 s
function steady(checks) {
  return checks.map(c => { const v = votes[c.key] || (votes[c.key] = { hist: [], ok: c.ok, msg: c.msg });
    v.hist.push(c.ok); if (v.hist.length > 10) v.hist.shift();
    const share = v.hist.filter(Boolean).length / v.hist.length;
    if (v.ok && share < 0.3) v.ok = false; else if (!v.ok && share > 0.7) v.ok = true;
    if (c.ok === v.ok) v.msg = c.msg;
    return { ...c, ok: v.ok, msg: v.msg } });
}
let lost = 0;
let pose = null, loading = null, running = false, last = -1, greenSince = 0, autoFired = false, hist = [];

export async function load() {
  if (pose) return pose;
  if (!loading) loading = (async () => {
    const files = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    const opts = d => ({ baseOptions: { modelAssetPath: 'models/pose_landmarker_full.task', delegate: d }, runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.6 });
    try { pose = await PoseLandmarker.createFromOptions(files, opts('CPU')) } catch (e) { pose = await PoseLandmarker.createFromOptions(files, opts('GPU')) }
    return pose;
  })();
  return loading;
}

// video pixels -> fraction of the on-screen box (the video is shown with object-fit: cover)
function mapper(video) {
  const ew = video.clientWidth, eh = video.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
  const k = Math.max(ew / vw, eh / vh), ox = (vw * k - ew) / 2, oy = (vh * k - eh) / 2;
  return p => ({ x: (p.x * vw * k - ox) / ew, y: (p.y * vh * k - oy) / eh, v: p.visibility ?? 1, z: p.z });
}

// The tracker gets a plain RGB copy of the frame drawn on a canvas (long side 640): some phones' camera
// streams reach the tracker's own frame reader black or garbled, which looks like "no lifter".
const fc = document.createElement('canvas');
export function frameOf(video) {
  const k = 640 / Math.max(video.videoWidth, video.videoHeight), w = Math.round(video.videoWidth * k), h = Math.round(video.videoHeight * k);
  if (fc.width !== w || fc.height !== h) { fc.width = w; fc.height = h }
  fc.getContext('2d').drawImage(video, 0, 0, w, h);
  return fc;
}
export const stats = { n: 0, found: 0, t0: 0, fps: 0, err: '' };
export function detect(video, ts) {
  if (!stats.t0) stats.t0 = performance.now();
  let res;
  try { res = pose.detectForVideo(frameOf(video), ts) } catch (e) { stats.err = String(e).slice(0, 80); return null }
  stats.n++; const L = res.landmarks && res.landmarks[0]; if (L) stats.found++;
  const dt = (performance.now() - stats.t0) / 1000; if (dt > 2) { stats.fps = Math.round(stats.n / dt); stats.n = 0; stats.found = 0; stats.t0 = performance.now() }
  return L || null;
}

const med = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1] };

function assess(L, angleWanted) {
  const vis = i => L[i].v > 0.5;
  const mid = (a, b) => ({ x: (L[a].x + L[b].x) / 2, y: (L[a].y + L[b].y) / 2 });
  const sh = mid(11, 12), hip = mid(23, 24);
  const torso = Math.hypot(sh.x - hip.x, sh.y - hip.y);
  const ankleY = Math.max(L[27].y, L[28].y), headY = Math.min(L[0].y, L[7].y, L[8].y);
  const bodyH = (ankleY - headY) * 1.08;                         // head top is above the eyes/ears
  const pts = [0, 11, 12, 15, 16, 23, 24, 27, 28];
  const out = [];

  // 1. whole body in the box, with room above the head for the bar overhead
  const inBox = pts.every(i => vis(i) && L[i].x > BOX.x0 && L[i].x < BOX.x1 && L[i].y > BOX.y0 && L[i].y < BOX.y1);
  const roomAbove = headY - 0.3 * bodyH > BOX.y0;
  let msg = 'Whole body in the box';
  if (!pts.every(vis)) msg = 'Show the whole body: head, hands and feet';
  else if (!inBox) { const cx = (L[11].x + L[12].x + L[23].x + L[24].x) / 4; msg = cx < 0.5 ? 'Lifter too far left: aim the phone left' : 'Lifter too far right: aim the phone right'; if (ankleY > BOX.y1) msg = 'Feet are cut off: aim the phone lower or step back'; if (headY < BOX.y0) msg = 'Head is cut off: step back'; }
  else if (!roomAbove) msg = 'No room for the bar overhead: step back or aim higher';
  out.push({ key: 'body', ok: inBox && roomAbove, msg });

  // 2. distance: lifter should be about half to three quarters of the box height
  const frac = bodyH / (BOX.y1 - BOX.y0);
  const dOk = frac > 0.42 && frac < 0.72;
  out.push({ key: 'distance', ok: dOk, msg: dOk ? 'Good distance' : frac <= 0.42 ? 'Too far: move the phone closer' : 'Too close: move the phone back', value: +frac.toFixed(2) });

  // 3. feet on the green floor line
  const fOk = Math.abs(ankleY - BOX.floor) < 0.08;
  out.push({ key: 'floor', ok: fOk, msg: fOk ? 'Feet on the floor line' : ankleY < BOX.floor ? 'Feet above the green line: raise the phone a little' : 'Feet below the green line: lower the phone a little' });

  // 4. camera angle. Seen exactly side-on, the two shoulders (and hips) sit on top of each other; the further the
  // camera swings toward the front, the more they spread. Typical shoulder width is ~0.78 of torso length, hips ~0.6.
  const sSpread = Math.abs(L[11].x - L[12].x) / (0.78 * torso), hSpread = Math.abs(L[23].x - L[24].x) / (0.6 * torso);
  const ang = Math.asin(Math.min(1, (sSpread + hSpread) / 2)) * 180 / Math.PI;
  hist.push(ang); if (hist.length > 25) hist.shift();
  const a = med(hist), want = angleWanted, off = a - want, aOk = Math.abs(off) < 12;
  // which way to move: the lifter faces the side the nose is on; the shoulder nearer the camera has the smaller z
  const facing = Math.sign(L[0].x - (L[7].x + L[8].x) / 2) || 1;
  const near = L[11].z < L[12].z ? 11 : 12, far = near === 11 ? 12 : 11;
  const inFront = Math.sign(L[far].x - L[near].x) === facing;   // far shoulder shows ahead => camera is in front of side-on
  let aMsg = `Angle good (${Math.round(a)}°)`;
  if (!aOk) {
    if (want === 0) aMsg = `Camera ${Math.round(a)}° off side-on: move the phone toward the lifter's ${inFront ? 'back' : 'front'}`;
    else if (off < 0) aMsg = `Angle ${Math.round(a)}°, want ${want}°: move the phone toward the lifter's front`;
    else aMsg = `Angle ${Math.round(a)}°, want ${want}°: move the phone toward the lifter's side`;
  }
  out.push({ key: 'angle', ok: aOk, msg: aMsg, value: Math.round(a) });
  return out;
}

function draw(ctx, W, H, L, ok) {
  ctx.clearRect(0, 0, W, H);
  if (!L) return;
  ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.strokeStyle = ok ? 'rgba(63,185,80,.9)' : 'rgba(240,180,41,.9)';
  ctx.beginPath();
  for (const [a, b] of EDGES) if (L[a].v > 0.4 && L[b].v > 0.4) { ctx.moveTo(L[a].x * W, L[a].y * H); ctx.lineTo(L[b].x * W, L[b].y * H) }
  ctx.stroke();
  ctx.fillStyle = '#fff';
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) if (L[i].v > 0.4) { ctx.beginPath(); ctx.arc(L[i].x * W, L[i].y * H, 3.5, 0, 7); ctx.fill() }
}

function render(checks, tiltOk) {
  const rows = checks.map(c => `<div class="${c.ok ? 'ok' : 'no'}">${c.ok ? '✓' : '•'} ${c.msg}</div>`);
  $('tip').innerHTML = rows.join('') + `<div style="opacity:.55;font-size:12px;font-weight:400">body tracker: ${stats.fps}/s${stats.err ? ' · ' + stats.err : ''}</div>`;
}

function loop() {
  if (!running) return;
  const video = $('live'), canvas = $('skel');
  if (video.readyState >= 2 && video.currentTime !== last && pose) {
    last = video.currentTime;
    const W = Math.round(canvas.clientWidth * devicePixelRatio), H = Math.round(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H }
    const ctx = canvas.getContext('2d');
    const raw = detect(video, performance.now());
    if (!raw && ++lost < 8) { /* brief dropout: keep the last state */ }
    else if (!raw) {
      draw(ctx, W, H, null); hist = []; greenSince = 0; filt = null; votes = {};
      $('tip').innerHTML = `<div class="no">• No lifter found yet: stand in the box, side-on to the phone</div><div style="opacity:.55;font-size:12px;font-weight:400">body tracker: ${stats.fps}/s${stats.err ? ' · ' + stats.err : ''}</div>`;
      window.llFraming = { ok: false, checks: [] };
    } else {
      lost = 0;
      const m = mapper(video), R = raw.map(m), L = smooth(R, performance.now() / 1000);
      window.llLast = { raw: R, smooth: L };
      const angleWanted = TARGET[(JSON.parse(localStorage.getItem('ll_setup') || '{}').angle) || 'side'] ?? 0;
      const checks = steady(assess(L, angleWanted));
      const tiltOk = window.llTiltOk !== false;                   // true or unknown counts as fine
      const allOk = checks.every(c => c.ok) && tiltOk;
      draw(ctx, W, H, L, allOk); render(checks, tiltOk);
      window.llFraming = { ok: allOk, camera_angle_deg: checks.find(c => c.key === 'angle').value, body_height_of_box: checks.find(c => c.key === 'distance').value,
        failed: checks.filter(c => !c.ok).map(c => c.key), checked_at: new Date().toISOString() };
      const now = performance.now();
      if (allOk) { greenSince = greenSince || now } else greenSince = 0;
      $('bRec').textContent = allOk ? 'Start recording (3 s countdown)' : 'Start anyway (3 s countdown)';
      if ($('fAuto').checked && allOk && !autoFired && now - greenSince > 1500) { autoFired = true; $('bRec').click() }
    }
  }
  setTimeout(() => requestAnimationFrame(loop), 70);               // ~12 checks a second is plenty and saves battery
}

addEventListener('ll-cam-open', async () => {
  running = true; autoFired = false; greenSince = 0; hist = []; last = -1; filt = null; votes = {}; lost = 0;
  $('tip').innerHTML = '<div class="no">• Loading the body tracker…</div>';
  try { await load() } catch (e) { running = false; $('tip').textContent = 'Live checks unavailable on this phone. Fit the lifter and both plates inside the dashed box. Floor on the green line.'; return }
  if (running) loop();
});
addEventListener('ll-rec-start', () => { running = false; const c = $('skel'); c.getContext('2d').clearRect(0, 0, c.width, c.height); $('tip').textContent = 'Recording. Lift when ready; tap Stop after the bar is dropped.' });
addEventListener('ll-cam-close', () => { running = false; const c = $('skel'); if (c.width) c.getContext('2d').clearRect(0, 0, c.width, c.height) });
