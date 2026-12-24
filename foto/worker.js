// Liest die Stellung von Fotos echter Schachbretter (Modell: ChessQ V6 Lite, Ausführung: ONNX Runtime Web).
// Eingabe: 644x644 RGBA-Pixel. Ausgabe: je Feld (a8 bis h1) 13 Wahrscheinlichkeiten und die Blickrichtung.
import * as ort from './ort.wasm.min.mjs';

const N = 644, MEAN = [.485, .456, .406], STD = [.229, .224, .225];
ort.env.wasm.wasmPaths = new URL('./', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session = null;
async function load() {
  const r = await fetch(new URL('./chessq-v6-lite.onnx', import.meta.url));
  if (!r.ok) throw new Error('Modell nicht erreichbar');
  const total = +r.headers.get('content-length') || 35905331, parts = [], reader = r.body.getReader();
  let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; postMessage({ progress: Math.min(1, got / total) }); }
  const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
}
onmessage = async ({ data }) => {
  try {
    session ||= load().catch(e => { session = null; throw e; });
    const s = await session;
    if (!data.pixels) return postMessage({ id: data.id, ready: true });
    const x = new Float32Array(3 * N * N), px = data.pixels;
    for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) x[c * N * N + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    const out = await s.run({ image: new ort.Tensor('float32', x, [1, 3, N, N]) });
    const l = out.logits.data, probs = new Float32Array(832);
    for (let q = 0; q < 64; q++) {
      const v = l.subarray(q * 13, q * 13 + 13), m = Math.max(...v); let t = 0;
      for (let k = 0; k < 13; k++) t += probs[q * 13 + k] = Math.exp(v[k] - m);
      for (let k = 0; k < 13; k++) probs[q * 13 + k] /= t;
    }
    postMessage({ id: data.id, probs, direction: [...out.direction.data] });
  } catch (e) { postMessage({ id: data.id, error: String(e?.message || e) }); }
};
