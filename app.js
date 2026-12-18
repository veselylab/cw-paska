{
const $ = id => document.getElementById(id), out = $('out'), KEY = 'cw-paska-1';
let lines = [], undo = null, code = false;
try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) { lines = s.lines || []; code = !!s.code; } } catch {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ lines: lines.filter(l => l.cs.length).slice(-300), code })); } catch {} };

let dec = null, ctx = null, stream = null, node = null, src = null, mute = null, plain = false, lock = null, running = false;
let t0wall = 0, lastEnd = -1e9, fresh = true, recent = [], clock = [0, 0], peak = 0, zero = 0, loud = 0;

/* ---------- text ---------- */
const pretty = c => c.replace(/\./g, '·').replace(/-/g, '−');
const asText = cs => code ? cs.map(c => pretty(c.code) + (c.sp ? '  /  ' : ' ')).join('') : Decoder.text(cs);
const utc = t => new Date(t).toISOString().slice(11, 16) + ' UTC';
let seen = -1, els = [], draft = document.createElement('span'); draft.className = 'draft';

function addLine(l) {
  const p = document.createElement('p'), t = document.createElement('time'), s = document.createElement('span');
  t.textContent = utc(l.at); s.textContent = asText(l.cs); p.append(t, s); out.append(p); els.push(s); return s;
}
function renderAll() {
  out.replaceChildren(); els = []; out.classList.toggle('code', code);
  if (!lines.length) out.append($hint);
  lines.forEach(addLine);
  buttons(); out.scrollTop = 1e9;
}
const $hint = $('hint');
function buttons() {
  $('clr').textContent = undo ? 'Vrátit' : 'Smazat';
  $('clr').disabled = !undo && !lines.length; $('cpy').disabled = !lines.length;
  $('mode').textContent = code ? 'Ukázat ABC' : 'Ukázat ·−'; $('mode').setAttribute('aria-pressed', code);
}
function newLine(ms) {
  const l = { at: t0wall + ms, cs: [] }; lines.push(l); $hint.remove(); addLine(l); fresh = false; buttons(); return l;
}
function pump() { // převzít z dekodéru hotové a rozpracované znaky
  if (dec.version === seen && !dec.done.length) return;
  seen = dec.version;
  const near = out.scrollHeight - out.scrollTop - out.clientHeight < 80;
  const got = dec.done.splice(0);
  for (const c of got) {
    if (fresh || c.t0 - lastEnd > 4000 || !lines.length) newLine(c.t0);
    lines[lines.length - 1].cs.push({ c: c.c, code: c.code, sp: c.sp }); lastEnd = c.t1; recent.push(c);
  }
  if (got.length) { els[els.length - 1].textContent = asText(lines[lines.length - 1].cs); recent = recent.slice(-80); save(); }
  const tail = dec.good() ? dec.tail : [];
  if (tail.length) {
    if (fresh || tail[0].t0 - lastEnd > 4000 || !lines.length) newLine(tail[0].t0), lastEnd = tail[0].t0;
    draft.textContent = asText(tail); els[els.length - 1].after(draft);
  } else {
    draft.remove();
    if (lines.length && !lines[lines.length - 1].cs.length) { lines.pop(); els.pop().parentNode.remove(); fresh = true; if (!lines.length) out.append($hint); }
  }
  if (near) out.scrollTop = 1e9;
}

/* ---------- mikrofon ---------- */
const WORKLET = `registerProcessor('tap',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(512);this.i=0}
process(a){const c=a[0][0];if(c)for(let k=0;k<c.length;k++){this.b[this.i++]=c[k];if(this.i===512){this.port.postMessage(this.b.slice());this.i=0}}return true}})`;

function feed(x) {
  if (!running) return;
  let p = 0; for (const v of x) { const a = Math.abs(v); if (a > p) p = a; }
  peak = p; zero = p === 0 ? zero + 1 : 0; loud = p > 0.97 ? 40 : Math.max(0, loud - 1);
  const now = performance.now(); if (now - clock[1] > 1500) t0wall += now - clock[1];   // hodiny po pauze
  dec.push(x); clock = [dec.ms, now];
}
function usePlain() { // záloha, když prohlížeč neumí AudioWorklet
  node?.disconnect(); plain = true; node = ctx.createScriptProcessor(1024, 1, 1);
  node.onaudioprocess = e => feed(e.inputBuffer.getChannelData(0).slice()); src.connect(node); node.connect(mute);
}
function watchdog() { // zvuk se zasekl: hovor, Siri, přepnutí aplikace
  const gap = performance.now() - clock[1];
  if (gap < 2500) return false;
  if (ctx.state !== 'running') { ctx.resume().catch(() => {}); say('Klepni na obrazovku, ať se zvuk rozběhne.'); return true; }
  if (!plain) { usePlain(); clock[1] = performance.now(); return true; }
  stop('Mikrofon se odmlčel. Klepni na Poslouchat.'); return true;
}
async function start() {
  if (!navigator.mediaDevices?.getUserMedia) { say(isSecureContext ? 'Tenhle prohlížeč mikrofon nepustí.' : 'Mikrofon funguje jen na adrese https://.'); return; }
  $('go').disabled = true; say('Čekám na povolení mikrofonu…');
  try {
    // iOS pustí zvuk jen z klepnutí, proto vznikne ještě před čekáním na povolení mikrofonu
    ctx = new (window.AudioContext || window.webkitAudioContext)(); ctx.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 800))]);
    src = ctx.createMediaStreamSource(stream);
    mute = ctx.createGain(); mute.gain.value = 0; mute.connect(ctx.destination); plain = false;
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
      node = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 1, numberOfOutputs: 1 }); node.port.onmessage = e => feed(e.data);
    } catch { usePlain(); }
    dec = new Decoder(ctx.sampleRate); t0wall = Date.now(); lastEnd = -1e9; fresh = true; recent = []; seen = -1; zero = loud = 0; clock = [0, performance.now()];
    if (!plain) { src.connect(node); node.connect(mute); }
    stream.getAudioTracks()[0].onended = () => stop('Mikrofon převzala jiná aplikace. Klepni na Poslouchat.');
    const own = ctx; own.onstatechange = () => { if (running && own === ctx && own.state !== 'running' && !document.hidden) own.resume().catch(() => {}); };
    running = true; $('go').textContent = 'Zastavit'; $('go').classList.add('on'); awake();
  } catch (e) {
    release();
    say(e.name === 'NotAllowedError' ? (/CriOS/.test(navigator.userAgent) ? 'Mikrofon je zakázaný. Povol ho v Nastavení iPhonu u aplikace Chrome a stránku obnov.' : 'Mikrofon je zakázaný. Povol ho v nastavení téhle stránky a obnov ji.') : e.name === 'NotFoundError' ? 'Žádný mikrofon jsem nenašel.' : 'Mikrofon se nespustil: ' + e.message);
  }
  $('go').disabled = false;
}
function release() { stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); ctx?.close().catch(() => {}); stream = ctx = node = src = null; lock?.release().catch(() => {}); lock = null; }
function stop(why) {
  if (!running) return;
  dec.flush(); pump(); running = false; release(); $('go').textContent = 'Poslouchat'; $('go').classList.remove('on'); $('auto').hidden = true;
  say(why || 'Mikrofon je vypnutý.');
}
async function awake() { try { lock = await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (!document.hidden && running) { ctx.resume().catch(() => {}); awake(); } });
for (const t of ['touchend', 'click']) document.addEventListener(t, () => { if (running && ctx.state !== 'running') ctx.resume().catch(() => {}); });
const say = t => { if ($('msg').textContent !== t) $('msg').textContent = t; };

/* ---------- páska a spektrum ---------- */
const fit = c => { const r = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); } const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h); return [g, w, h]; };
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const DEMO = (() => { let t = 0; const ms = [], cs = []; for (const ch of ['-.-.', '--.-']) { const a = t; for (const e of ch) { const l = e === '-' ? 210 : 70; ms.push({ t0: t, t1: t + l }); t += l + 70; } cs.push({ c: MORSE[ch], t0: a, t1: t - 70 }); t += 140; } return { ms, cs, end: t }; })();

function drawTape() {
  const [g, w, h] = fit($('tape')), ink = getComputedStyle($('tape')).color, K = 0.105, y = h * 0.4, b = h > 90 ? 17 : 13;
  let now, marks, chars, live = null;
  if (dec) {
    now = (running ? clock[0] + Math.min(200, performance.now() - clock[1]) : dec.ms) - 90; if (calm.matches) now = Math.floor(now / 300) * 300;
    marks = dec.log; chars = recent.concat(running && dec.good() ? dec.tail : []);
    if (running && dec.key) live = dec.tOf(dec.on);
  } else { now = DEMO.end + 60; marks = DEMO.ms; chars = DEMO.cs; }
  const px = w - 26, X = t => px - (now - t) * K;
  g.fillStyle = ink; g.globalAlpha = 0.28;
  for (let s = Math.floor(now / 500); X(s * 500) > -5; s--) g.fillRect(X(s * 500), h - (s % 2 ? 5 : 9), 1, 9);
  g.globalAlpha = dec ? 1 : 0.4;
  const blot = (a, z) => { const l = Math.max(3, z - a); g.beginPath(); g.roundRect(a, y - b / 2, l, b, Math.min(l / 2, 5)); g.fill(); };
  for (let i = marks.length - 1; i >= 0; i--) { const z = X(marks[i].t1); if (z < -20) break; blot(X(marks[i].t0), z); }
  if (live !== null) blot(X(live), px);
  g.font = '700 ' + (h > 90 ? 22 : 18) + 'px "DIN Alternate","Avenir Next",system-ui,sans-serif'; g.textAlign = 'center';
  for (const c of chars) { const x = (X(c.t0) + X(c.t1)) / 2; if (x > -30) g.fillText(c.c.replace(/[<>]/g, ''), x, y + b / 2 + (h > 90 ? 33 : 24)); }
  g.globalAlpha = 1; g.fillStyle = live !== null ? '#d5281b' : ink;           // pero
  g.beginPath(); g.moveTo(px + 2, y); g.lineTo(px + 15, y - 9); g.lineTo(w + 2, y - 9); g.lineTo(w + 2, y + 9); g.lineTo(px + 15, y + 9); g.fill();
}
const F0 = 300, F1 = 1300; let top = 1e-3;
function drawSpec() {
  const c = $('spec'), [g, w, h] = fit(c); if (!w) return;
  const st = getComputedStyle(document.body), dim = getComputedStyle(c).color, pad = 20, W = w - 2 * pad, fx = f => pad + (f - F0) / (F1 - F0) * W;
  g.fillStyle = dim; g.font = '500 13px "Avenir Next",system-ui,sans-serif'; g.textAlign = 'center';
  for (const f of [400, 600, 800, 1000, 1200]) g.fillText(f, fx(f), h - 3);
  const base = h - 19; g.fillRect(pad, base, W, 1);
  if (dec && running) {
    const bin = dec.fs / N; let m = 1e-4;
    for (let k = dec.k0; k <= dec.k1; k++) m = Math.max(m, dec.m1[k]);
    top += (m - top) * (m > top ? 0.3 : 0.02);
    g.beginPath(); g.moveTo(pad, base);
    for (let k = dec.k0; k <= dec.k1; k++) g.lineTo(Math.min(w - pad, Math.max(pad, fx(k * bin))), base - Math.min(1, Math.sqrt(dec.m1[k] / top)) * (base - 4) * 0.95);
    g.lineTo(w - pad, base); g.globalAlpha = 0.45; g.fill(); g.globalAlpha = 1;
    if (dec.f) { g.fillStyle = st.getPropertyValue('--hot') && getComputedStyle($('auto')).color; g.fillRect(fx(dec.f) - 1.5, 2, 3, base - 2); }
  }
}
function pickTone(f) { if (!running) return; f = Math.min(F1, Math.max(F0, f)); dec.lock(f, true); }
$('spec').addEventListener('pointerdown', e => {
  if (!running) return;
  const r = $('spec').getBoundingClientRect(), bin = dec.fs / N, k = Math.round((F0 + (e.clientX - r.left - 20) / (r.width - 40) * (F1 - F0)) / bin);
  let b = k; for (let i = k - 2; i <= k + 2; i++) if (dec.score[i] > dec.score[b]) b = i;
  if (dec.score[b] < 1.5 * dec.score[k] && b !== k) b = k;
  const a = dec.score[b - 1], m = dec.score[b], z = dec.score[b + 1];
  pickTone((b + (a + z < 2 * m ? 0.5 * (a - z) / (a - 2 * m + z) : 0)) * bin);
});
$('spec').addEventListener('keydown', e => { const s = { ArrowLeft: -10, ArrowRight: 10 }[e.key]; if (s && running) { e.preventDefault(); pickTone((dec.f || 600) + s); } });
$('auto').onclick = () => { dec?.unlock(); };

let tick = 0;
function frame() {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  if (running) pump();
  drawTape();
  if (tick++ % 3) return;
  drawSpec();
  if (!running || watchdog()) return;
  const heard = dec.marks.length > 2 && dec.good();
  $('hz').textContent = dec.f ? Math.round(dec.f) : '–'; $('spec').setAttribute('aria-valuenow', Math.round(dec.f));
  if (tick % 12 === 1) { $('wpm').textContent = dec.time.known ? Math.round(dec.wpm) : '–'; $('db').textContent = dec.f && dec.snr ? Math.round(20 * Math.log10(dec.snr)) : '–'; }
  $('auto').hidden = !dec.manual;
  say(zero > 200 ? 'Z mikrofonu nejde žádný zvuk.' : loud ? 'Moc nahlas, zeslab rádio.' : dec.manual ? 'Držím zvolený tón.' : heard ? 'Čtu.' : 'Poslouchám, hledám tón.');
}

/* ---------- tlačítka ---------- */
$('go').onclick = () => running ? stop() : start();
let ut = 0;
$('clr').onclick = () => {
  clearTimeout(ut);
  if (undo) { lines = undo.concat(lines); undo = null; } else { undo = lines; lines = []; ut = setTimeout(() => { undo = null; buttons(); }, 6000); }
  fresh = true; save(); renderAll();
};
$('mode').onclick = () => { code = !code; save(); renderAll(); };
$('cpy').onclick = async () => {
  const live = running && dec.good() ? dec.tail : [];
  const s = lines.map((l, i) => [l.at, i === lines.length - 1 ? l.cs.concat(live) : l.cs]).filter(x => x[1].length).map(([t, cs]) => utc(t) + '  ' + asText(cs).replace(/[\s/]+$/, '')).join('\n'); let ok = true;
  try { await navigator.clipboard.writeText(s); } catch { ok = false; }
  $('cpy').textContent = ok ? 'Zkopírováno' : 'Nešlo to'; setTimeout(() => $('cpy').textContent = 'Kopírovat', 1500);
};
renderAll(); frame();
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}
