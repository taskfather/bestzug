import { Chess } from './lib/chess.js';
import { Engine } from './engine.js';
import { Net, detectBoard, cutCells, readBoard, readPhoto } from './vision.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const de = san => san.replace(/[QRBN]/g, m => ({ Q: 'D', R: 'T', B: 'L', N: 'S' })[m]);
const NAME = { w: 'Weiß', b: 'Schwarz' };
const PIECE = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
const other = c => c === 'w' ? 'b' : 'w';
const sqName = i => 'abcdefgh'[i & 7] + (8 - (i >> 3));
const sqIdx = s => (8 - s[1]) * 8 + 'abcdefgh'.indexOf(s[0]);
const imgOf = l => `pieces/${l === l.toUpperCase() ? 'w' : 'b'}${l.toUpperCase()}.svg`;
const turnOf = fen => fen.split(' ')[1];

/* ---------- Speicher ---------- */
const load = (k, d) => { try { return JSON.parse(localStorage.getItem('bestzug.' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('bestzug.' + k, JSON.stringify(v)); } catch { /* Speicher nicht verfügbar */ } };

const LEVELS = [
  { n: 'Anfänger', skill: 0, go: 'depth 1' },
  { n: 'Gelegenheitsspieler', skill: 3, go: 'depth 4' },
  { n: 'Elo 1400', elo: 1400, go: 'movetime 400' },
  { n: 'Elo 1700', elo: 1700, go: 'movetime 500' },
  { n: 'Elo 2000', elo: 2000, go: 'movetime 600' },
  { n: 'Elo 2300', elo: 2300, go: 'movetime 800' },
  { n: 'Elo 2700', elo: 2700, go: 'movetime 1000' },
  { n: 'Volle Stärke', go: 'movetime 2000' },
];
const DEPTHS = { 'depth 16': 'Schnell (Tiefe 16)', 'depth 22': 'Gründlich (Tiefe 22)', 'depth 30': 'Sehr tief (Tiefe 30)', infinite: 'Unbegrenzt' };

const set = Object.assign({ multi: 3, go: 'depth 22', threat: false, level: 2, color: 'w' }, load('set', {}));
let game = { start: START, moves: [], ply: 0 };   // moves: [{ uci, san }]
let fens = [START];
let mode = 'analyse', flipped = false;
let preview = null;      // { fens, ucis, i }
let info = null;         // { fen, lines, depth, done }
let threat = null;       // { fen, uci, san }
let playing = null;      // { color, hint, over }
let ed = null;           // Editor
let ex = null;           // Trainingsaufgabe
let shot = null;         // letzter Screenshot
let review = null;       // { side: { w, b } } oder { run: Anteil }
let sel = null, unsure = [];
let mistakes = load('mistakes', []), learned = load('learned', []);
const evals = new Map(); // fen -> { cp, mate (Sicht Weiß), best, depth }
let engineState = 'lädt';

/* ---------- Partie ---------- */
function chess(fen) { return new Chess(fen); }
function rebuild() {
  const c = chess(game.start); fens = [c.fen()];
  for (const m of game.moves) { c.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] }); fens.push(c.fen()); }
}
const gameFen = () => fens[game.ply];
const boardFen = () => ed ? null : ex ? ex.fen : preview ? preview.fens[preview.i] : gameFen();
function setGame(start, moves = [], ply = moves.length) {
  game = { start, moves, ply }; preview = null; review = null; threat = null; ex = null; ed = null; info = null; sel = null;
  rebuild(); persist();
}
function persist() { save('game', { ...game, flipped }); }
function problem(fen) {
  const b = fen.split(' ')[0], cnt = l => b.split(l).length - 1;
  for (const [k, n] of [['K', 'weißer'], ['k', 'schwarzer']]) if (cnt(k) !== 1) return cnt(k) ? `Es steht mehr als ein ${n} König auf dem Brett.` : `Es fehlt ein ${n} König.`;
  if (/[pP]/.test(b.split('/')[0] + b.split('/')[7])) return 'Bauern können nicht auf der ersten oder achten Reihe stehen.';
  if (cnt('P') > 8 || cnt('p') > 8) return 'Eine Seite hat mehr als acht Bauern.';
  if ((b.match(/[A-Z]/g) || []).length > 16 || (b.match(/[a-z]/g) || []).length > 16) return 'Eine Seite hat mehr als 16 Figuren.';
  for (const [n, l] of [['Weiß', 'PQRBN'], ['Schwarz', 'pqrbn']]) { // jede zusätzliche Figur braucht einen umgewandelten Bauern
    const [p, q, ...x] = [...l].map(cnt);
    if (p + Math.max(0, q - 1) + x.reduce((s, k) => s + Math.max(0, k - 2), 0) > 8) return `${n} hat mehr Figuren, als in einer Partie möglich sind.`;
  }
  let c; try { c = chess(fen); } catch { return 'Diese Stellung ist nicht gültig.'; }
  const t = c.turn(), k = c.board().flat().find(p => p && p.type === 'k' && p.color !== t);
  if (c.isAttacked(k.square, t)) return `${NAME[other(t)]} steht im Schach, also muss ${NAME[other(t)]} am Zug sein.`;
  return null;
}
function tryMove(fen, from, to, promotion) { const c = chess(fen); try { const m = c.move({ from, to, promotion }); return { uci: m.from + m.to + (m.promotion || ''), san: m.san, fen: c.fen(), chess: c }; } catch { return null; } }
const step = (fen, uci) => tryMove(fen, uci.slice(0, 2), uci.slice(2, 4), uci[4]);
function sanLine(fen, ucis) { const out = []; for (const u of ucis) { const m = step(fen, u); if (!m) break; out.push(m); fen = m.fen; } return out; }
function pushMove(m) {
  if (preview) { for (let i = 0; i < preview.i; i++) { const s = step(gameFen(), preview.ucis[i]); game.moves = [...game.moves.slice(0, game.ply), { uci: s.uci, san: s.san }]; game.ply++; rebuild(); } preview = null; }
  const nx = game.moves[game.ply];
  if (!nx || nx.uci !== m.uci) { game.moves = [...game.moves.slice(0, game.ply), { uci: m.uci, san: m.san }]; review = null; }
  game.ply++; rebuild(); persist(); unsure = [];
}
function outcome(fen) {
  const c = chess(fen);
  if (c.isCheckmate()) return `Schachmatt. ${NAME[other(c.turn())]} gewinnt.`;
  if (c.isStalemate()) return 'Patt. Die Partie endet remis.';
  if (c.isInsufficientMaterial()) return 'Remis, weil niemand mehr mattsetzen kann.';
  if (c.isDrawByFiftyMoves()) return 'Remis nach der 50-Züge-Regel.';
  const key = f => f.split(' ').slice(0, 4).join(' ');
  if (fen === gameFen() && fens.slice(0, game.ply + 1).filter(f => key(f) === key(fen)).length >= 3) return 'Remis durch dreimalige Stellungswiederholung.';
  return null;
}

/* ---------- Bewertung ---------- */
const white = (l, fen) => { const s = turnOf(fen) === 'w' ? 1 : -1; return { cp: l.cp == null ? null : l.cp * s, mate: l.mate == null ? null : l.mate * s }; };
const evText = e => e.mate != null ? (e.mate < 0 ? '−#' : '#') + Math.abs(e.mate) : (e.cp < 0 ? '−' : '+') + (Math.abs(e.cp) / 100).toFixed(Math.abs(e.cp) >= 1000 ? 0 : 1).replace('.', ',');
const isNeg = e => e.mate != null ? e.mate < 0 : e.cp < 0;
const winPct = e => e.mate != null ? (e.mate > 0 ? 100 : 0) : 50 + 50 * (2 / (1 + Math.exp(-.00368208 * e.cp)) - 1);
function endEval(fen) { const c = chess(fen); return c.isCheckmate() ? { cp: null, mate: turnOf(fen) === 'w' ? -0.5 : .5, depth: 99 } : c.isGameOver() ? { cp: 0, mate: null, depth: 99 } : null; }
const evalOf = fen => evals.get(fen) || endEval(fen);
function remember(fen, l) {
  const o = evals.get(fen);
  if (!o || l.depth >= o.depth) { if (evals.size > 3000) evals.clear(); evals.set(fen, { ...white(l, fen), best: l.pv[0], depth: l.depth, pv: l.pv }); }
}
function judge(i) { // Zug i der Partie: Verlust an Gewinnchance aus Sicht des Ziehenden
  const a = evalOf(fens[i]), b = evalOf(fens[i + 1]);
  if (!a || !b || (a.depth < 10 || b.depth < 10)) return null;
  const s = turnOf(fens[i]) === 'w' ? 1 : -1, loss = Math.max(0, s * (winPct(a) - winPct(b)));
  const best = a.best === game.moves[i].uci;
  return { loss: best ? 0 : loss, best, k: best ? 'g' : loss >= 15 ? 'b' : loss >= 10 ? 'm' : loss >= 5 ? 'i' : '' };
}
const MARK = { b: ['??', 'Grober Fehler'], m: ['?', 'Fehler'], i: ['?!', 'Ungenau'], g: ['', 'Bester Zug'], '': ['', ''] };

/* ---------- Engine ---------- */
const engine = new Engine(s => { engineState = s; if (s === 'langsam') toast('Dein Browser unterstützt WebAssembly hier nicht. Stockfish läuft in einer langsameren Version.'); drawVerdict(); });
const swapTurn = fen => { const f = fen.split(' '); f[1] = other(f[1]); f[3] = '-'; return f.join(' '); };
let paintTimer = 0;
const paintSoon = () => { if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = 0; drawEngine(); }, 140); };

async function think() {
  if (ed || review?.run != null || ex) return;
  if (mode === 'spielen') return playTurn();
  if (mode !== 'analyse') return engine.stop();
  const fen = gameFen();
  if (info && info.fen === fen && info.done && info.key === set.multi + set.go) return drawEngine();
  info = { fen, lines: [], depth: 0 }; threat = threat?.fen === fen ? threat : null; drawEngine();
  if (outcome(fen) && chess(fen).isGameOver()) return engine.stop();
  if (set.threat && !threat && !chess(fen).inCheck()) {
    const sw = swapTurn(fen);
    if (!problem(sw)) {
      const r = await engine.search({ fen: sw, go: 'movetime 500' });
      if (!r) return;
      if (r.best) { const m = step(sw, r.best); threat = { fen, uci: m.uci, san: m.san }; }
    }
  }
  const mine = info; mine.key = set.multi + set.go;
  const take = (lines, depth) => { mine.lines = lines.filter(Boolean); mine.depth = depth; if (lines[0]) remember(fen, lines[0]); };
  const r = await engine.search({ fen: game.start, moves: game.moves.slice(0, game.ply).map(m => m.uci), go: set.go, multi: set.multi, onInfo: (l, d) => { take(l, d); paintSoon(); } });
  if (r?.crash && info === mine) { mine.done = mine.failed = true; return drawEngine(); }
  if (r && info === mine) { take(r.lines, r.depth); mine.done = true; drawEngine(); }
}

/* ---------- Spielen ---------- */
async function playTurn() {
  if (!playing) return engine.stop();
  const fen = gameFen();
  playing.hint = null;
  if (outcome(fen)) { playing.over = outcome(fen); engine.stop(); return draw(); }
  if (turnOf(fen) === playing.color || game.ply < game.moves.length) { engine.stop(); return draw(); }
  const L = LEVELS[set.level], t = Date.now(); draw();
  const r = await engine.search({ fen: game.start, moves: game.moves.slice(0, game.ply).map(m => m.uci), go: L.go, elo: L.elo, skill: L.skill });
  if (!r || !r.best) return;
  await new Promise(s => setTimeout(s, Math.max(0, 450 - (Date.now() - t))));
  if (gameFen() !== fen || mode !== 'spielen' || !playing || ed) return;
  pushMove(step(fen, r.best)); draw(); playTurn();
}
async function hint() {
  const fen = gameFen(), r = await engine.search({ fen, go: 'movetime 900' });
  if (r && r.best && playing && gameFen() === fen) { playing.hint = { uci: r.best, san: step(fen, r.best).san }; drawEngine(); }
}
function startPlay(fresh) {
  if (fresh) setGame(START); else { game.moves = game.moves.slice(0, game.ply); preview = null; review = null; }
  let c = set.color; if (c === 'z') c = Math.random() < .5 ? 'w' : 'b';
  playing = { color: c }; flipped = c === 'b'; persist(); draw(); playTurn();
}

/* ---------- Partie auswerten und Fehlertraining ---------- */
async function runReview() {
  preview = null; review = { run: 0 }; draw();
  const mine = review;
  for (let i = 0; i < fens.length; i++) {
    if (review !== mine) return;
    mine.run = i / fens.length; drawBody();
    if (endEval(fens[i]) || evals.get(fens[i])?.depth >= 14) continue;
    const r = await engine.search({ fen: game.start, moves: game.moves.slice(0, i).map(m => m.uci), go: 'depth 14' });
    if (!r) { if (review === mine) { review = null; draw(); } return; }
    if (r.lines[0]) remember(fens[i], r.lines[0]);
  }
  if (review !== mine) return;
  const side = {};
  for (const c of 'wb') {
    const j = game.moves.map((_, i) => i).filter(i => turnOf(fens[i]) === c).map(judge).filter(Boolean);
    const acc = j.length ? j.reduce((s, x) => s + Math.max(0, Math.min(100, 103.1668 * Math.exp(-.04354 * x.loss) - 3.1669)), 0) / j.length : null;
    side[c] = { acc, b: j.filter(x => x.k === 'b').length, m: j.filter(x => x.k === 'm').length, i: j.filter(x => x.k === 'i').length };
  }
  review = { side }; info = null; draw(); think();
}
function collect(c) {
  let n = 0;
  game.moves.forEach((m, i) => {
    const j = judge(i);
    if (turnOf(fens[i]) !== c || !j || !'bm'.includes(j.k) || !j.k) return;
    if (!mistakes.some(x => x.fen === fens[i])) { mistakes.push({ fen: fens[i], played: m.san, best: evals.get(fens[i]).best, ok: 0, due: 0 }); n++; }
  });
  mistakes = mistakes.slice(-200); save('mistakes', mistakes);
  setMode('training');
  toast(n === 1 ? '1 Stellung ins Training übernommen.' : `${n} Stellungen ins Training übernommen.`);
}
function nextExercise() {
  const due = mistakes.filter(m => m.due <= Date.now()).sort((a, b) => a.due - b.due);
  const pick = due.find(m => m !== ex?.item) || due[0];
  ex = pick ? { item: pick, fen: pick.fen, state: 'frage' } : null;
  if (ex) flipped = turnOf(ex.fen) === 'b';
  engine.stop(); draw();
}
async function answer(m) {
  const it = ex.item, me = ex, s = turnOf(it.fen) === 'w' ? 1 : -1;
  ex.fen = m.fen; ex.state = 'prüfen'; ex.san = m.san; draw();
  let good = m.uci === it.best || m.chess.isCheckmate();
  if (!good) {
    const a = await engine.search({ fen: it.fen, go: 'depth 14' }); if (!a || ex !== me) return;
    const fin = endEval(m.fen); let b = fin;
    if (!fin) { const r = await engine.search({ fen: m.fen, go: 'depth 14' }); if (!r || ex !== me) return; b = white(r.lines[0], m.fen); }
    good = s * (winPct(white(a.lines[0], it.fen)) - winPct(b)) < 4;
  }
  // Wiederholung mit wachsendem Abstand; nach vier Erfolgen gilt die Stellung als gelernt
  if (!ex.failed) { it.ok = good ? it.ok + 1 : 0; it.due = good ? Date.now() + [0, 1, 3, 7][Math.min(3, it.ok)] * 864e5 : 0; }
  if (it.ok >= 4) mistakes = mistakes.filter(x => x !== it);
  save('mistakes', mistakes);
  ex.state = good ? 'richtig' : 'falsch'; ex.failed = ex.failed || !good; draw();
}

/* ---------- Screenshot ---------- */
let netP = null;
const net = () => netP ||= Net.load('data/figuren-netz.json').catch(e => { netP = null; throw e; });
function canvasOf(src, max) {
  const w = src.width, h = src.height, k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
const pixels = c => c.getContext('2d').getImageData(0, 0, c.width, c.height);
async function readImage(file) {
  if (!file || !file.type.startsWith('image/')) return toast('Bitte eine Bilddatei wählen, zum Beispiel PNG oder JPG.');
  toast('Suche das Brett im Bild …', 0);
  await new Promise(r => setTimeout(r, 30));
  let img;
  try {
    const url = URL.createObjectURL(file); img = new Image(); img.src = url; await img.decode();
    const full = canvasOf(toCanvas(img), 2400); URL.revokeObjectURL(url);
    shot = { full };
  } catch { return toast('Dieses Bild lässt sich nicht öffnen. Versuche es als PNG oder JPG.'); }
  const small = canvasOf(shot.full, 900), k = shot.full.width / small.width;
  const c = detectBoard(pixels(small));
  if (c) { // gleichmäßiges Gitter gefunden: vermutlich ein digitales Brett
    shot.corners = c.map(([x, y]) => [x * k, y * k]);
    const d = await recognise(true);
    if (d) return;
  }
  await photo();
}
// Echtes Brett auf einem Foto lesen. box: Ausschnitt [links, oben, rechts, unten] oder leer für das ganze Bild
async function photo(box) {
  const mine = shot; let r;
  toast('Lese das echte Brett …', 0);
  try { r = await readPhoto(shot.full, box, p => toast(`Lade die Foto-Erkennung, nur beim ersten Mal … ${Math.round(p * 100)} %`, 0)); }
  catch { if (shot === mine) { hideToast(); cropDialog(true); toast('Die Foto-Erkennung lässt sich hier nicht starten. Du kannst ein digitales Brett von Hand markieren.', 7000); } return; }
  if (shot !== mine) return;
  hideToast();
  if (r.unsure.length > 12 || r.labels.filter(Boolean).length < 2) return cropDialog(true);
  adopt(r);
}
function toCanvas(img) { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); return c; }
async function recognise(auto) {
  let n; try { n = await net(); } catch { return toast('Die Figurenerkennung konnte nicht geladen werden. Prüfe deine Verbindung und versuche es erneut.'); }
  const r = readBoard(n, cutCells(pixels(shot.full), shot.corners), learned);
  const poor = r.labels.filter(Boolean).length < 2 || r.unsure.length > (auto ? AUTO_LIMIT : 16);
  if (poor && auto) return false;
  hideToast();
  if (poor) return cropDialog(true);
  adopt(r); return true;
}
const AUTO_LIMIT = 4; // mehr unsichere Felder deuten auf ein echtes Brett hin
function adopt(r) {
  Object.assign(shot, { photo: false, blackView: false }, r);
  shot.turn = r.mover ? other(r.mover) : r.whiteBottom && !r.blackView ? 'w' : 'b'; shot.turnSure = !!r.mover;
  const t = document.createElement('canvas'); t.height = 168; t.width = Math.min(300, 168 * shot.full.width / shot.full.height);
  t.getContext('2d').drawImage(shot.full, 0, 0, t.width, t.height); shot.thumb = t.toDataURL('image/jpeg', .8);
  playing = null; if (mode !== 'analyse') { mode = 'analyse'; }
  placeShot();
}
const shotBoard = () => shot.whiteBottom ? shot.labels : [...shot.labels].reverse();
function castling(b) {
  const at = s => b[sqIdx(s)]; let c = '';
  if (at('e1') === 'K') c += (at('h1') === 'R' ? 'K' : '') + (at('a1') === 'R' ? 'Q' : '');
  if (at('e8') === 'k') c += (at('h8') === 'r' ? 'k' : '') + (at('a8') === 'r' ? 'q' : '');
  return c || '-';
}
function fenOf(b, turn, cast) {
  let s = '';
  for (let r = 0; r < 8; r++) { let e = 0; if (r) s += '/'; for (let f = 0; f < 8; f++) { const p = b[r * 8 + f]; if (p) { s += (e || '') + p; e = 0; } else e++; } s += e || ''; }
  return `${s} ${turn} ${cast} - 0 1`;
}
function placeShot() {
  const b = shotBoard(); flipped = !shot.whiteBottom !== !!shot.blackView;
  let fen = fenOf(b, shot.turn, castling(b));
  if (problem(fen)) { const f2 = fenOf(b, other(shot.turn), castling(b)); if (!problem(f2)) { fen = f2; shot.turn = other(shot.turn); shot.turnSure = true; } }
  unsure = shot.unsure.map(i => shot.whiteBottom ? i : 63 - i);
  const keep = unsure, p = problem(fen);
  if (p) { openEditor(b, shot.turn, castling(b)); unsure = keep; draw(); return toast(p + ' Bitte auf dem Brett ergänzen.'); }
  setGame(fen); unsure = keep; draw(); think();
}
function cropDialog(missed) {
  const c = shot.full, W = c.width, H = c.height, s = Math.min(W, H) * .9;
  let q = shot.corners ? shot.corners.map(p => [...p]) : [[(W - s) / 2, (H - s) / 2], [(W + s) / 2, (H - s) / 2], [(W + s) / 2, (H + s) / 2], [(W - s) / 2, (H + s) / 2]];
  dialog(`<h2>${missed ? 'Brett von Hand markieren' : 'Ausschnitt anpassen'}</h2>
    <p>${missed ? 'Im Bild wurde kein Brett gefunden. ' : ''}Ziehe die vier Punkte genau auf die Ecken des Bretts, ohne den Rand.</p>
    <div id="crop"><img alt="Dein Screenshot" src="${c.toDataURL('image/jpeg', .85)}"><svg viewBox="0 0 ${W} ${H}"></svg></div>
    <div class="row"><button class="main" data-x="ok">Digitales Brett erkennen</button><button class="main" data-x="alt">Echtes Brett erkennen</button><button data-x="close">Abbrechen</button></div>`, async x => {
    shot.corners = q; closeDialog();
    if (x === 'alt') { const X = q.map(p => p[0]), Y = q.map(p => p[1]), l = Math.min(...X), t = Math.min(...Y), w = Math.max(...X) - l, h = Math.max(...Y) - t; return photo([l - w * .08, t - h * .2, l + w * 1.08, t + h * 1.08]); }
    toast('Erkenne die Figuren …', 0); await new Promise(r => setTimeout(r, 30)); recognise();
  });
  const svg = $('#crop svg'), R = Math.max(W, H) / 45;
  const paint = () => {
    const at = (u, v) => [0, 1].map(k => (1 - v) * ((1 - u) * q[0][k] + u * q[1][k]) + v * ((1 - u) * q[3][k] + u * q[2][k]));
    let l = ''; for (let i = 0; i <= 8; i++) for (const [a, b] of [[at(i / 8, 0), at(i / 8, 1)], [at(0, i / 8), at(1, i / 8)]]) l += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#7fe3c2" stroke-width="${R / 7}"/>`;
    svg.innerHTML = l + q.map((p, i) => `<circle data-i="${i}" cx="${p[0]}" cy="${p[1]}" r="${R}" fill="#ffc04d" fill-opacity=".75" stroke="#2e0918" stroke-width="${R / 6}"/>`).join('');
  };
  let drag = -1; paint();
  const pos = e => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H]; };
  svg.onpointerdown = e => { const p = pos(e); const d = q.map(a => Math.hypot(a[0] - p[0], a[1] - p[1])); drag = d.indexOf(Math.min(...d)); svg.setPointerCapture(e.pointerId); };
  svg.onpointermove = e => { if (drag >= 0) { const p = pos(e); q[drag] = [Math.max(0, Math.min(W, p[0])), Math.max(0, Math.min(H, p[1]))]; paint(); } };
  svg.onpointerup = svg.onpointercancel = () => { drag = -1; };
}

/* ---------- Aufstellen ---------- */
function openEditor(b, turn, cast) {
  engine.stop(); preview = null; ex = null; review = null; sel = null; playing = null; mode = 'analyse';
  if (!b) { const c = chess(gameFen()); b = c.board().flat().map(p => p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : ''); turn = c.turn(); cast = gameFen().split(' ')[2]; }
  ed = { b: [...b], turn, cast: new Set(cast.replace('-', '')), tool: null }; draw();
}
function closeEditor() {
  const c = [...'KQkq'].filter(x => ed.cast.has(x) && castling(ed.b).includes(x)).join('') || '-';
  const fen = fenOf(ed.b, ed.turn, c), p = problem(fen);
  if (p) return toast(p);
  if (shot?.labels) { // aus Korrekturen lernen: Merkmale der falsch erkannten Felder merken
    let n = 0;
    shotBoard().forEach((l, i) => {
      if (l === ed.b[i]) return;
      const k = shot.whiteBottom ? i : 63 - i; if (shot.features) learned.push({ e: shot.features[k], l: ed.b[i] }); shot.labels[k] = ed.b[i]; n++;
    });
    if (n && n <= 12 && shot.features) { learned = learned.slice(-300); save('learned', learned); toast(`${n === 1 ? 'Korrektur' : n + ' Korrekturen'} gemerkt. Die Erkennung nutzt das beim nächsten Bild.`); } else learned = load('learned', []);
    shot.turn = ed.turn; shot.turnSure = true; shot.unsure = [];
  }
  unsure = []; setGame(fen); draw(); think();
}

/* ---------- Brett ---------- */
const men = [];
const view = i => flipped ? 63 - i : i;
function drawSquares() {
  $('#squares').innerHTML = Array.from({ length: 64 }, (_, v) => {
    const i = view(v), n = sqName(i);
    return `<div class="sq ${((i >> 3) + i) & 1 ? 'd' : ''}" data-i="${i}">${v % 8 === 0 ? `<i class="r">${n[1]}</i>` : ''}${v > 55 ? `<i class="f">${n[0]}</i>` : ''}</div>`;
  }).join('');
}
function drawBoard() {
  const fen = boardFen(), c = fen && chess(fen);
  const b = ed ? ed.b : c.board().flat().map(p => p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : '');
  if ($('#squares').dataset.f !== String(flipped)) { drawSquares(); $('#squares').dataset.f = flipped; }
  // Figuren abgleichen, damit gezogene Figuren gleiten
  const need = b.map((l, i) => ({ l, i })).filter(x => x.l), free = [];
  for (const m of men) { const k = need.findIndex(x => x.i === m.i && x.l === m.l); if (k >= 0) need.splice(k, 1); else free.push(m); }
  for (const x of need) {
    let k = free.findIndex(m => m.l === x.l), m;
    if (k >= 0) { m = free.splice(k, 1)[0]; m.i = x.i; }
    else { m = { ...x, el: document.createElement('img') }; m.el.src = imgOf(x.l); m.el.alt = ''; m.el.className = 'man'; m.el.draggable = false; $('#men').append(m.el); men.push(m); }
  }
  for (const m of free) { m.el.remove(); men.splice(men.indexOf(m), 1); }
  for (const m of men) { const v = view(m.i); m.el.style.transform = `translate(${(v & 7) * 100}%,${(v >> 3) * 100}%)`; m.el.style.opacity = 1; }
  // Markierungen
  let last = null;
  if (!ed && !ex) last = preview ? preview.ucis[preview.i - 1] : game.moves[game.ply - 1]?.uci;
  const lm = last ? [sqIdx(last.slice(0, 2)), sqIdx(last.slice(2, 4))] : [];
  const tg = sel != null && c ? c.moves({ square: sqName(sel), verbose: true }).map(m => sqIdx(m.to)) : [];
  const chk = c && c.inCheck() ? b.indexOf(c.turn() === 'w' ? 'K' : 'k') : -1;
  for (const e of $('#squares').children) {
    const i = +e.dataset.i, k = e.classList;
    k.toggle('lm', lm.includes(i)); k.toggle('sel', sel === i); k.toggle('to', tg.includes(i) && !b[i]); k.toggle('cap', tg.includes(i) && !!b[i]);
    k.toggle('check', chk === i); k.toggle('unsure', unsure.includes(i) && !preview);
  }
  drawArrows();
}
function drawArrows() {
  const a = [];
  if (!ed && !preview && !ex && mode === 'analyse' && info?.fen === gameFen()) {
    const L = info.lines;
    if (threat?.fen === info.fen) a.push([threat.uci, '#1b0a33', .13, .85]);
    L.slice(1).reverse().forEach(l => a.push([l.pv[0], '#7fe3c2', .08, .6]));
    if (L[0]?.pv[1]) a.push([L[0].pv[1], '#ffc04d', .11, .85]);
    if (L[0]) a.push([L[0].pv[0], '#2bd3a0', .18, .95]);
  }
  if (playing?.hint && !preview) a.push([playing.hint.uci, '#2bd3a0', .18, .95]);
  if (ex && ex.state === 'gezeigt') a.push([ex.item.best, '#2bd3a0', .18, .95]);
  $('#arrows').innerHTML = a.map(([u, col, w, o]) => {
    const p = s => { const v = view(sqIdx(s)); return [(v & 7) + .5, (v >> 3) + .5]; };
    const [x1, y1] = p(u.slice(0, 2)), [x2, y2] = p(u.slice(2, 4)), d = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / d, uy = (y2 - y1) / d;
    const h = w * 2.2, sx = x1 + ux * .28, sy = y1 + uy * .28, ex = x2 - ux * .08, ey = y2 - uy * .08, bx = ex - ux * h, by = ey - uy * h, nx = -uy, ny = ux;
    const P = [[sx + nx * w / 2, sy + ny * w / 2], [bx + nx * w / 2, by + ny * w / 2], [bx + nx * h * .62, by + ny * h * .62], [ex, ey], [bx - nx * h * .62, by - ny * h * .62], [bx - nx * w / 2, by - ny * w / 2], [sx - nx * w / 2, sy - ny * w / 2]];
    return `<polygon points="${P.map(q => q.map(n => n.toFixed(3)).join()).join(' ')}" fill="${col}" opacity="${o}"/>`;
  }).join('');
}

/* Zeigen, Ziehen, Tippen */
const boardEl = $('#board');
let drag = null;
const hit = e => { const r = boardEl.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 8, y = (e.clientY - r.top) / r.height * 8; return x < 0 || y < 0 || x >= 8 || y >= 8 ? null : view((y | 0) * 8 + (x | 0)); };
function movable() {
  if (ed) return false;
  if (ex) return ex.state === 'frage';
  if (mode === 'spielen') return !!playing && !playing.over && !preview && turnOf(gameFen()) === playing.color;
  return review?.run == null;
}
boardEl.addEventListener('pointerdown', e => {
  if (e.target.closest('#promo') || e.button > 0) return;
  const i = hit(e); if (i == null) return;
  if (ed) {
    if (ed.tool != null) { ed.b[i] = ed.b[i] === ed.tool ? '' : ed.tool; unsure = unsure.filter(u => u !== i); return drawBoard(); }
    if (!ed.b[i]) return;
  } else {
    if (!movable()) return;
    const p = chess(boardFen()).get(sqName(i));
    if (sel != null && sel !== i && (!p || p.color !== turnOf(boardFen()))) { const f = sel; sel = null; return userMove(f, i); }
    if (!p || p.color !== turnOf(boardFen())) { sel = null; return drawBoard(); }
  }
  const was = sel === i;
  if (!ed) { sel = i; drawBoard(); }
  drag = { i, was, m: men.find(m => m.i === i), x: e.clientX, y: e.clientY, moved: false };
  boardEl.setPointerCapture(e.pointerId);
});
boardEl.addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
  drag.moved = true; drag.m.el.classList.add('drag');
  const r = boardEl.getBoundingClientRect(), s = r.width / 8;
  drag.m.el.style.transform = `translate(${e.clientX - r.left - s / 2}px,${e.clientY - r.top - s / 2}px)`;
});
const drop = e => {
  if (!drag) return;
  const d = drag; drag = null; d.m.el.classList.remove('drag');
  if (!d.moved) { if (d.was) { sel = null; drawBoard(); } return; }
  const i = e.type === 'pointercancel' ? d.i : hit(e);
  if (ed) { if (i !== d.i) { const p = ed.b[d.i]; ed.b[d.i] = ''; if (i != null) ed.b[i] = p; unsure = unsure.filter(u => u !== d.i && u !== i); } return drawBoard(); }
  if (i == null || i === d.i) return drawBoard();
  sel = null; userMove(d.i, i);
};
boardEl.addEventListener('pointerup', drop); boardEl.addEventListener('pointercancel', drop);
boardEl.addEventListener('contextmenu', e => { if (ed) { e.preventDefault(); const i = hit(e); if (i != null) { ed.b[i] = ''; drawBoard(); } } });

async function userMove(f, t) {
  const fen = boardFen(), from = sqName(f), to = sqName(t);
  const legal = chess(fen).moves({ square: from, verbose: true }).filter(m => m.to === to);
  if (!legal.length) return drawBoard();
  let pr; if (legal[0].promotion) { pr = await askPromotion(turnOf(fen)); if (!pr || boardFen() !== fen) return drawBoard(); }
  const m = tryMove(fen, from, to, pr);
  if (ex) return answer(m);
  pushMove(m); draw(); think();
}
function askPromotion(c) {
  return new Promise(res => {
    const p = $('#promo'); p.hidden = false;
    p.innerHTML = [...'qrbn'].map(x => `<button data-p="${x}" aria-label="${PIECE[x]}"><img alt="" src="${imgOf(c === 'w' ? x.toUpperCase() : x)}"></button>`).join('');
    p.onclick = e => { p.hidden = true; res(e.target.closest('button')?.dataset.p); };
  });
}

/* ---------- Anzeige ---------- */
function drawBar() {
  const e = info?.fen === gameFen() && info.lines[0] ? white(info.lines[0], info.fen) : evalOf(gameFen());
  document.body.classList.toggle('noeval', !!ed || mode !== 'analyse');
  $('#left').classList.toggle('flipped', flipped);
  if (!e) return;
  $('#evalfill').style.height = winPct(e) + '%';
  const n = $('#evalnum'); n.textContent = e.mate != null && Math.abs(e.mate) < 1 ? '#' : evText(e).replace(/^[+−]/, ''); n.className = isNeg(e) ? 'neg' : '';
  $('#evalbar').setAttribute('aria-label', 'Bewertung ' + evText(e));
}
function standing(e) {
  if (e.mate != null) return `${NAME[e.mate > 0 ? 'w' : 'b']} setzt in ${Math.abs(e.mate)} ${Math.abs(e.mate) === 1 ? 'Zug' : 'Zügen'} matt.`;
  const a = Math.abs(e.cp), s = NAME[e.cp > 0 ? 'w' : 'b'];
  return a < 30 ? 'Die Stellung ist ausgeglichen.' : a < 90 ? `${s} steht etwas besser.` : a < 250 ? `${s} steht deutlich besser.` : `${s} steht auf Gewinn.`;
}
const big = (lab, move, rest = '', txt = false) => `<div class="lab">${lab}</div><div class="move${txt ? ' txt' : ''}">${move}</div>${rest}`;
function verdict() {
  if (ed) return big('Stellung aufstellen', 'Figur wählen, Feld antippen', '<p>Ohne ausgewählte Figur kannst du die Figuren verschieben. Zieh sie vom Brett, um sie zu entfernen.</p>', true);
  if (review?.run != null) return big('Partie auswerten', `${Math.round(review.run * 100)} %`, '<p>Stockfish prüft jeden Zug der Partie.</p>');
  if (mode === 'training') {
    if (!ex) return big('Training', mistakes.length ? 'Für heute alles geübt' : 'Noch keine Aufgaben', `<p>${mistakes.length ? `${mistakes.length} ${mistakes.length === 1 ? 'Stellung wartet' : 'Stellungen warten'} auf die nächste Wiederholung.` : 'Werte eine Partie aus. Deine Fehler werden hier zu Übungen.'}</p>`, true);
    const w = NAME[turnOf(ex.item.fen)], b = de(step(ex.item.fen, ex.item.best).san), pl = de(ex.item.played);
    return { frage: () => big(`${w} am Zug`, 'Finde den besten Zug', `<p>In der Partie kam <b>${pl}</b>. Das war ein Fehler.</p>`, true), prüfen: () => big('Dein Zug', de(ex.san), '<p>Stockfish prüft …</p>'),
      richtig: () => big('Richtig', de(ex.san), `<p>${step(ex.item.fen, ex.item.best).san === ex.san ? 'Das ist der beste Zug.' : `Gut genug. Am stärksten ist <b>${b}</b>.`}</p>`), falsch: () => big('Nicht ganz', de(ex.san), '<p>Es gibt etwas Besseres.</p>'), gezeigt: () => big('Bester Zug', b, `<p>Gespielt wurde <b>${pl}</b>.</p>`) }[ex.state]();
  }
  const fen = gameFen(), end = outcome(fen);
  if (mode === 'spielen') {
    if (!playing) return big('Gegen Stockfish', 'Wähle Farbe und Stärke', '<p>Die Partie beginnt in der Grundstellung oder in der Stellung auf dem Brett.</p>', true);
    if (playing.over) return big('Partie beendet', playing.over, '', true);
    if (playing.hint) return big('Tipp', de(playing.hint.san));
    const l = game.moves[game.ply - 1];
    if (turnOf(fen) === playing.color) return big('Du bist am Zug', l ? de(l.san) : NAME[playing.color], l ? `<p>So hat Stockfish gezogen. Du spielst ${NAME[playing.color]}.</p>` : '<p>Mach den ersten Zug.</p>');
    return big('Stockfish überlegt', l ? de(l.san) : '…', l ? '<p>Dein letzter Zug.</p>' : '');
  }
  if (engineState === 'fehler') return big('Stockfish', 'Engine startet nicht', '<p>Lade die Seite neu oder nutze einen aktuellen Browser.</p>', true);
  if (end && chess(fen).isGameOver()) return big('Partie beendet', end, '', true);
  if (info?.fen === fen && info.failed) return big('Stockfish', 'Diese Stellung lässt sich nicht berechnen', '<p>Prüfe die Figuren unter „Aufstellen“.</p>', true);
  const L = info?.fen === fen && info.lines[0];
  if (!L) return big(`${NAME[turnOf(fen)]} am Zug`, engineState === 'lädt' ? 'Stockfish wird geladen' : 'Rechnet …', '', true);
  const s = sanLine(fen, L.pv.slice(0, 2)), e = white(L, fen);
  let w = L.wdl; if (w && turnOf(fen) === 'b') w = [w[2], w[1], w[0]];
  return big(`Bester Zug für ${NAME[turnOf(fen)]}`, de(s[0].san),
    `<p>${standing(e)}</p>${s[1] ? `<p><i class="sw" style="background:#ffc04d"></i>Erwarteter Gegnerzug: <b>${de(s[1].san)}</b></p>` : ''}${threat?.fen === fen ? `<p><i class="sw" style="background:#1b0a33"></i>Der Gegner droht: <b>${de(threat.san)}</b></p>` : ''}` +
    (w ? `<div class="wdl" aria-hidden="true">${w.map(x => `<span style="width:${x / 10}%"></span>`).join('')}</div><div class="wdlt"><span>Weiß ${Math.round(w[0] / 10)} %</span><span>Remis ${Math.round(w[1] / 10)} %</span><span>Schwarz ${Math.round(w[2] / 10)} %</span></div>` : ''));
}
let lastV = '';
function drawVerdict() { const v = verdict(); if (v !== lastV) $('#verdict').innerHTML = lastV = v; }

const nr = (fen, k) => { const f = fen.split(' '), n = +f[5]; return f[1] === 'w' ? `${n}.` : k === 0 ? `${n}…` : ''; };
let pvCache = {};
function linesHtml() {
  if (chess(gameFen()).isGameOver()) return '<p class="muted">Die Partie ist beendet. Es gibt nichts mehr zu berechnen.</p>';
  if (info?.fen !== gameFen() || !info.lines.length) return '<p class="muted">Varianten erscheinen, sobald Stockfish rechnet.</p>';
  return info.lines.map((l, n) => {
    const key = info.fen + l.pv.join(); let s = pvCache[key]; if (!s) { if (Object.keys(pvCache).length > 200) pvCache = {}; s = pvCache[key] = sanLine(info.fen, l.pv.slice(0, 16)); }
    const e = white(l, info.fen); let f = info.fen;
    const on = preview && preview.n === n;
    return `<div class="line${on ? ' open' : ''}"><span class="ev${isNeg(e) ? ' neg' : ''}">${evText(e)}</span><span class="pv">${s.map((m, k) => { const t = nr(f, k); f = m.fen; return `${t ? `<span class="muted">${t}</span>` : ''}<button data-pv="${n},${k + 1}"${on && preview.i === k + 1 ? ' class="on"' : ''}>${de(m.san)}</button>`; }).join(' ')}</span></div>`;
  }).join('');
}
function movesHtml() {
  if (!game.moves.length) return '<p class="muted">Zieh eine Figur oder importiere eine Partie.</p>';
  return `<div class="moves">${game.moves.map((m, i) => {
    const j = mode === 'analyse' ? judge(i) : null, t = nr(fens[i], i);
    return `${t ? `<span class="n">${t}</span>` : ''}<button data-ply="${i + 1}"${game.ply === i + 1 ? ' class="on"' : ''}${j?.k ? ` title="${MARK[j.k][1]}"` : ''}>${de(m.san)}${j && MARK[j.k][0] ? `<span class="q ${j.k}">${MARK[j.k][0]}</span>` : ''}</button>`;
  }).join(' ')}</div>`;
}
function graphHtml() {
  const n = fens.length - 1, P = fens.map((f, i) => { const e = evalOf(f); return `${(i / n * 100).toFixed(2)},${(100 - (e ? winPct(e) : 50)).toFixed(1)}`; });
  return `<svg id="graph" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Verlauf der Bewertung, oben Weiß im Vorteil, unten Schwarz"><polygon points="0,100 ${P.join(' ')} 100,100" fill="#fdeee3"/><line x1="0" x2="100" y1="50" y2="50" stroke="#b4646a" vector-effect="non-scaling-stroke"/><line x1="${game.ply / n * 100}" x2="${game.ply / n * 100}" y1="0" y2="100" stroke="#ffc04d" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>`;
}
const seg = (name, val, o) => `<span class="seg" role="group">${o.map(([v, t]) => `<button data-set="${name}" data-v="${v}" aria-pressed="${String(val) === String(v)}">${t}</button>`).join('')}</span>`;
function statusLine() { return info?.fen === gameFen() && info.lines[0] ? `Tiefe ${info.depth}${info.lines[0].nps ? `, ${(info.lines[0].nps / 1e6).toFixed(1).replace('.', ',')} Mio. Stellungen pro Sekunde` : ''}${info.done ? ', fertig' : ''}` : ''; }

function bodyHtml() {
  if (ed) return `<h2>Am Zug</h2>${seg('edturn', ed.turn, [['w', 'Weiß'], ['b', 'Schwarz']])}
    <h2>Rochade noch möglich</h2><div class="two">${[['K', 'Weiß kurz'], ['Q', 'Weiß lang'], ['k', 'Schwarz kurz'], ['q', 'Schwarz lang']].map(([k, t]) => `<label class="c"><input type="checkbox" data-cast="${k}" ${ed.cast.has(k) ? 'checked' : ''}>${t}</label>`).join('')}</div>
    <div class="row"><button data-a="edclear">Brett leeren</button><button data-a="edstart">Grundstellung</button><button data-a="edrot">Um 180° drehen</button></div>
    <div class="row"><button class="main" data-a="edok">Stellung analysieren</button><button data-a="edcancel">Abbrechen</button></div>`;
  if (review?.run != null) return `<p><progress max="1" value="${review.run}"></progress></p><button data-a="revstop">Abbrechen</button>`;
  if (mode === 'training') {
    const n = mistakes.filter(m => m.due <= Date.now()).length;
    let b = '';
    if (ex) b = { frage: '<button data-a="exshow">Lösung zeigen</button>', prüfen: '', richtig: '<button class="main" data-a="exnext">Nächste Aufgabe</button>', falsch: '<button class="main" data-a="exretry">Noch einmal</button><button data-a="exshow">Lösung zeigen</button>', gezeigt: '<button class="main" data-a="exnext">Nächste Aufgabe</button>' }[ex.state] + (ex.state !== 'prüfen' ? '<button data-a="exana">Stellung analysieren</button><button class="quiet" data-a="exdel">Aufgabe entfernen</button>' : '');
    return `<div class="row">${b}</div><p class="muted">${n} fällig, ${mistakes.length} insgesamt. Richtig gelöste Stellungen kommen nach 1, 3 und 7 Tagen wieder.</p>
      <h2>Gelernte Figuren</h2><p class="muted">${learned.length ? `${learned.length} Korrekturen verbessern die Erkennung deiner Screenshots.` : 'Wenn du nach einem Screenshot eine Figur korrigierst, merkt sich die Erkennung das.'}</p>${learned.length ? '<button data-a="forget">Korrekturen vergessen</button>' : ''}`;
  }
  if (mode === 'spielen') {
    if (!playing) return `<h2>Deine Farbe</h2>${seg('color', set.color, [['w', 'Weiß'], ['b', 'Schwarz'], ['z', 'Zufall']])}
      <h2><label for="lvl">Stärke: <span id="lvln">${LEVELS[set.level].n}</span></label></h2><input id="lvl" type="range" min="0" max="${LEVELS.length - 1}" value="${set.level}">
      <div class="row"><button class="main" data-a="playnew">Neue Partie</button><button data-a="playhere">Ab dieser Stellung</button></div>`;
    return `<div class="row">${playing.over ? '' : `<button data-a="hint" ${turnOf(gameFen()) === playing.color ? '' : 'disabled'}>Tipp</button><button data-a="undo" ${game.ply ? '' : 'disabled'}>Zug zurücknehmen</button>`}<button data-a="playend">${playing.over ? 'Neue Partie' : 'Partie beenden'}</button>${game.moves.length > 3 ? '<button data-a="playrev">Partie auswerten</button>' : ''}</div><h2>Züge</h2><div id="moves">${movesHtml()}</div>`;
  }
  const s = review?.side;
  return `<h2>Vorausberechnet</h2><div id="lines">${linesHtml()}</div>
    <div class="row" id="pvrow">${pvRow()}</div>
    <h2>Partie</h2>${s ? graphHtml() : ''}<div id="moves">${movesHtml()}</div>
    ${s ? `<table><thead><tr><th></th><th>Weiß</th><th>Schwarz</th></tr></thead>${[['Genauigkeit', x => x.acc == null ? '–' : Math.round(x.acc) + ' %'], ['Ungenau', x => x.i], ['Fehler', x => x.m], ['Grobe Fehler', x => x.b]].map(([t, f]) => `<tr><td>${t}</td><td>${f(s.w)}</td><td>${f(s.b)}</td></tr>`).join('')}</table>
      <div class="row">${'wb'.split('').filter(c => s[c].b + s[c].m).map(c => `<button data-a="learn${c}">Fehler von ${NAME[c]} üben</button>`).join('')}</div>` : game.moves.length > 1 ? '<div class="row"><button data-a="review">Partie auswerten</button></div>' : ''}
    <h2>Stockfish</h2><p class="muted" id="status">${statusLine()}</p>
    <div class="two"><label class="f">Rechentiefe<select id="go">${Object.entries(DEPTHS).map(([k, t]) => `<option value="${k}" ${set.go === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="f">Varianten<select id="multi">${[1, 2, 3, 4, 5].map(n => `<option ${set.multi === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
    <label class="c"><input id="threat" type="checkbox" ${set.threat ? 'checked' : ''}>Drohung des Gegners zeigen</label>`;
}
const pvRow = () => preview ? `<button data-a="pvplay">${preview.timer ? 'Anhalten' : 'Weiter abspielen'}</button><button data-a="pvtake">In Partie übernehmen</button><button data-a="pvclose">Zurück zur Stellung</button><span class="muted">Zug ${preview.i} von ${preview.ucis.length}</span>` : info?.lines?.[0] && info.fen === gameFen() ? '<button data-a="pvplay">Beste Variante abspielen</button>' : '';

function drawBody() { $('#body').innerHTML = bodyHtml(); const on = $('.moves .on'); if (on) { const p = on.closest('.moves'); p.scrollTop = on.offsetTop - p.offsetTop - 60; } }
function drawEngine() { // nur die Teile, die sich beim Rechnen ändern
  if (!drag) drawArrows();
  drawVerdict(); drawBar();
  if ($('#lines') && mode === 'analyse') { $('#lines').innerHTML = linesHtml(); $('#status').textContent = statusLine(); const h = pvRow(), r = $('#pvrow'); if (r.dataset.h !== h) { r.innerHTML = h; r.dataset.h = h; } }
}
function drawNotice() {
  const n = $('#notice'); n.hidden = !shot?.labels || !!ed || mode !== 'analyse' || game.ply > 0 || game.moves.length > 0;
  if (n.hidden) return;
  const u = unsure.length;
  n.innerHTML = `<img alt="Dein Screenshot" src="${shot.thumb}"><p>${u ? `<b>${u === 1 ? 'Ein Feld ist' : u + ' Felder sind'} unsicher</b> und gelb umrandet. Bitte prüfen.` : shot.photo ? 'Stellung aus deinem Foto übernommen.' : 'Stellung aus deinem Screenshot übernommen.'}${shot.turnSure ? '' : ' Stimmt, wer am Zug ist?'}</p>
    ${seg('shotturn', turnOf(game.start), [['w', 'Weiß zieht'], ['b', 'Schwarz zieht']])}
    <button data-a="shotfix">Figuren korrigieren</button><button data-a="shotrot">Seiten tauschen</button>${shot.photo ? '<button data-a="shot90">Um 90° drehen</button>' : ''}<button data-a="shotcrop">Ausschnitt</button><button data-a="shotok" class="quiet">Schließen</button>`;
}
function drawPalette() {
  const p = $('#palette'); p.hidden = !ed; if (!ed) return;
  p.innerHTML = [...'KQRBNP', '', ...'kqrbnp'].map(l => `<button data-t="${l}" aria-pressed="${ed.tool === l}" aria-label="${l ? `${PIECE[l.toLowerCase()]} ${l < 'a' ? 'Weiß' : 'Schwarz'}` : 'Feld leeren'}">${l ? `<img alt="" src="${imgOf(l)}">` : 'Leer'}</button>`).join('') + `<button data-t="move" aria-pressed="${ed.tool == null}">Ziehen</button>`;
}
function draw() {
  drawBoard(); drawBar(); drawVerdict(); drawBody(); drawNotice(); drawPalette();
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.mode === mode));
  $('#edit').disabled = !!ed;
}

/* ---------- Navigation ---------- */
function go(ply) { if (ed || ex || review?.run != null) return; stopTimer(); preview = null; sel = null; game.ply = Math.max(0, Math.min(game.moves.length, ply)); persist(); draw(); if (mode === 'analyse') think(); }
function openPreview(n, i) {
  if (info?.fen !== gameFen() || !info.lines[n]) return;
  const s = sanLine(info.fen, info.lines[n].pv.slice(0, 16)); stopTimer();
  preview = { n, i: Math.min(i, s.length), ucis: s.map(m => m.uci), fens: [info.fen, ...s.map(m => m.fen)], timer: 0 }; sel = null;
  // Rechnung anhalten, damit die Variante unter der Vorschau nicht wechselt
  engine.stop(); draw();
}
function stopTimer() { if (preview?.timer) { clearInterval(preview.timer); preview.timer = 0; } }
function movePreview(d) { preview.i = Math.max(0, Math.min(preview.ucis.length, preview.i + d)); if (preview.i === preview.ucis.length) stopTimer(); draw(); }
function closePreview() { stopTimer(); preview = null; draw(); if (info && !info.done) think(); }
function setMode(m) {
  if (ed || review?.run != null) { ed = null; if (review?.run != null) review = null; }
  stopTimer(); preview = null; ex = null; sel = null; mode = m; engine.stop();
  if (m !== 'spielen') playing = null;
  if (m === 'training') return nextExercise();
  if (info && !info.done) info = null;
  draw(); think();
}

/* ---------- Dialoge ---------- */
const dlg = $('#dlg');
function dialog(html, ok) { dlg.innerHTML = html; dlg.onclick = e => { const x = e.target.closest('[data-x]')?.dataset.x; if (x === 'close') closeDialog(); if (x === 'ok' || x === 'alt') ok(x); if (x === 'fen' || x === 'pgn') copy($(x === 'fen' ? '#fen' : '#pgn')); }; if (!dlg.open) dlg.showModal(); }
const closeDialog = () => dlg.close();
let toastT = 0;
function toast(t, ms = 4500) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toastT); if (ms) toastT = setTimeout(hideToast, ms); }
function hideToast() { $('#toast').hidden = true; }
async function copy(el) { try { await navigator.clipboard.writeText(el.value); toast('Kopiert.'); } catch { el.select(); toast('Text ist markiert. Kopiere ihn mit Strg+C.'); } }
function pgnOf() { const c = chess(game.start); for (const m of game.moves) c.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] }); return c.pgn(); }
function ioDialog() {
  dialog(`<h2>Import und Export</h2><label class="f">Stellung (FEN)<input id="fen" type="text" spellcheck="false" value="${esc(gameFen())}"></label>
    <div class="row"><button data-x="fen">FEN kopieren</button></div>
    <label class="f">Partie (PGN)<textarea id="pgn" spellcheck="false">${esc(pgnOf())}</textarea></label>
    <div class="row"><button data-x="pgn">PGN kopieren</button></div>
    <p class="muted">Zum Importieren ein Feld überschreiben und dann laden.</p>
    <div class="row"><button class="main" data-x="ok">Laden</button><button data-x="close">Schließen</button></div>`, () => {
    const f = $('#fen').value.trim(), p = $('#pgn').value.trim();
    if (f !== gameFen()) {
      const full = f.split(/\s+/); while (full.length < 6) full.push(['', 'w', '-', '-', '0', '1'][full.length]);
      const e = problem(full.join(' ')); if (e) return toast(e); setGame(full.join(' '));
    } else if (p !== pgnOf().trim()) {
      const c = new Chess(); try { c.loadPgn(p); } catch { return toast('Diese PGN enthält einen ungültigen Zug oder ist unvollständig.'); }
      const h = c.history({ verbose: true }); setGame(h[0]?.before || c.fen(), h.map(m => ({ uci: m.from + m.to + (m.promotion || ''), san: m.san })), 0);
    } else return closeDialog();
    closeDialog(); shot = null; unsure = []; playing = null; mode = 'analyse'; draw(); think();
  });
}

/* ---------- Ereignisse ---------- */
const ACT = {
  edclear() { ed.b.fill(''); unsure = []; draw(); },
  edstart() { ed.b = chess(START).board().flat().map(p => p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : ''); ed.cast = new Set('KQkq'); ed.turn = 'w'; unsure = []; draw(); },
  edrot() { ed.b.reverse(); if (shot?.labels) { shot.whiteBottom = !shot.whiteBottom; } ed.cast = new Set(castling(ed.b).replace('-', '')); unsure = unsure.map(i => 63 - i); draw(); },
  edok: closeEditor, edcancel() { ed = null; draw(); think(); },
  revstop() { review = null; engine.stop(); info = null; draw(); think(); },
  review: runReview, learnw() { collect('w'); }, learnb() { collect('b'); },
  exshow() { ex.failed = true; ex.item.ok = 0; ex.item.due = 0; save('mistakes', mistakes); ex.fen = ex.item.fen; ex.state = 'gezeigt'; draw(); },
  exretry() { ex.fen = ex.item.fen; ex.state = 'frage'; draw(); }, exnext: nextExercise,
  exana() { const f = ex.item.fen; mode = 'analyse'; shot = null; setGame(f); draw(); think(); },
  exdel() { mistakes = mistakes.filter(m => m !== ex.item); save('mistakes', mistakes); ex = null; nextExercise(); },
  forget() { learned = []; save('learned', learned); draw(); toast('Korrekturen vergessen.'); },
  playnew() { shot = null; unsure = []; startPlay(true); }, playhere() { startPlay(false); }, hint,
  undo() { const n = turnOf(gameFen()) === playing.color ? 2 : 1; engine.stop(); game.ply = Math.max(0, game.ply - n); game.moves = game.moves.slice(0, game.ply); rebuild(); persist(); draw(); playTurn(); },
  playend() { playing = null; engine.stop(); draw(); }, playrev() { playing = null; mode = 'analyse'; runReview(); },
  pvplay() {
    if (preview?.timer) { stopTimer(); return draw(); }
    if (!preview) openPreview(0, 0); else if (preview.i === preview.ucis.length) preview.i = 0;
    if (preview) { preview.timer = setInterval(() => movePreview(1), 1000); movePreview(1); }
  },
  pvtake() { stopTimer(); const u = preview.ucis.slice(0, preview.i); preview = null; for (const x of u) pushMove(step(gameFen(), x)); draw(); think(); },
  pvclose: closePreview,
  shotfix() { const u = unsure; openEditor(); unsure = u; draw(); }, shotcrop() { cropDialog(false); }, shotok() { shot = null; unsure = []; draw(); },
  shot90() { const l = shot.labels, u = shot.unsure, at = i => (7 - (i & 7)) * 8 + (i >> 3); shot.labels = l.map((_, i) => l[at(i)]); shot.unsure = l.map((_, i) => i).filter(i => u.includes(at(i))); placeShot(); },
  shotrot() { shot.whiteBottom = !shot.whiteBottom; if (!shot.turnSure) shot.turn = shot.whiteBottom !== !!shot.blackView ? 'w' : 'b'; placeShot(); },
};
function settle(name, v) {
  if (name === 'edturn') { ed.turn = v; return drawBody(); }
  if (name === 'color') { set.color = v; save('set', set); return drawBody(); }
  if (name === 'shotturn' && v !== turnOf(game.start)) {
    const f = swapTurn(game.start), p = problem(f); if (p) return toast(p);
    const u = unsure; shot.turn = v; shot.turnSure = true; setGame(f); unsure = u; draw(); think();
  }
}
function click(e) {
  const t = e.target.closest('button'); if (!t || t.disabled) return;
  const d = t.dataset;
  if (d.a) ACT[d.a](); else if (d.set) settle(d.set, d.v); else if (d.mode) setMode(d.mode);
  else if (d.t != null) { ed.tool = d.t === 'move' ? null : d.t; drawPalette(); }
  else if (d.ply) go(+d.ply);
}
for (const s of ['#body', '#notice', '#palette', 'nav']) $(s).addEventListener('click', click);
// Varianten werden beim Rechnen neu gezeichnet, darum schon beim Drücken reagieren
$('#body').addEventListener('pointerdown', e => { const b = e.target.closest('[data-pv]'); if (b && !e.button) { e.preventDefault(); openPreview(...b.dataset.pv.split(',').map(Number)); } });
$('#body').addEventListener('click', e => { const b = e.target.closest('[data-pv]'); if (b && e.detail === 0) openPreview(...b.dataset.pv.split(',').map(Number)); const g = e.target.closest('#graph'); if (g) { const r = g.getBoundingClientRect(); go(Math.round((e.clientX - r.left) / r.width * (fens.length - 1))); } });
$('#body').addEventListener('input', e => { if (e.target.id === 'lvl') { set.level = +e.target.value; $('#lvln').textContent = LEVELS[set.level].n; save('set', set); } });
$('#body').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.cast) return void (t.checked ? ed.cast.add(t.dataset.cast) : ed.cast.delete(t.dataset.cast));
  if (t.id === 'go') set.go = t.value; else if (t.id === 'multi') set.multi = +t.value; else if (t.id === 'threat') { set.threat = t.checked; threat = null; if (info) info.done = false; } else return;
  save('set', set); preview = null; think();
});
$('#first').onclick = () => go(0); $('#last').onclick = () => go(game.moves.length);
$('#prev').onclick = () => preview ? movePreview(-1) : go(game.ply - 1); $('#next').onclick = () => preview ? movePreview(1) : go(game.ply + 1);
$('#flip').onclick = () => { flipped = !flipped; persist(); draw(); };
$('#edit').onclick = () => { shot = null; unsure = []; openEditor(); }; $('#io').onclick = ioDialog;
$('#shot').onclick = () => $('#file').click();
$('#file').onchange = e => { readImage(e.target.files[0]); e.target.value = ''; };
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/')); if (f) { e.preventDefault(); if (dlg.open) closeDialog(); readImage(f); } });
addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $('#drop').hidden = false; } });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('#drop').hidden = true; });
addEventListener('drop', e => { e.preventDefault(); $('#drop').hidden = true; if (e.dataTransfer.files[0]) readImage(e.dataTransfer.files[0]); });
addEventListener('keydown', e => {
  if (dlg.open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowLeft') $('#prev').click(); else if (e.key === 'ArrowRight') $('#next').click(); else if (e.key === 'Escape' && preview) closePreview(); else return;
  e.preventDefault();
});

/* ---------- Start ---------- */
{
  const g = load('game', null);
  try { if (g) { flipped = !!g.flipped; setGame(g.start, g.moves, g.ply); } } catch { setGame(START); }
  draw(); think(); net().catch(() => {});
}
