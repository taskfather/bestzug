// Anbindung an Stockfish 19 (WebAssembly im Web Worker). Es läuft immer nur eine Suche.
export class Engine {
  constructor(onStatus) { this.onStatus = onStatus; this.opts = {}; this.busy = null; this.ticket = 0; this.boot(0); }

  // Startwege der Reihe nach: 0 = direkt, 1 = als Blob (falls der Host Worker-Dateien sperrt), 2 = ohne WebAssembly
  async makeWorker(way) {
    if (way === 0) return new Worker('engine/stockfish-19-lite-single.js');
    if (way === 2) return new Worker('engine/stockfish-19-asm.js');
    const abs = p => new URL(p, document.baseURI).href;
    const [js, wasm] = await Promise.all([fetch(abs('engine/stockfish-19-lite-single.js')).then(r => r.blob()), fetch(abs('engine/stockfish-19-lite-single.wasm')).then(r => r.blob())]);
    return new Worker(URL.createObjectURL(new Blob([js], { type: 'text/javascript' })) + '#' + encodeURIComponent(URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))));
  }

  boot(way) {
    this.way = way; this.opts = {};
    this.ready = new Promise(async res => {
      let w;
      const fallback = () => {
        if (this.way !== way) return;
        if (w) w.terminate();
        if (way === 2) return this.onStatus('fehler');
        this.boot(way + 1); this.ready.then(res);
      };
      try { w = this.w = await this.makeWorker(way); } catch (e) { return fallback(); }
      const timer = setTimeout(fallback, 25000);
      w.onerror = e => {
        if (e.preventDefault) e.preventDefault();
        clearTimeout(timer);
        if (!this.up) return fallback();
        // Absturz im Betrieb: neu starten, laufende Suche freigeben
        const b = this.busy; this.busy = null; this.up = false; w.terminate(); this.boot(way); if (b) b.end({ crash: true, best: null, lines: [], depth: 0 });
      };
      w.onmessage = e => {
        const l = String(e.data);
        if (l.startsWith('uciok')) { this.send('setoption name UCI_ShowWDL value true'); this.send('setoption name Hash value 64'); this.send('isready'); }
        else if (l.startsWith('readyok') && !this.up) { clearTimeout(timer); this.up = true; this.onStatus(way === 2 ? 'langsam' : 'bereit'); res(); }
        else if (this.busy) this.read(l);
      };
      w.postMessage('uci');
    });
  }
  send(c) { this.w.postMessage(c); }
  set(name, value) { if (this.opts[name] !== value) { this.opts[name] = value; this.send(`setoption name ${name} value ${value}`); } }

  read(l) {
    const job = this.busy;
    if (l.startsWith('bestmove')) {
      const t = l.split(' ');
      this.busy = null;
      return job.end({ best: t[1] === '(none)' ? null : t[1], ponder: t[3] || null, lines: job.lines, depth: job.depth });
    }
    if (!l.startsWith('info') || !l.includes(' pv ') || / (upper|lower)bound/.test(l)) return;
    const n = k => { const m = l.match(new RegExp(` ${k} (-?\\d+)`)); return m ? +m[1] : null; };
    const wdl = l.match(/ wdl (\d+) (\d+) (\d+)/);
    const i = (n('multipv') || 1) - 1;
    job.depth = n('depth');
    job.lines[i] = { depth: n('depth'), cp: n('score cp'), mate: n('score mate'), wdl: wdl && wdl.slice(1).map(Number), nps: n('nps'), pv: l.split(' pv ')[1].trim().split(' ') };
    if (job.onInfo) job.onInfo(job.lines, job.depth);
  }

  stop() { this.ticket++; if (this.busy) { this.busy.onInfo = null; this.send('stop'); } }

  // job: { fen, moves?, go, multi?, elo?, skill?, onInfo? } -> Ergebnis oder null, wenn eine neuere Suche sie verdrängt hat
  async search(job) {
    this.stop();
    const my = this.ticket;
    await this.ready;
    while (this.busy) await this.busy.done;
    if (my !== this.ticket) return null;
    let end; const done = new Promise(r => { end = r; });
    this.busy = { lines: [], depth: 0, onInfo: job.onInfo, end, done };
    this.set('MultiPV', job.multi || 1);
    this.set('Skill Level', job.skill ?? 20);
    this.set('UCI_LimitStrength', !!job.elo);
    if (job.elo) this.set('UCI_Elo', job.elo);
    this.send(`position fen ${job.fen}${job.moves && job.moves.length ? ' moves ' + job.moves.join(' ') : ''}`);
    this.send('go ' + job.go);
    const r = await done;
    return my === this.ticket ? r : null;
  }
}
