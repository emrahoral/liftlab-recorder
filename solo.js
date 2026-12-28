// Solo mode: the lifter sets the phone up alone, so checks can't rely on seeing the lifter at first, and the
// screen faces away once the lifter is at the bar (back camera). So:
//  1. Setup uses the loaded bar: the lifter taps the near plate. The plate (known diameter) gives the scale,
//     so we can tell whether a lifter of their height will fit with the bar overhead, and its shape gives the
//     camera angle (seen exactly side-on a plate is a circle; the further round to the front, the narrower).
//  2. Start: the phone speaks, watches for the lifter with the body tracker and says what to fix.
//  3. When the lifter is at the bar and fully in frame: beep, recording starts, "Ready. 3, 2, 1, lift."
//  4. It stops by itself once the lifter has left the picture (or after 3 minutes).
import { load, detect, stats } from './framing.js';
import { detectPlates, pickBar, loadPlates } from './plates.js';

const $ = id => document.getElementById(id);
const TARGET = { side: 0, '45': 45, front: 90 };
const MAX_SEC = 180;
const cfg = () => JSON.parse(localStorage.getItem('ll_setup') || '{}');
const prof = () => JSON.parse(localStorage.getItem('ll_profile') || 'null') || {};

let stream = null, rec = null, chunks = [], recStart = 0, timer = null, raf = 0;
let plate = null, far = null, fit = null, state = 'setup', tilt = null, audio = null;
let askFar = false, probKey = '', probSince = 0, seenSince = 0, missingSince = 0, lastSaid = {}, pose = null, lastT = -1, readyAt = 0;

// ---------- sound ----------
function beep(freq = 880, ms = 140, times = 1) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) {
      const o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + i * (ms + 90) / 1000;
      o.frequency.value = freq; g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000); o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + ms / 1000 + 0.02);
    }
  } catch (e) {}
}
function say(text, key, cooldown = 6000) {
  const now = Date.now();
  if (key && lastSaid[key] && now - lastSaid[key] < cooldown) return;
  if (key) lastSaid[key] = now;
  $('sTip').textContent = text;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.speak(u) } catch (e) {}
}

// ---------- geometry: the video is shown with object-fit: contain ----------
function box() {
  const v = $('slive'), ew = v.clientWidth, eh = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
  const k = Math.min(ew / vw, eh / vh), ox = (ew - vw * k) / 2, oy = (eh - vh * k) / 2;
  return { ew, eh, vw, vh, k, ox, oy };
}
const toVideo = (x, y) => { const b = box(); return { x: (x - b.ox) / b.k, y: (y - b.oy) / b.k } };

function drawOverlay() {
  const c = $('sovl'), b = box(), d = devicePixelRatio;
  c.width = b.ew * d; c.height = b.eh * d;
  const g = c.getContext('2d'); g.scale(d, d); g.clearRect(0, 0, b.ew, b.eh);
  if (!plate) return;
  const p = shaped();
  g.lineWidth = 3; g.strokeStyle = fit && fit.ok ? '#3fb950' : '#f2b632';
  g.beginPath(); g.ellipse(b.ox + p.cx * b.k, b.oy + p.cy * b.k, p.rx * b.k, p.ry * b.k, 0, 0, 7); g.stroke();
  if (far) { g.beginPath(); g.ellipse(b.ox + far.cx * b.k, b.oy + far.cy * b.k, far.rx * b.k, far.ry * b.k, 0, 0, 7); g.stroke() }
  if (fit) {  // where the floor is and how high the bar goes overhead for this lifter
    const fy = b.oy + fit.floor * b.k, ty = b.oy + fit.top * b.k;
    g.setLineDash([6, 4]); g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(b.ox, fy); g.lineTo(b.ox + b.vw * b.k, fy); g.moveTo(b.ox, ty); g.lineTo(b.ox + b.vw * b.k, ty); g.stroke();
    g.setLineDash([]); g.fillStyle = 'rgba(255,255,255,.85)'; g.font = '12px system-ui';
    g.fillText('floor', b.ox + 6, fy - 4); g.textAlign = 'right'; g.fillText('bar overhead', b.ox + b.vw * b.k - 6, ty + 14); g.textAlign = 'left';
  }
}
const shaped = () => ({ cx: plate.cx, cy: plate.cy, rx: plate.rx * $('fPW').value / 100, ry: plate.ry * $('fPH').value / 100 });

// ---------- find the plate rim around the tap ----------
function fitPlate(px, py, rHint) {
  const v = $('slive'), W = 480, H = Math.round(W * v.videoHeight / v.videoWidth), s = v.videoWidth / W;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, I = (x, y) => {
    x = Math.max(0, Math.min(W - 1, x | 0)); y = Math.max(0, Math.min(H - 1, y | 0)); const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  const cx = px / s, cy = py / s;
  const rmax = rHint ? 1.25 * rHint / s : 0.3 * Math.min(W, H), rmin = rHint ? 0.75 * rHint / s : 0.025 * Math.min(W, H);
  const rays = [];
  for (let a = 0; a < 360; a += 6) {
    const ca = Math.cos(a * Math.PI / 180), sa = Math.sin(a * Math.PI / 180), prof = [];
    for (let r = 2; r < rmax + 4; r++) prof.push(Math.abs(I(cx + ca * (r + 2), cy + sa * (r + 2)) - I(cx + ca * (r - 2), cy + sa * (r - 2))));
    const mx = Math.max(...prof); if (mx < 10) continue;
    const edges = [];
    for (let i = 1; i < prof.length - 1; i++) if (prof[i] > 0.3 * mx && prof[i] >= prof[i - 1] && prof[i] >= prof[i + 1] && i + 2 >= rmin) edges.push([i + 2, prof[i] / mx]);
    rays.push({ ca, sa, edges });
  }
  // the rim is the ellipse (upright: the bar is level) that the most rays agree on; the hub and lettering
  // inside, and the floor or wall outside, only line up with a few rays each
  let best = null, bestS = 0;
  for (let ry = rmin; ry < rmax; ry *= 1.03) for (let q = 0.3; q <= 1.0001; q += 0.035) {
    const rx = q * ry; let sc = 0;
    for (const { ca, sa, edges } of rays) {
      const pr = 1 / Math.sqrt((ca * ca) / (rx * rx) + (sa * sa) / (ry * ry)), tol = Math.max(1.5, 0.045 * pr);
      let m = 0; for (const [r, w] of edges) if (Math.abs(r - pr) <= tol && w > m) m = w;
      sc += m;
    }
    sc *= 1 + 0.15 * ry / rmax;                         // slight preference for the outer edge
    if (sc > bestS) { bestS = sc; best = { rx, ry } }
  }
  if (!best || bestS < 0.25 * rays.length) { const r0 = rHint || 0.07 * v.videoHeight; return { cx: px, cy: py, rx: r0, ry: r0, guessed: !rHint } }
  return { cx: px, cy: py, rx: best.rx * s, ry: best.ry * s };
}

// ---------- what the plate says about the set-up ----------
function check() {
  if (!plate) return null;
  const p = shaped(), v = $('slive'), H = v.videoHeight, W = v.videoWidth, st = cfg();
  const hcm = +(prof().height_cm) || 175, R = (+(st.plate_cm) || 45) / 2;
  const f = 0.72 * Math.max(W, H);                    // typical phone main camera (~26 mm equivalent)
  const cx0 = W / 2, cy0 = H / 2;                      // phone level: the horizon is the middle of the picture
  const dn = f * R / p.ry;                             // distance to the near plate, cm (height isn't foreshortened)
  let ang, dc;
  if (far) {
    // both plates: rebuild the bar in 3D and measure it against the line of sight to its middle
    const df = f * R / far.ry, P = (q, d) => [(q.cx - cx0) * d / f, (q.cy - cy0) * d / f, d];
    const A = P(p, dn), B = P(far, df), D = A.map((x, i) => B[i] - x), C = A.map((x, i) => (x + B[i]) / 2);
    const dot = Math.abs(D[0] * C[0] + D[1] * C[1] + D[2] * C[2]) / (Math.hypot(...D) * Math.hypot(...C));
    ang = Math.acos(Math.min(1, dot)) * 180 / Math.PI; dc = Math.hypot(...C);
  } else {
    // near plate only. If the far plate is hidden behind it, the camera is looking along the bar (side-on);
    // the plate's own shape only says much once it is clearly oval (an almost-round plate could be 0-25°)
    const q = p.rx / p.ry;
    ang = q > 0.88 ? 0 : Math.acos(q) * 180 / Math.PI;
    dc = dn + 70 * Math.cos(ang * Math.PI / 180);
  }
  const pxcm = f / dc;                                  // scale where the lifter stands
  const floorN = p.cy + p.ry, floor = cy0 + (floorN - cy0) * dn / dc;
  const top = floor - (1.27 * hcm + R) * pxcm;          // bar overhead at lockout
  const frac = (floor - top) / H, want = TARGET[st.angle || 'side'] ?? 0;
  const m = (dc / 100).toFixed(1), msgs = [];
  if (top < 0.02 * H) msgs.push(frac > 0.95 ? `Too close (about ${m} m): move the phone back so the bar overhead fits.` : 'No room for the bar overhead: aim the phone a little higher.');
  else if (frac < 0.45) msgs.push(`Too far (about ${m} m): move the phone closer so you fill more of the picture.`);
  if (floorN > 0.98 * H) msgs.push('The floor is cut off: aim the phone a little lower.');
  if (want !== 90 && Math.abs(ang - want) > 15) msgs.push(want === 0 ? `The camera is about ${Math.round(ang)}° off side-on: move it round so it looks along the bar.` : `The camera is at about ${Math.round(ang)}°; you chose ${want}°.`);
  if (tilt && !tilt.ok) msgs.push('Stand the phone upright and level.');
  return { ok: msgs.length === 0, msgs, floor, top, angle: Math.round(ang), distance_m: +m, body_height_of_frame: +frac.toFixed(2),
    plate: { cx: Math.round(p.cx), cy: Math.round(p.cy), rx: Math.round(p.rx), ry: Math.round(p.ry) }, far_plate: far ? { cx: Math.round(far.cx), cy: Math.round(far.cy), ry: Math.round(far.ry) } : null };
}
function showCheck(speak) {
  fit = check(); drawOverlay();
  if (!fit) return;
  const nxt = far === null && askFar ? ' Now tap the far plate too, or Skip if it is hidden.' : '';
  $('sTip').textContent = (fit.ok ? `✓ Set-up looks good: about ${fit.distance_m} m away, camera ${fit.angle}° off side-on.` : fit.msgs.join(' ')) + nxt;
  $('bSoloGo').disabled = false;
  if (speak && !fit.ok) say(fit.msgs[0]);
}

// ---------- tilt ----------
function onOrient(e) {
  if (e.beta == null) return;
  const portrait = innerHeight >= innerWidth, t = portrait ? Math.abs(90 - Math.abs(e.beta)) : Math.abs(90 - Math.abs(e.gamma));
  const roll = portrait ? Math.abs(e.gamma) : Math.abs(e.beta);
  tilt = { ok: t < 12 && roll < 5, deg: Math.round(Math.max(t, roll)) };
  $('sTilt').textContent = tilt.ok ? '✓ Phone level' : `Tilt the phone level (${tilt.deg}° off)`;
  $('sTilt').style.color = tilt.ok ? 'var(--ok)' : 'var(--warn)';
}

// ---------- the lifter, once they walk in (raw video coordinates, which is what gets recorded) ----------
function lifter(L) {
  const vis = i => L[i].visibility > 0.5, pts = [0, 11, 12, 15, 16, 23, 24, 27, 28];
  if (!pts.filter(vis).length) return null;
  const headY = Math.min(L[0].y, L[7].y, L[8].y), ankY = Math.max(L[27].y, L[28].y), bodyH = (ankY - headY) * 1.08;
  const ax = (L[27].x + L[28].x) / 2;
  const out = [];
  if (!vis(27) || !vis(28) || ankY > 0.97) out.push(['feet', 'Your feet are out of the picture. Lower the phone or move it back.']);
  if (headY < 0.03) out.push(['head', 'Your head is cut off. Move the phone back.']);
  else if (headY - 0.3 * bodyH < 0.01) out.push(['room', 'No room above your head for the bar. Move the phone back.']);
  if (!pts.every(vis)) out.push(['body', 'I can only see part of you. Stand side-on in the middle of the picture.']);
  if (pts.some(i => L[i].x < 0.02 || L[i].x > 0.98)) out.push(['side', 'You are at the edge of the picture. Move the phone so you are in the middle.']);
  const atBar = !plate || Math.abs(ax - plate.cx / $('slive').videoWidth) < 0.25;
  if (!atBar) out.push(['bar', 'Go to the bar.']);
  return { problems: out, bodyFrac: bodyH };
}

function loop() {
  if (state !== 'armed' && state !== 'recording') return;
  const v = $('slive'), now = performance.now();
  if (pose && v.readyState >= 2 && v.currentTime !== lastT) {
    lastT = v.currentTime;
    const L = detect(v, now), seen = L ? lifter(L) : null;
    if (state === 'armed') {
      if (!seen) { seenSince = 0; probKey = '' }
      else {
        seenSince = seenSince || now;
        if (!seen.problems.length && now - seenSince > 800) ready();
        else if (seen.problems.length) {  // speak only once the same problem has lasted 2 s (not while walking in)
          const [k, m] = seen.problems[0];
          if (k !== probKey) { probKey = k; probSince = now } else if (now - probSince > 2000) say(m, k);
        }
        if (state === 'armed' && now - seenSince > 15000) { say('Starting anyway.'); ready(true) }  // never block a lift
      }
    } else if (state === 'recording') {
      const t = (Date.now() - recStart) / 1000;
      if (seen) missingSince = 0; else missingSince = missingSince || now;
      if ((t > 6 && missingSince && now - missingSince > 4000) || t >= MAX_SEC) stop();
    }
  }
  $('sInfo').textContent = `Body tracker: ${stats.fps} checks a second${stats.err ? ' · error: ' + stats.err : ''}`;
  setTimeout(() => { raf = requestAnimationFrame(loop) }, state === 'recording' ? 220 : 120);  // lighter while recording
}

function ready(forced) {
  state = 'recording'; begin(); beep(1047, 160, 2);
  window.llFraming = { mode: 'solo', ok: !forced, ...(fit ? { camera_angle_deg: fit.angle, distance_m: fit.distance_m, body_height_of_frame: fit.body_height_of_frame, plate: fit.plate, far_plate: fit.far_plate, setup_problems: fit.msgs } : {}), checked_at: new Date().toISOString() };
  // countdown in whole seconds: a beep and the number on each second, on screen in big type too
  const show = t => { const el = $('scount'); el.textContent = t; el.style.display = t ? 'grid' : 'none' };
  say('Ready.');
  const t0 = performance.now() + 1000;
  [['3', 880], ['2', 880], ['1', 880], ['LIFT', 1320]].forEach(([n, fq], i) => setTimeout(() => {
    beep(fq, n === 'LIFT' ? 420 : 160); show(n);
    try { const u = new SpeechSynthesisUtterance(n === 'LIFT' ? 'Lift!' : n); u.rate = 1.2; speechSynthesis.speak(u) } catch (e) {}
  }, t0 - performance.now() + i * 1000));
  setTimeout(() => show(''), t0 - performance.now() + 4200);
}

function pickMime() { for (const m of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m; return '' }
function begin() {
  const mime = pickMime(); chunks = [];
  rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 12e6 } : { videoBitsPerSecond: 12e6 });
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec.onstop = () => { clearInterval(timer); $('sRec').style.display = 'none'; const type = rec.mimeType || mime || 'video/mp4'; const b = new Blob(chunks, { type }); close(); window.llFinish(b, type, 'solo camera') };
  rec.start(1000); recStart = Date.now(); $('sRec').style.display = 'block'; $('bSoloNow').textContent = 'Stop'; $('bSoloNow').style.display = 'block';
  timer = setInterval(() => { const s = Math.floor((Date.now() - recStart) / 1000); $('sRec').textContent = `● REC ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }, 250);
}
function stop() { if (rec && rec.state === 'recording') { state = 'done'; beep(523, 300, 1); setTimeout(() => say('Saved. Come back to the phone.'), 350); rec.stop() } }
function close() {
  state = 'setup'; cancelAnimationFrame(raf); removeEventListener('deviceorientation', onOrient);
  if (stream) stream.getTracks().forEach(t => t.stop()); stream = null;
}

// ---------- find the bar by itself while the phone is being set up ----------
let manual = false, looking = false;
async function autoPlates() {
  if (state !== 'setup' || !stream || manual) return;
  const v = $('slive');
  if (v.readyState >= 2 && !looking) {
    looking = true;
    try {
      const bar = pickBar(await detectPlates(v), v.videoHeight);
      if (state === 'setup' && !manual) {
        if (bar) {
          const el = q => ({ cx: q.cx, cy: q.cy, rx: Math.min(q.box[2] - q.box[0], q.box[3] - q.box[1]) / 2, ry: (q.box[3] - q.box[1]) / 2 });
          plate = el(bar.near); far = bar.far ? el(bar.far) : null;   // the box's width/height is the plate's shape
          $('fPW').value = 100; $('fPH').value = 100; showCheck(false); $('bSoloGo').disabled = false;
          $('sTip').textContent += ' (Wrong plate? Tap the plate nearest the phone.)';
        } else if (!plate) $('sTip').textContent = 'Looking for the bar… make sure the plate nearest the phone is in the picture. You can also tap it.';
      }
    } catch (e) { if (!plate) $('sTip').textContent = 'Tap the centre of the plate nearest the phone.' }
    looking = false;
  }
  setTimeout(autoPlates, 1500);
}

// ---------- wiring ----------
$('bSolo').onclick = async () => {
  window.llShow('pSolo'); plate = null; far = null; askFar = false; fit = null; $('bSkipFar').style.display = 'none'; state = 'setup'; $('plateAdj').classList.add('hidden');
  $('bSoloGo').disabled = true; $('bSoloNow').style.display = 'none'; $('bSoloNow').textContent = 'Start recording now';
  $('sTip').textContent = cfg().angle === 'front' ? 'Load the bar and frame it. Filming from the front: tap Start when ready.' : 'Load the bar and point the phone at it. Looking for the plates…';
  if (cfg().angle === 'front') $('bSoloGo').disabled = false;
  try { if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission() } catch (e) {}
  addEventListener('deviceorientation', onOrient);
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } } }) }
  catch (e) { close(); window.llShow('pGuide'); return }
  $('slive').srcObject = stream;
  const s = stream.getVideoTracks()[0].getSettings();
  $('scam').classList.toggle('land', (s.width || 0) > (s.height || 0) && innerWidth > innerHeight);
  load().then(p => { pose = p }).catch(() => {});
  manual = false; loadPlates().then(autoPlates).catch(() => { $('sTip').textContent = 'Tap the centre of the plate nearest the phone.' });
};
$('sovl').addEventListener('click', e => {
  if (state !== 'setup' || !stream) return;
  const r = $('sovl').getBoundingClientRect(), p = toVideo(e.clientX - r.left, e.clientY - r.top), v = $('slive');
  if (p.x < 0 || p.y < 0 || p.x > v.videoWidth || p.y > v.videoHeight) return;
  manual = true;
  if (!plate || !askFar) { plate = fitPlate(p.x, p.y); far = null; askFar = true; $('fPW').value = 100; $('fPH').value = 100; $('bSkipFar').style.display = 'block' }
  else { far = fitPlate(p.x, p.y); askFar = false; $('bSkipFar').style.display = 'none' }
  $('plateAdj').classList.remove('hidden'); showCheck(false);
  if (plate.guessed) $('sTip').textContent = "I couldn't find the plate's edge. Use the two sliders to fit the circle to the plate. " + $('sTip').textContent;
});
for (const id of ['fPW', 'fPH']) $(id).addEventListener('input', () => showCheck(false));
addEventListener('deviceorientation', () => { if (state === 'setup' && plate) showCheck(false) });
$('bSoloGo').onclick = () => {
  beep(660, 80, 1);                                      // also unlocks sound on iPhone (needs a tap)
  fit = check(); state = 'armed'; askFar = false; $('bSkipFar').style.display = 'none'; seenSince = 0; missingSince = 0; lastSaid = {}; $('plateAdj').classList.add('hidden');
  $('bSoloGo').disabled = true; $('bSoloNow').style.display = 'block';
  say(fit && !fit.ok ? fit.msgs[0] + ' Or walk to the bar and I will start anyway.' : 'Walk to the bar. I will beep when I can see you.');
  if (!pose) load().then(p => { pose = p; loop() }).catch(() => { say('The body tracker could not load. Recording now.'); ready(true) });
  else loop();
};
$('bSkipFar').onclick = () => { askFar = false; $('bSkipFar').style.display = 'none'; showCheck(false) };
window.__solo = { check: () => check() };
$('bSoloNow').onclick = () => { if (state === 'recording') stop(); else ready(true) };
$('bSoloBack').onclick = () => { if (rec && rec.state === 'recording') { rec.onstop = null; rec.stop() } try { speechSynthesis.cancel() } catch (e) {} close(); window.llShow('pGuide') };
