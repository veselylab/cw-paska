/* Dekodér CW. Vstup: vzorky z mikrofonu. Výstup: text.
   Cesta signálu: decimace na ~8 kHz -> hledání tónu (FFT) -> úzký filtr na tónu
   -> obálka a práh -> časy značek -> odhad rychlosti -> písmena. Časy jsou v ms. */

const MORSE = {
  '.-':'A','-...':'B','-.-.':'C','-..':'D','.':'E','..-.':'F','--.':'G','....':'H','..':'I','.---':'J',
  '-.-':'K','.-..':'L','--':'M','-.':'N','---':'O','.--.':'P','--.-':'Q','.-.':'R','...':'S','-':'T',
  '..-':'U','...-':'V','.--':'W','-..-':'X','-.--':'Y','--..':'Z','----':'CH',
  '-----':'0','.----':'1','..---':'2','...--':'3','....-':'4','.....':'5','-....':'6','--...':'7','---..':'8','----.':'9',
  '.-.-.-':'.','--..--':',','..--..':'?','-..-.':'/','-...-':'=','-....-':'-','---...':':','.----.':"'",
  '-.-.--':'!','.-..-.':'"','.--.-.':'@','-.--.-':')',
  '.-.-.':'<AR>','...-.-':'<SK>','-.--.':'<KN>','.-...':'<AS>','-...-.-':'<BK>','........':'<HH>'
};

const P = { dip: 0.7, dn: 2.2, dec: 0.0023, sq: 2.8, th: 0.36, end: 1800 };
const ln = Math.log;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/* ---------- časování: ze značek a mezer písmena ---------- */

class Timing {
  constructor() { this.T = 60; this.F = 1; this.d = 0; this.known = false; this.gaps = []; }

  // Nejpravděpodobnější délka tečky T a posun d (dozvuk prodlužuje značky na úkor mezer).
  fit(marks, broad) {
    const M = marks.slice(-36), n = M.length;
    if (!n) return -9;
    const prior = ln(this.T), ps = broad ? 0.7 : this.known ? 0.42 : 0.5;
    let best = -1e9, bT = this.T, bd = 0, bq = -9;
    const ev = [];
    let wsum = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.pow(0.955, n - 1 - i);
      ev.push([1, M[i].t1 - M[i].t0, w]); wsum += w;
      if (i) { ev.push([0, M[i].t0 - M[i - 1].t1, w]); wsum += w; }
    }
    const g = (x, m, s) => { const z = (x - m) / s; return Math.exp(-0.5 * z * z) / s; };
    const tryT = (T, dr) => {
      const d = dr * T, lT = ln(T), l3 = ln(3 * T);
      let L = 0;
      for (const [mark, len, w] of ev) {
        let p;
        if (mark) {
          const x = ln(Math.max(2, len - d));
          p = 0.5 * g(x, lT, 0.2) + 0.5 * g(x, l3, 0.15) + 0.01;
        } else {
          const x = ln(Math.max(2, len + d));
          p = 0.62 * g(x, lT, 0.24) + 0.28 * g(x, l3, 0.22) + (x > l3 ? 0.12 : 0) + 0.01;
        }
        L += w * ln(p);
      }
      const pr = -0.5 * ((lT - prior) / ps) ** 2 - 0.5 * (dr / 0.22) ** 2;
      if (L + pr > best) { best = L + pr; bT = T; bd = d; bq = L / wsum; }
    };
    for (let T = 21; T < 250; T *= 1.05) for (let dr = -0.3; dr < 0.51; dr += 0.1) tryT(T, dr);
    const cT = bT, cd = bd / bT;
    for (const k of [0.97, 0.985, 1.015, 1.03]) for (const e of [-0.05, 0, 0.05]) tryT(cT * k, cd + e);
    this.fT = bT; this.fd = bd;
    return bq;
  }

  // Roztažené mezery mezi písmeny (Farnsworth): F = 1 je standardní rozestup.
  fitSpacing(gaps, T, d) {
    const G = gaps.map(x => x + d).filter(x => x > 2 * T && x < 40 * T).slice(-24);
    let best = -1e9, bF = 1;
    for (let F = 0.85; F < 5; F *= 1.06) {
      let L = -2.2 * Math.abs(ln(F));
      for (const x of G) {
        const lx = ln(x), a = (lx - ln(3 * F * T)) / 0.24, b = (lx - ln(7 * F * T)) / 0.3;
        L += ln(0.75 * Math.exp(-0.5 * a * a) / 0.24 + 0.25 * Math.exp(-0.5 * b * b) / 0.3 + 0.02);
      }
      if (L > best) { best = L; bF = F; }
    }
    return bF;
  }

  // Slije výpadky uvnitř značky a zahodí praskance.
  static clean(marks, T) {
    let m = marks.map(x => ({ ...x }));
    for (let pass = 0; pass < 2; pass++) {
      const out = [];
      for (const x of m) {
        const p = out[out.length - 1];
        if (p && x.t0 - p.t1 < 0.3 * T && x.t1 - p.t0 < 4.2 * T) p.t1 = x.t1;
        else out.push(x);
      }
      m = out.filter(x => x.t1 - x.t0 > 0.35 * T);
    }
    return m;
  }

  // marks -> [{c, code, sp, t0, t1}], sp = za znakem je mezera mezi slovy
  decode(marks, now) {
    // osamocená značka hluboko pod okolím je šum
    marks = marks.filter((x, i) => {
      const v = marks.slice(Math.max(0, i - 3), i + 4).map(y => y.pk).sort((a, b) => a - b);
      return v.length < 4 || x.pk > 0.28 * v[v.length >> 1];
    });
    const q0 = this.fit(marks);
    const m = Timing.clean(marks, this.fT);
    const lost = 1 - m.length / marks.length;
    this.q = lost > 0 && lost < 0.2 ? this.fit(m) : q0;
    const T = this.fT, d = this.fd;
    const own = [];
    for (let i = 1; i < m.length; i++) own.push(m[i].t0 - m[i - 1].t1);
    const F = this.fitSpacing(this.gaps.concat(own), T, d);
    this.fF = F;
    const cg = 2 * T * Math.sqrt(F) - d, wg = 4.75 * F * T - d;
    const out = [];
    let cur = null;
    for (let i = 0; i < m.length; i++) {
      const x = m[i], len = x.t1 - x.t0 - d;
      const el = len > 1.85 * T ? '-' : '.';
      if (!cur) cur = { code: '', g: [], ts: [], t0: x.t0, t1: x.t1, n: 0 };
      cur.code += el; cur.ts.push(x); cur.t1 = x.t1; cur.n++;
      const gap = (i + 1 < m.length ? m[i + 1].t0 : now) - x.t1;
      if (gap > cg) { this.push(out, cur, T, d); out[out.length - 1].sp = gap > wg; cur = null; }
      else cur.g.push(gap);
    }
    // samotná slabá tečka na kraji relace je šum, ne E
    const med = marks.map(x => x.pk).sort((a, b) => a - b)[marks.length >> 1], at = c => marks.find(x => x.t0 === c.t0)?.pk ?? med;
    const weak = c => c && c.n === 1 && at(c) < 0.62 * med;
    if (m.length > 5) {
      while (out.length > 1 && weak(out[out.length - 1]) && out[out.length - 2].sp) out.pop();
      while (out.length > 1 && weak(out[0]) && out[0].sp) out.shift();
    }
    return { chars: out, open: cur };
  }

  push(out, cur, T, d) {
    const c = MORSE[cur.code];
    if (c) { out.push({ c, code: cur.code, sp: false, t0: cur.t0, t1: cur.t1, n: cur.n }); return; }
    // Neznámý znak bývá dvojice slepená příliš krátkou mezerou: rozdělit v té největší.
    let k = -1, big = 1.35 * T - d;
    cur.g.forEach((g, i) => { if (i < cur.code.length - 1 && g > big) { big = g; k = i; } });
    if (k >= 0) {
      const a = cur.code.slice(0, k + 1), b = cur.code.slice(k + 1);
      this.push(out, { code: a, g: cur.g.slice(0, k), ts: cur.ts.slice(0, k + 1), t0: cur.t0, t1: cur.ts[k].t1, n: a.length }, T, d);
      this.push(out, { code: b, g: cur.g.slice(k + 1), ts: cur.ts.slice(k + 1), t0: cur.ts[k + 1].t0, t1: cur.t1, n: b.length }, T, d);
      return;
    }
    out.push({ c: '▯', code: cur.code, sp: false, t0: cur.t0, t1: cur.t1, n: cur.n });
  }

  adopt(w) { // převzít odhad z dokončeného úseku
    this.T = Math.exp(ln(this.T) * (1 - w) + ln(this.fT) * w); this.F = this.fF; this.d = this.fd; this.known = true;
  }
}

/* ---------- FFT a FIR ---------- */

function fftPow(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, h = len >> 1;
    for (let k = 0; k < h; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const xr = re[i + h] * c - im[i + h] * s, xi = re[i + h] * s + im[i + h] * c;
        re[i + h] = re[i] - xr; im[i + h] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
}

/* ---------- celý dekodér ---------- */

const N = 256, HOP = 64, FMIN = 300, FMAX = 1300;

class Decoder {
  constructor(sr) {
    this.D = Math.max(1, Math.round(sr / 8000));
    this.fs = sr / this.D;
    const n = 6 * this.D + 1, fc = 0.33 / this.D;
    this.h = new Float32Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const x = i - (n - 1) / 2;
      const v = (x ? Math.sin(2 * Math.PI * fc * x) / (Math.PI * x) : 2 * fc) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (n + 1)));
      this.h[i] = v; s += v;
    }
    for (let i = 0; i < n; i++) this.h[i] /= s;
    this.dl = new Float32Array(n); this.dp = 0; this.dc = 0;

    this.R = 1 << 16;                       // ~8 s zvuku zpět, aby po nalezení tónu nezmizel začátek
    this.ring = new Float32Array(this.R);
    this.n = 0;                             // počet decimovaných vzorků
    this.win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
    this.k0 = Math.floor(FMIN / this.fs * N); this.k1 = Math.ceil(FMAX / this.fs * N);
    this.m1 = new Float32Array(N / 2); this.m2 = new Float32Array(N / 2);
    this.score = new Float32Array(N / 2); this.mag = new Float32Array(N / 2);
    this.hops = 0;
    this.H = 1024; this.W = N / 2;           // spektra posledních ~8 s
    this.sg = new Float32Array(this.H * this.W);
    this.re = new Float32Array(N); this.im = new Float32Array(N);

    this.f = 0; this.manual = false;        // sledovaný tón v Hz, 0 = hledám
    this.want = 0; this.wantN = 0;
    this.time = new Timing();
    this.done = [];                         // hotové znaky
    this.tail = [];                         // rozpracované, ještě se mohou opravit
    this.open = null;
    this.marks = []; this.committedTo = -1e9;
    this.log = [];                          // značky pro vykreslení pásky
    this.E = 1 << 13;                       // obálka po ~1 ms
    this.env = new Float32Array(this.E); this.nse = new Float32Array(this.E);
    this.M = 128;
    this.bb = Array.from({ length: 6 }, () => new Float32Array(this.M));
    this.reruns = 0; this.redoFrom = null; this.busy = false;
    this.resetChain(0);
    this.version = 0;
  }

  get ms() { return this.n / this.fs * 1000; }

  push(x) {
    const { h, dl, D } = this, L = h.length;
    for (let i = 0; i < x.length; i++) {
      dl[this.dp] = x[i]; this.dp = (this.dp + 1) % L;
      if (++this.dc < D) continue;
      this.dc = 0;
      let s = 0;
      for (let k = 0, p = this.dp; k < L; k++) { s += dl[p] * h[k]; if (++p === L) p = 0; }
      this.ring[this.n & (this.R - 1)] = s; this.n++;
      const r = this.reruns;
      if (this.n % HOP === 0 && this.n >= N) this.hop();
      if (this.f && r === this.reruns) this.chain(this.n - 1);
      if (this.redoFrom !== null) { const t = this.redoFrom; this.redoFrom = null; this.replay(t); }
    }
  }

  /* hledání tónu: klíčovaný tón má velký rozptyl amplitudy a je užší než šum */
  hop() {
    const { re, im, ring, R, win, m1, m2, score, k0, k1 } = this;
    for (let i = 0; i < N; i++) { re[i] = ring[(this.n - N + i) & (R - 1)] * win[i]; im[i] = 0; }
    fftPow(re, im);
    this.hops++;
    const a = Math.max(HOP / this.fs / 1.1, 1 / this.hops);
    const lo = Math.max(1, k0 - 8), hi = Math.min(N / 2 - 1, k1 + 8);
    for (let k = lo; k <= hi; k++) {
      const p = Math.hypot(re[k], im[k]); this.mag[k] = this.sg[(this.n / HOP % this.H) * this.W + k] = p;
      m1[k] += a * (p - m1[k]); m2[k] += a * (p * p - m2[k]);
      score[k] = Math.sqrt(Math.max(0, m2[k] - m1[k] * m1[k]));
    }
    if (this.hops < 12 || this.hops % 2) return;
    const ref = k => {
      let l = 0, r = 0;
      for (let j = 4; j <= 7; j++) { l += score[Math.max(lo, k - j)]; r += score[Math.min(hi, k + j)]; }
      return Math.max(l, r) / 4 + 1e-9;
    };
    let b = -1, bs = 0;
    for (let k = k0; k <= k1; k++) {
      if (score[k] < score[k - 1] || score[k] < score[k + 1] || score[k] < 1e-4) continue;
      const s = score[k];
      if (s > bs && s / ref(k) > 2) { bs = s; b = k; }
    }
    if (b < 0) { this.wantN = Math.max(0, this.wantN - 1); return; }
    const y0 = ln(score[b - 1] + 1e-9), y1 = ln(score[b] + 1e-9), y2 = ln(score[b + 1] + 1e-9);
    const f = (b + clamp(0.5 * (y0 - y2) / (y0 - 2 * y1 + y2 - 1e-9), -0.5, 0.5)) * this.fs / N;
    if (this.manual) return;
    if (this.f && Math.abs(f - this.f) < 45) {      // doladění a pomalý drift
      this.wantN = 0; this.f += (f - this.f) * 0.02; return;
    }
    if (Math.abs(f - this.want) < 25) this.wantN++; else { this.want = f; this.wantN = 1; }
    this.want += (f - this.want) * 0.2;
    if (!this.f) { if (this.wantN >= 8) this.lock(this.want); return; }
    const quiet = this.ms - this.lastMark > 1500;
    const cur = score[Math.round(this.f / this.fs * N)];
    if (quiet ? this.wantN >= 12 : (bs > 2.2 * cur && this.wantN >= 50)) this.lock(this.want);
  }

  lock(f, manual = false) {
    this.endSegment();
    this.f = f; this.manual = manual; this.wantN = 0;
    this.replay();
  }
  unlock() { this.manual = false; this.endSegment(); this.f = 0; this.want = 0; this.wantN = 0; }

  replay(t = -1e9) { // znovu projít poslední vteřiny už na správném tónu nebo se správnou šířkou filtru
    const ms = x => Math.ceil(x * this.fs / 1000);
    const from = Math.max(this.n - this.R + N, 0, ms(this.committedTo + 5), ms(t));
    this.log = this.log.filter(m => m.t1 < from / this.fs * 1000);
    this.resetChain(from); this.reruns++; this.busy = true;
    for (let i = from; i < this.n; i++) this.chain(i);
    this.busy = false;
  }
  rerunFrom(t) { // odložit až za právě zpracovávaný vzorek
    if (this.busy || t * this.fs / 1000 < this.n - this.R + 2 * N) return false;
    this.marks = this.marks.filter(m => m.t1 < t); this.redoFrom = t; return true;
  }

  resetChain(from) {
    this.acc = new Float64Array(6); this.ac = 0; this.e = 0; this.t00 = from / this.fs * 1000;
    this.bb.forEach(b => b.fill(0));
    this.ph = [0, 0, 0];
    this.lo = 0; this.hi = 0; this.sd = 0; this.key = false; this.on = 0; this.pk = 0; this.lastMark = this.lastMark || 0;
    this.setWin();
  }
  setWin() {
    const L = Math.round(clamp(0.8 * this.time.T, 14, 80) / (8000 / this.fs));
    if (this.w && this.w.length === L) return;
    this.w = Float32Array.from({ length: L }, (_, i) => Math.sin(Math.PI * (i + 0.5) / L) ** 2);
    const s = this.w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < L; i++) this.w[i] /= s;
  }

  /* úzký filtr na tónu a dva pomocné vedle něj (měří šum) */
  chain(i) {
    const x = this.ring[i & (this.R - 1)], c = 2 * Math.PI / this.fs, a = this.acc;
    for (let j = 0; j < 3; j++) {
      const p = this.ph[j] += c * (this.f + (j - 1) * 170 * (j === 1 ? 0 : 1));
      if (p > 6.283185307179586) this.ph[j] -= 6.283185307179586;
      a[2 * j] += x * Math.cos(p); a[2 * j + 1] += x * Math.sin(p);
    }
    if (++this.ac < 8) return;
    this.ac = 0;
    const m = this.e & (this.M - 1);
    for (let j = 0; j < 6; j++) { this.bb[j][m] = a[j] / 4; a[j] = 0; }
    const w = this.w, L = w.length, r = [0, 0, 0];
    for (let j = 0; j < 3; j++) {
      let re = 0, im = 0;
      const p = this.bb[2 * j], q = this.bb[2 * j + 1];
      for (let k = 0; k < L; k++) { const z = (m - k) & (this.M - 1); re += p[z] * w[k]; im += q[z] * w[k]; }
      r[j] = Math.sqrt(re * re + im * im);
    }
    this.level(r[1], Math.min(r[0], r[2]));
    this.e++;
  }

  tOf(e) { return this.t00 + e * 8000 / this.fs - this.w.length * 4000 / this.fs; } // střed okna

  /* práh s hysterezí; hrany značky se pak doměří v polovině její vlastní výšky */
  level(v, side) {
    const e = this.e, I = e & (this.E - 1);
    this.env[I] = v;
    if (e < this.w.length) { this.lo = this.sd = Math.max(v, side); this.nse[I] = this.lo; return; }
    this.sd += (side - this.sd) * 0.003;
    if (!this.key) this.lo += (v - this.lo) * (v < this.lo ? 0.02 : 0.005);
    const nf = Math.max(this.lo * 0.9, this.sd * 1.5, 1e-5);
    this.nse[I] = nf;
    if (v > this.hi) this.hi += (v - this.hi) * 0.15;
    else if (!this.key && this.tOf(e) - this.lastMark > 2.5 * this.time.T) this.hi += (nf * 2 - this.hi) * P.dec; // únik: práh klesá za signálem
    const thr = Math.max(P.sq * nf, nf + P.th * (this.hi - nf));
    if (!this.key) {
      if (v > thr * 1.06) { this.key = true; this.on = e; this.pk = v; }
      if (e % 12 === 0) this.tick();
      return;
    }
    if (v > this.pk) this.pk = v;
    const dur = e - this.on;
    if (v < thr * 0.9 || dur > 1500) {
      this.key = false;
      this.hi += (this.pk - this.hi) * 0.4;
      if (dur > 1500) { this.lo = v; this.hi = v; return; }   // nepřerušený tón není CW
      const half = nf + 0.5 * (this.pk - nf), at = k => this.env[k & (this.E - 1)];
      let p = this.on, q = e;
      while (p < q && at(p) < half) p++;
      while (p > this.on - 40 && p > 0 && at(p - 1) >= half) p--;
      while (q > p && at(q) < half) q--;
      const fr = (a, b) => (half - a) / (b - a || 1);
      const t0 = this.tOf(p - 1 + clamp(fr(at(p - 1), at(p)), 0, 1)), t1 = this.tOf(q + clamp(fr(at(q), at(q + 1)), 0, 1));
      this.split(p, q, t0, t1, this.pk / nf);
    }
  }

  // V dozvuku mezera neklesne pod práh, zůstane po ní jen prohlubeň. Tam se značka rozdělí.
  split(p, q, t0, t1, snr) {
    const at = k => this.env[k & (this.E - 1)];
    if (t1 - t0 < 8) return;
    let m = p, pk = 0;
    for (let i = p; i <= q; i++) { pk = Math.max(pk, at(i)); if (i > p + 8 && i < q - 8 && (m === p || at(i) < at(m))) m = i; }
    if (m > p && snr > 8) {
      let l = 0, r = 0;
      for (let i = p; i < m; i++) l = Math.max(l, at(i));
      for (let i = m; i <= q; i++) r = Math.max(r, at(i));
      const top = Math.min(l, r);
      if (at(m) < (P.dip - P.dn / snr) * top) {
        const h = (at(m) + top) / 2; let a = m, b = m;
        while (a > p && at(a) < h) a--;
        while (b < q && at(b) < h) b++;
        this.split(p, a, t0, this.tOf(a), snr); this.split(b, q, this.tOf(b), t1, snr);
        return;
      }
    }
    this.addMark(t0, t1, snr, pk);
  }

  /* ---------- úseky vysílání ---------- */

  // Poměr nejsilnějšího souseda k našemu tónu během značky. Nad 1 patří značka jiné stanici nebo lupnutí.
  purity(t0, t1) {
    const per = HOP / this.fs * 1000, k = Math.round(this.f / this.fs * N), S = new Float32Array(19);
    let a = Math.round((t0 + N / this.fs * 250) / per), b = Math.round((t1 + N / this.fs * 750) / per);
    b = Math.min(b, Math.floor(this.n / HOP)); a = Math.min(a, b);
    for (let h = a; h <= b; h++) for (let j = -9; j <= 9; j++) S[j + 9] += this.sg[((h % this.H + this.H) % this.H) * this.W + clamp(k + j, 1, this.W - 1)];
    let o = 0;
    for (let j = 0; j < 19; j++) if (Math.abs(j - 9) > 2) {
      const q = clamp(k + j - 9, 1, this.W - 1), bg = Math.max(0, this.m1[q] - 1.2 * this.score[q]); // stálý brum odečíst
      o = Math.max(o, S[j] - bg * (b - a + 1));
    }
    return o / (Math.max(S[8], S[9], S[10]) + 1e-12);
  }

  addMark(t0, t1, snr, pk) {
    if (t0 <= this.committedTo) return;
    const pur = this.purity(t0, t1);
    if (pur > 1.05 && !this.manual) return;
    this.marks.push({ t0, t1, snr, pk, pur });
    this.log.push({ t0, t1 }); if (this.log.length > 300) this.log.splice(0, 100);
    this.lastMark = t1;
    this.snr = this.snr ? this.snr + 0.15 * (snr - this.snr) : snr;
    this.redo(t1);
    if (this.changeOver()) return;
    if (this.marks.length % 4 === 0 && this.time.q > -0.9) {
      this.time.adopt(this.marks.length > 10 ? 0.5 : 0.35);
      const was = this.w.length; this.setWin();
      if (!this.again && this.marks.length <= 16 && Math.abs(ln(this.w.length / was)) > 0.15) {
        this.again = true; if (this.rerunFrom(this.marks[0].t0 - 250)) return;
      }
    }
    if (this.marks.length > 60) this.commitOld();
  }

  // Protistanice vysílá jinak rychle: najít pauzu, ve které se rychlost změnila, a začít za ní znovu.
  changeOver() {
    const M = this.marks, n = M.length, tm = this.time;
    if (n < 10 || n % 2 || tm.q > 0.45) return false;
    const g = [];
    for (let i = 5; i <= n - 5; i++) g.push([M[i].t0 - M[i - 1].t1, i]);
    g.sort((a, b) => b[0] - a[0]);
    const save = [tm.fT, tm.fd]; let best = null;
    for (const [gap, i] of g.slice(0, 6)) {
      const qa = tm.fit(M.slice(0, i), true), Ta = tm.fT, qb = tm.fit(M.slice(i), true), Tb = tm.fT;
      const q = (qa * i + qb * (n - i)) / n;
      if (gap > 4 * Math.min(Ta, Tb) && Math.abs(ln(Ta / Tb)) > 0.25 && q > tm.q + 0.3 && (!best || q > best.q)) best = { q, i, Ta, Tb };
    }
    [tm.fT, tm.fd] = save;
    if (!best || best.i > n - 8) return false;
    const right = M.splice(best.i), end = M[M.length - 1].t1;
    tm.T = best.Ta; this.redo(end + 5000); this.endSegment();
    tm.T = best.Tb; tm.gaps = []; this.setWin();
    this.marks = right; this.committedTo = end;
    if (!this.rerunFrom(right[0].t0 - 100)) this.redo(this.lastMark);
    return true;
  }

  redo(now) {
    if (!this.marks.length) { if (this.tail.length) { this.tail = []; this.version++; } return; }
    const r = this.time.decode(this.marks, now);
    this.tail = r.chars; this.open = r.open; this.version++;
  }

  tick() {
    if (!this.marks.length) return;
    const now = this.tOf(this.e), gap = now - this.lastMark, T = this.time.fT || this.time.T;
    if (gap > Math.max(P.end, 14 * T * (this.time.fF || 1))) { this.redo(now); this.endSegment(); return; }
    // překreslit jen když mezera překročí hranici znaku nebo slova
    const st = (gap > 2.05 * T * Math.sqrt(this.time.fF || 1) - this.time.fd) + (gap > 4.8 * T * (this.time.fF || 1) - this.time.fd);
    if (st !== this.st) { this.st = st; if (st) this.redo(now); }
  }

  good() { // je to opravdu CW, nebo náhodné zvuky?
    const n = this.marks.length, q = this.time.q;
    const av = k => this.marks.reduce((s, m) => s + m[k], 0) / (n || 1);
    const pur = this.manual ? 0 : av('pur');
    if (n < 3) return av('snr') > 12 && pur < 0.3;
    if (n < 8) return q > -0.3 && pur < 0.38;
    return q - 4 * Math.max(0, pur - 0.3) > -0.3;
  }

  commitOld() {
    const keep = this.marks[this.marks.length - 30].t0;
    const out = this.tail.filter(c => c.t1 < keep);
    if (!out.length) return;
    const last = out[out.length - 1];
    if (this.good()) this.emit(out);
    this.time.gaps = this.time.gaps.concat(this.innerGaps(m => m.t1 <= last.t1 + 1)).slice(-24);
    this.committedTo = last.t1;
    this.marks = this.marks.filter(m => m.t0 > last.t1);
    this.tail = this.tail.filter(c => c.t0 > last.t1);
  }
  innerGaps(f) {
    const g = [];
    for (let i = 1; i < this.marks.length; i++) if (f(this.marks[i])) g.push(this.marks[i].t0 - this.marks[i - 1].t1);
    return g;
  }

  endSegment() {
    if (this.marks.length) {
      if (this.good()) {
        if (this.tail.length) this.tail[this.tail.length - 1].sp = true;
        this.emit(this.tail);
        if (this.marks.length >= 6) this.time.adopt(0.6);
        this.time.gaps = this.time.gaps.concat(this.innerGaps(() => true)).slice(-24);
      }
      this.committedTo = this.marks[this.marks.length - 1].t1;
    }
    this.marks = []; this.tail = []; this.open = null; this.st = 0; this.again = false; this.version++;
  }
  emit(cs) { for (const c of cs) this.done.push(c); }

  flush() { if (this.marks.length) { this.redo(this.ms + 3000); this.endSegment(); } }
  static text(cs) { return cs.map(c => c.c + (c.sp ? ' ' : '')).join(''); }
  get wpm() { return 1200 / this.time.T; }
}
