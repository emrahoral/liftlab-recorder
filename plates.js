// Finds the barbell plates in a camera frame, on the phone: the same plate detector the analysis uses
// (Faster R-CNN, MobileNetV3; trained on Roboflow "barbell tracker for iOS", CC BY 4.0, then our labels),
// exported to ONNX without its post-processing, which is done here. Used during set-up only (the bar is
// still), so a second or so per look is fine.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
let session = null, loading = null, ort = null;

export async function loadPlates() {
  if (session) return session;
  if (!loading) loading = (async () => {
    ort = await import(ORT + 'ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = 1;
    session = await ort.InferenceSession.create('models/plates.onnx', { executionProviders: ['wasm'] });
    return session;
  })();
  return loading;
}

const iou = (a, b) => {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const i = w * h; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
};

// -> [{cx, cy, r, score, box}] in video pixels, best first
export async function detectPlates(video, minScore = 0.5) {
  const s = await loadPlates();
  const vw = video.videoWidth, vh = video.videoHeight, k = 416 / Math.min(vw, vh);
  const W = Math.round(vw * k / 32) * 32, H = Math.round(vh * k / 32) * 32;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(video, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, n = W * H, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { const v = (0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255; x[i] = x[n + i] = x[2 * n + i] = v }  // trained on grey
  const out = await s.run({ image: new ort.Tensor('float32', x, [1, 3, H, W]) });
  const P = out.proposals.data, L = out.logits.data, D = out.deltas.data, m = out.proposals.dims[0], nc = out.logits.dims[1];
  const clip = Math.log(1000 / 16), cand = [];
  for (let i = 0; i < m; i++) {
    let mx = -1e9; for (let j = 0; j < nc; j++) mx = Math.max(mx, L[i * nc + j]);
    let sum = 0; for (let j = 0; j < nc; j++) sum += Math.exp(L[i * nc + j] - mx);
    const score = Math.exp(L[i * nc + 1] - mx) / sum;             // class 1 = plate
    if (score < minScore) continue;
    const x0 = P[4 * i], y0 = P[4 * i + 1], pw = P[4 * i + 2] - x0, ph = P[4 * i + 3] - y0, o = i * 4 * nc + 4;
    const cx = x0 + pw / 2 + D[o] / 10 * pw, cy = y0 + ph / 2 + D[o + 1] / 10 * ph;
    const bw = Math.exp(Math.min(D[o + 2] / 5, clip)) * pw, bh = Math.exp(Math.min(D[o + 3] / 5, clip)) * ph;
    cand.push({ box: [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], score });
  }
  cand.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const c2 of cand) if (keep.every(q => iou(q.box, c2.box) < 0.5)) keep.push(c2);
  return keep.map(q => {
    const b = q.box.map(v => v / k);
    return { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, r: (b[3] - b[1]) / 2, score: q.score, box: b };
  });
}

// The near and far plate of the bar on the floor: the near one is the biggest plate in the lower part of
// the picture; the far one is a smaller plate level with it (it may be hidden behind the near one).
export function pickBar(plates, vh) {
  const low = plates.filter(p => p.cy > 0.35 * vh && p.score > 0.6);
  if (!low.length) return null;
  const near = low.reduce((a, b) => (b.r > a.r ? b : a));
  const far = low.filter(p => p !== near && p.r > 0.4 * near.r && p.r < 0.98 * near.r && Math.abs(p.cy - near.cy) < 1.3 * near.r
    && Math.hypot(p.cx - near.cx, p.cy - near.cy) > 0.6 * near.r).sort((a, b) => b.score - a.score)[0] || null;
  return { near, far };
}
