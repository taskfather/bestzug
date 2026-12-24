// Brett-Erkennung aus Screenshots. Läuft vollständig im Browser, ohne Server und ohne API-Key.
// 1. detectBoard: sucht das Gitter der 7x7 inneren Feld-Kreuzungen.
// 2. cutCells:    entzerrt das Brett und schneidet 64 Felder zu je 32x32 Pixeln aus.
// 3. Net:         kleines neuronales Netz, das jedes Feld einer von 13 Klassen zuordnet.

export const LABELS = ['', 'P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k'];

/* ---------- lineare Algebra ---------- */
function solve(A, b) {
  const n = b.length;
  A = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-10) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((r, i) => r[n] / r[i]);
}
function leastSquares(rows, rhs) {
  const n = rows[0].length;
  const A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
  rows.forEach((r, k) => {
    for (let i = 0; i < n; i++) {
      b[i] += r[i] * rhs[k];
      for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j];
    }
  });
  return solve(A, b);
}
// Abbildung (u,v) -> (x,y); pairs: [u, v, x, y]
export function homography(pairs) {
  const rows = [], rhs = [];
  for (const [u, v, x, y] of pairs) {
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); rhs.push(x);
    rows.push([0, 0, 0, u, v, 1, -u * y, -v * y]); rhs.push(y);
  }
  return leastSquares(rows, rhs);
}
export function project(h, u, v) {
  const w = h[6] * u + h[7] * v + 1;
  return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w];
}

/* ---------- Brett finden ---------- */
// img: ImageData, längste Seite höchstens ca. 900 px. Ergebnis: vier Ecken (lo, ro, ru, lu) oder null.
export function detectBoard(img) {
  const { width: W, height: H, data } = img;
  const g = new Float32Array(W * H);
  for (let i = 0; i < g.length; i++) g[i] = .3 * data[i * 4] + .59 * data[i * 4 + 1] + .11 * data[i * 4 + 2];

  let best = null;
  for (const d of [3, 2]) {
    const pts = junctions(g, W, H, d);
    const hit = findLattice(pts, W, H);
    if (hit && (!best || hit.score > best.score)) best = hit;
    if (best && best.score >= 40) break;
  }
  return best && best.corners;
}

// Stellen, an denen vier Felder schachbrettartig zusammenstoßen (Vorzeichen = Farbanordnung)
function junctions(g, W, H, d) {
  const r = new Float32Array(W * H);
  for (let y = d; y < H - d; y++) for (let x = d; x < W - d; x++) {
    const a = g[(y - d) * W + x - d], b = g[(y - d) * W + x + d], c = g[(y + d) * W + x - d], e = g[(y + d) * W + x + d];
    const s = a + e > b + c ? 1 : -1;
    const m = Math.min(s * (a - b), s * (a - c), s * (e - b), s * (e - c));
    if (m > 7) r[y * W + x] = s * Math.min(m, 60);
  }
  // glätten, damit das Maximum in der Mitte der Kreuzung liegt
  const box = new Float32Array(W * H), k = d;
  const tmp = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = 0; x < W; x++) { s += r[y * W + x]; if (x > 2 * k) s -= r[y * W + x - 2 * k - 1]; if (x >= k) tmp[y * W + x - k] = s; }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = 0; y < H; y++) { s += tmp[y * W + x]; if (y > 2 * k) s -= tmp[(y - 2 * k - 1) * W + x]; if (y >= k) box[(y - k) * W + x] = s; }
  }
  const pts = [], R = 4;
  for (let y = R; y < H - R; y++) for (let x = R; x < W - R; x++) {
    const v = Math.abs(box[y * W + x]);
    if (v < 40) continue;
    let max = true;
    for (let j = -R; j <= R && max; j++) for (let i = -R; i <= R; i++) {
      const o = Math.abs(box[(y + j) * W + x + i]);
      if (o > v || (o === v && (j < 0 || (j === 0 && i < 0)))) { max = false; break; }
    }
    if (max) pts.push({ x, y, s: Math.sign(box[y * W + x]), v });
  }
  return pts.sort((a, b) => b.v - a.v).slice(0, 2500);
}

function findLattice(pts, W, H) {
  if (pts.length < 20) return null;
  const C = 8, gw = Math.ceil(W / C) + 1, gh = Math.ceil(H / C) + 1, grid = new Map();
  pts.forEach(p => { const k = (p.y / C | 0) * gw + (p.x / C | 0); grid.has(k) ? grid.get(k).push(p) : grid.set(k, [p]); });
  const near = (x, y, tol, s) => {
    let b = null, bd = tol * tol;
    const x0 = (x - tol) / C | 0, x1 = (x + tol) / C | 0, y0 = (y - tol) / C | 0, y1 = (y + tol) / C | 0;
    for (let j = Math.max(0, y0); j <= Math.min(gh, y1); j++) for (let i = Math.max(0, x0); i <= x1; i++) {
      const c = grid.get(j * gw + i);
      if (c) for (const p of c) { const q = (p.x - x) ** 2 + (p.y - y) ** 2; if (p.s === s && q <= bd) { bd = q; b = p; } }
    }
    return b;
  };
  const seeds = [], maxS = Math.min(W, H) / 7.6;
  for (const p of pts.slice(0, 900)) {
    const c = [];
    for (const q of pts) {
      const dx = q.x - p.x, dy = q.y - p.y;
      if (q.s === -p.s && dx >= 11 && dx <= maxS && Math.abs(dy) <= Math.max(1.5, dx * .12)) c.push([dx, dy]);
    }
    c.sort((a, b) => a[0] - b[0]);
    for (const [dx, dy] of c) {
      const tol = Math.max(2, dx * .08);
      const v = near(p.x - dy, p.y + dx, tol, -p.s);
      if (v && near(v.x + dx, v.y + dy, tol, p.s)) seeds.push([p, dx, dy, v.x - p.x, v.y - p.y]);
    }
  }
  let best = null;
  const seen = new Set();
  for (const [p, ux, uy, vx, vy] of seeds) {
    const key = p.x + ',' + p.y + ',' + (ux >> 1);
    if (seen.has(key)) continue;
    let fx = [p.x, ux, vx], fy = [p.y, uy, vy], m = new Map();
    const tol = Math.max(2, ux * .09);
    for (let ring = 1; ring <= 6; ring++) {
      m = new Map();
      for (let j = -ring; j <= ring; j++) for (let i = -ring; i <= ring; i++) {
        const x = fx[0] + i * fx[1] + j * fx[2], y = fy[0] + i * fy[1] + j * fy[2];
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const q = near(x, y, tol, (i + j) & 1 ? -p.s : p.s);
        if (q) m.set(i * 100 + j, [i, j, q]);
      }
      if (m.size < 4 || (ring === 3 && m.size < 10)) break;
      const a = [...m.values()], rows = a.map(([i, j]) => [1, i, j]);
      const nx = leastSquares(rows, a.map(e => e[2].x)), ny = leastSquares(rows, a.map(e => e[2].y));
      if (!nx || !ny) break;
      fx = nx; fy = ny;
    }
    if (m.size < 22) continue;
    for (const [i, j, q] of m.values()) if (i >= 0 && j >= 0) seen.add(q.x + ',' + q.y + ',' + (ux >> 1));
    for (let j0 = -6; j0 <= 0; j0++) for (let i0 = -6; i0 <= 0; i0++) {
      const e = [];
      for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) { const q = m.get((i + i0) * 100 + j + j0); if (q) e.push([i + 1, j + 1, q[2].x, q[2].y]); }
      if (e.length < 22 || (best && e.length <= best.score)) continue;
      const at = (u, v) => [fx[0] + (u - 1 + i0) * fx[1] + (v - 1 + j0) * fx[2], fy[0] + (u - 1 + i0) * fy[1] + (v - 1 + j0) * fy[2]];
      const pad = fx[1] * .2, ok = ([x, y]) => x > -pad && y > -pad && x < W + pad && y < H + pad;
      let c = [at(0, 0), at(8, 0), at(8, 8), at(0, 8)];
      if (!c.every(ok)) continue;
      // Perspektive nur verwenden, wenn das Gitter messbar vom Parallelogramm abweicht (Foto eines Bildschirms)
      const err = e.reduce((s, [u, v, x, y]) => { const a = at(u, v); return s + Math.hypot(a[0] - x, a[1] - y); }, 0) / e.length;
      if (err > .8 && e.length > 30) { const h = homography(e); if (h) c = [project(h, 0, 0), project(h, 8, 0), project(h, 8, 8), project(h, 0, 8)]; }
      best = { score: e.length, corners: c };
    }
    if (best && best.score >= 47) break;
  }
  return best;
}

/* ---------- Felder ausschneiden ---------- */
export function cutCells(img, corners) {
  const { width: W, height: H, data } = img, N = 256;
  const h = homography([[0, 0, ...corners[0]], [N, 0, ...corners[1]], [N, N, ...corners[2]], [0, N, ...corners[3]]]);
  const size = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]) / 8;
  const n = Math.max(1, Math.min(5, Math.ceil(size / 32)));
  const cells = Array.from({ length: 64 }, () => new Float32Array(3 * 32 * 32));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const [px, py] = project(h, x + (i + .5) / n, y + (j + .5) / n);
      const fx = Math.max(0, Math.min(W - 1.001, px - .5)), fy = Math.max(0, Math.min(H - 1.001, py - .5));
      const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy, k = (iy * W + ix) * 4, l = k + W * 4;
      const w0 = (1 - ax) * (1 - ay), w1 = ax * (1 - ay), w2 = (1 - ax) * ay, w3 = ax * ay;
      r += data[k] * w0 + data[k + 4] * w1 + data[l] * w2 + data[l + 4] * w3;
      g += data[k + 1] * w0 + data[k + 5] * w1 + data[l + 1] * w2 + data[l + 5] * w3;
      b += data[k + 2] * w0 + data[k + 6] * w1 + data[l + 2] * w2 + data[l + 6] * w3;
    }
    const c = cells[(y >> 5) * 8 + (x >> 5)], o = (y & 31) * 32 + (x & 31), q = n * n * 255;
    c[o] = r / q; c[o + 1024] = g / q; c[o + 2048] = b / q;
  }
  return cells;
}

/* ---------- Netz ---------- */
export class Net {
  static async load(url) {
    const j = await (await fetch(url)).json();
    const n = new Net();
    n.layers = j.layers.map(l => {
      const raw = Uint8Array.from(atob(l.w), c => c.charCodeAt(0)), q = new Int8Array(raw.buffer);
      const per = q.length / l.out, w = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) w[i] = q[i] * l.scale[i / per | 0];
      return { ...l, w, b: Float32Array.from(l.b) };
    });
    return n;
  }
  // Ergebnis: Wahrscheinlichkeiten p[13] und Merkmalsvektor e[64]
  run(x) {
    let S = 32, e;
    for (const l of this.layers) {
      if (l.type === 'conv') {
        const P = S + 2, pad = new Float32Array(l.in * P * P), y = new Float32Array(l.out * S * S);
        for (let c = 0; c < l.in; c++) for (let r = 0; r < S; r++) pad.set(x.subarray((c * S + r) * S, (c * S + r + 1) * S), (c * P + r + 1) * P + 1);
        for (let o = 0; o < l.out; o++) {
          const base = o * S * S;
          for (let c = 0; c < l.in; c++) {
            const k = (o * l.in + c) * 9, w = l.w, a = w[k], b = w[k + 1], d = w[k + 2], f = w[k + 3], g = w[k + 4], h = w[k + 5], i = w[k + 6], j = w[k + 7], m = w[k + 8];
            for (let r = 0; r < S; r++) {
              let t = (c * P + r) * P, u = base + r * S;
              for (let q = 0; q < S; q++, t++, u++)
                y[u] += a * pad[t] + b * pad[t + 1] + d * pad[t + 2] + f * pad[t + P] + g * pad[t + P + 1] + h * pad[t + P + 2] + i * pad[t + 2 * P] + j * pad[t + 2 * P + 1] + m * pad[t + 2 * P + 2];
            }
          }
          for (let u = base; u < base + S * S; u++) y[u] = Math.max(0, y[u] + l.b[o]);
        }
        x = y;
        if (l.pool) {
          const T = S / 2, z = new Float32Array(l.out * T * T);
          for (let c = 0; c < l.out; c++) for (let r = 0; r < T; r++) for (let q = 0; q < T; q++) {
            const t = (c * S + 2 * r) * S + 2 * q;
            z[(c * T + r) * T + q] = Math.max(y[t], y[t + 1], y[t + S], y[t + S + 1]);
          }
          x = z; S = T;
        }
      } else {
        const y = new Float32Array(l.out);
        for (let o = 0; o < l.out; o++) { let s = l.b[o]; for (let i = 0; i < l.in; i++) s += l.w[o * l.in + i] * x[i]; y[o] = l.last ? s : Math.max(0, s); }
        if (!l.last) e = y;
        x = y;
      }
    }
    const m = Math.max(...x), p = Array.from(x, v => Math.exp(v - m)), t = p.reduce((a, b) => a + b);
    return { p: p.map(v => v / t), e };
  }
}

/* ---------- Stellung ableiten ---------- */
export function cosine(a, b) {
  let s = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return s / Math.sqrt(x * y || 1);
}
// Wahrscheinlichkeiten -> Figuren, mit genau einem König je Farbe
export function settle(P, limit = .75) {
  const top = p => p.indexOf(Math.max(...p));
  for (const K of [6, 12]) { // genau ein König je Farbe
    const cand = P.map((p, i) => i).filter(i => top(P[i]) === K).sort((a, b) => P[b][K] - P[a][K]);
    cand.slice(1).forEach(i => { P[i][K] = 0; });
    if (!cand.length) {
      const i = P.reduce((b, p, i) => p[K] > P[b][K] ? i : b, 0);
      if (P[i][K] > .02) { const v = P[i][K]; P[i].fill(0); P[i][K] = Math.min(v, .5); }
    }
  }
  const labels = P.map(p => LABELS[top(p)]);
  const sure = P.map(p => Math.max(...p) / (p.reduce((a, b) => a + b) || 1));
  const unsure = P.map((p, i) => i).filter(i => sure[i] < limit || Math.max(...P[i]) < .55);
  return { labels, unsure };
}
// learned: [{ e: number[64], l: Label }] aus früheren Korrekturen
export function readBoard(net, cells, learned = []) {
  const out = cells.map(c => net.run(c));
  const P = out.map((o, i) => {
    const p = [...o.p];
    if (i < 8 || i > 55) p[1] = p[7] = 0; // keine Bauern auf der ersten und letzten Reihe
    let hit = null, sim = .95;
    for (const t of learned) { const c = cosine(o.e, t.e); if (c > sim) { sim = c; hit = t; } }
    if (hit) { p.fill(0); p[LABELS.indexOf(hit.l)] = 1; }
    return p;
  });
  const { labels, unsure } = settle(P);

  // Blickrichtung: Bauern und Könige beider Farben vergleichen
  const mean = s => { let a = 0, n = 0; labels.forEach((l, i) => { if (s.includes(l) && l) { a += i >> 3; n++; } }); return n ? a / n : 3.5; };
  const whiteBottom = 2 * (mean(['P']) - mean(['p'])) + (mean(['K', 'R', 'Q']) - mean(['k', 'r', 'q'])) >= 0;

  return { labels, unsure, whiteBottom, mover: lastMover(cells, labels), features: out.map(o => Array.from(o.e, v => Math.round(v * 100) / 100)) };
}
// Markierter letzter Zug: zwei andersfarbige Felder, genau eines davon besetzt -> diese Farbe hat gezogen
function lastMover(cells, labels) {
  const col = cells.map(c => {
    const s = [];
    for (const [x, y] of [[3, 3], [28, 3], [3, 28], [28, 28], [3, 16], [28, 16], [16, 2]]) s.push([c[y * 32 + x], c[1024 + y * 32 + x], c[2048 + y * 32 + x]]);
    return [0, 1, 2].map(k => s.map(v => v[k]).sort((a, b) => a - b)[3]);
  });
  const med = par => [0, 1, 2].map(k => col.filter((_, i) => ((i >> 3) + i) % 2 === par).map(c => c[k]).sort((a, b) => a - b)[16]);
  const m = [med(0), med(1)];
  const dist = col.map((c, i) => Math.hypot(...c.map((v, k) => v - m[((i >> 3) + i) % 2][k])));
  const o = dist.map((d, i) => [d, i]).sort((a, b) => b[0] - a[0]);
  if (o[1][0] < .1 || o[2][0] > o[1][0] * .6) return null;
  const f = [o[0][1], o[1][1]].filter(i => labels[i]);
  return f.length === 1 ? (labels[f[0]] === labels[f[0]].toUpperCase() ? 'w' : 'b') : null;
}

/* ---------- Fotos echter Bretter ---------- */
let worker = null, nextId = 0;
const waiting = new Map();
function photoWorker(onProgress) {
  if (!worker) {
    worker = new Worker(new URL('./foto/worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.progress != null) return worker.onProgress?.(data.progress);
      const w = waiting.get(data.id); waiting.delete(data.id);
      if (data.error) w?.reject(new Error(data.error)); else w?.resolve(data);
    };
    worker.onerror = e => { e.preventDefault?.(); for (const w of waiting.values()) w.reject(new Error(e.message || 'Worker')); waiting.clear(); worker.terminate(); worker = null; };
  }
  worker.onProgress = onProgress;
  return worker;
}
// canvas: Bild (oder Ausschnitt) mit dem ganzen Brett. Felder im Ergebnis stehen bereits in der Reihenfolge a8 bis h1.
export async function readPhoto(canvas, box, onProgress) {
  const N = 644, c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d', { willReadFrequently: true }), [l, t, r, b] = box || [0, 0, canvas.width, canvas.height], sx = N / (r - l), sy = N / (b - t);
  x.imageSmoothingQuality = 'high'; x.drawImage(canvas, -l * sx, -t * sy, canvas.width * sx, canvas.height * sy);
  const pixels = x.getImageData(0, 0, N, N).data, id = ++nextId;
  const out = await new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); photoWorker(onProgress).postMessage({ id, pixels }, [pixels.buffer]); });
  const P = Array.from({ length: 64 }, (_, i) => { const p = [...out.probs.subarray(i * 13, i * 13 + 13)]; if (i < 8 || i > 55) p[1] = p[7] = 0; return p; });
  return { ...settle(P, .98), whiteBottom: true, blackView: out.direction[0] < Math.cos(100 * Math.PI / 180), mover: null, photo: true, features: null };
}
