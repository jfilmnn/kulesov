'use strict';
/* =====================================================================
   Kuleshov · Shortform Structure Studio
   - 모든 분석은 브라우저 안에서 실행됩니다 (영상 업로드 없음)
   - 1) 컷 경계 검출  2) 자막 색상 추천  3) 촬영 샷 리스트
   ===================================================================== */

const $ = id => document.getElementById(id);
const vid = $('vid');
const sampler = document.createElement('canvas');
sampler.width = 96; sampler.height = 54;
const sctx = sampler.getContext('2d', { willReadFrequently: true });

const S = {
  step: 1, ready: false, isSample: false, filename: '', url: null,
  dur: 0, total: 0, w: 0, h: 0,
  bounds: [], history: [], sel: -1,
  thumbs: {}, shots: [],
  motion: { first3: 0, rest: 0 },
  cap: [], capT: [], hue: new Array(36).fill(0),
  colors: null, chosen: null, baseCv: null
};
const SHOT_TYPES = ['와이드', '미디엄', '디테일', '무빙', '인물'];
const ROLE_TYPES = ['후킹', '전개', '강조', '마무리'];
const f1 = x => x.toFixed(1);

/* ---------------------------------------------------------------------
   공통 UI
--------------------------------------------------------------------- */
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
}
function setStatus(m) { $('status').textContent = m; }
function setTop(m, ok) { const t = $('tstatus'); t.textContent = m; t.classList.toggle('ok', !!ok); }
const HINTS = {
  1: '영상을 열거나 예시를 불러오세요.',
  2: '타임라인 클릭 = 컷 추가 · Ctrl/⌘+Z 되돌리기',
  3: '촬영하면서 체크하세요.',
  4: '카드를 눌러 적용 · HEX를 눌러 복사'
};
function goStep(n) {
  if (n > 1 && !S.ready) { toast('먼저 영상이나 예시를 불러오세요.'); return; }
  S.step = n;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v' + n));
  document.querySelectorAll('.tools button').forEach(b => b.classList.toggle('on', +b.dataset.step === n));
  $('optHint').textContent = HINTS[n];
  if (n === 2) mountVideo($('v2video'));
  if (n === 1) mountVideo($('v1video'));
  if (n === 4) renderColorStep();
  $('v' + n).scrollIntoView({ block: 'start' });
}
function unlockSteps() {
  document.querySelectorAll('.tools button').forEach(b => b.classList.remove('lock'));
}
document.querySelectorAll('.tools button').forEach(b => b.onclick = () => goStep(+b.dataset.step));
document.addEventListener('keydown', e => {
  const tag = (e.target.tagName || '').toLowerCase();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && tag !== 'input') { e.preventDefault(); undo(); }
});
function mountVideo(host) {
  if (S.isSample) { host.innerHTML = '<div class="empty">예시에는 영상이 없어요.</div>'; return; }
  if (!S.url) return;
  if (host.id === 'v1video') host.classList.add('on');
  if (vid.parentNode !== host) { host.innerHTML = ''; host.appendChild(vid); }
  vid.style.display = 'block';
}

/* ---------------------------------------------------------------------
   영상 불러오기
--------------------------------------------------------------------- */
const drop = $('drop'), fileIn = $('file');
drop.onclick = () => fileIn.click();
$('bOpen').onclick = $('mOpen').onclick = () => fileIn.click();
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
fileIn.onchange = () => { if (fileIn.files[0]) loadFile(fileIn.files[0]); };

/* 영상 seek는 한 번에 하나씩 (큐) */
let lock = Promise.resolve();
function seekTo(t) {
  lock = lock.then(() => new Promise(res => {
    let done = false;
    const fin = () => { if (done) return; done = true; vid.removeEventListener('seeked', fin); res(); };
    vid.addEventListener('seeked', fin); setTimeout(fin, 2500);
    vid.currentTime = Math.min(Math.max(0, t), Math.max(0, vid.duration - 0.02));
  }));
  return lock;
}

async function loadFile(f) {
  S.ready = false; S.isSample = false; S.filename = f.name;
  S.thumbs = {}; S.shots = []; S.history = []; S.colors = null; S.chosen = null; S.sel = -1;
  if (S.url) URL.revokeObjectURL(S.url);
  S.url = URL.createObjectURL(f);
  mountVideo($('v1video'));
  vid.src = S.url;
  setStatus('읽는 중…'); setTop('읽는 중');
  try {
    await new Promise((res, rej) => {
      vid.onloadedmetadata = res;
      vid.onerror = () => rej(new Error('열 수 없는 형식이에요. MP4(H.264)로 바꿔 주세요.'));
    });
  } catch (e) { setStatus(e.message); setTop('오류'); return; }
  S.dur = vid.duration; S.w = vid.videoWidth; S.h = vid.videoHeight;
  try { await analyze(); } catch (e) { setStatus('오류: ' + e.message); setTop('오류'); }
}

/* ---------------------------------------------------------------------
   색 계산 유틸
--------------------------------------------------------------------- */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0); else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = t => { t = (t + 1) % 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < .5) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(v => Math.round(v * 255));
}
const toHex = rgb => '#' + rgb.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase();
function fromHex(h) {
  h = h.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16));
}
function relLum(rgb) {
  const [r, g, b] = rgb.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) { const l1 = relLum(a), l2 = relLum(b), hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + .05) / (lo + .05); }
function hueName(h) {
  if (h < 20 || h >= 340) return '빨강'; if (h < 45) return '주황'; if (h < 70) return '노랑';
  if (h < 160) return '초록'; if (h < 200) return '청록'; if (h < 260) return '파랑'; if (h < 300) return '보라'; return '분홍';
}
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };

/* ---------------------------------------------------------------------
   분석: 컷 경계 + 자막 영역 색 + 주된 색조 + 움직임
--------------------------------------------------------------------- */
async function analyze() {
  const total = Math.min(S.dur, 90); S.total = +total.toFixed(2);
  const n = Math.min(450, Math.ceil(total / 0.1)), step = total / n;
  const d = [0], t = [0]; let prev = null;
  S.cap = []; S.capT = []; S.hue = new Array(36).fill(0);
  $('prog').style.display = 'block';
  for (let i = 0; i <= n; i++) {
    await seekTo(i * step);
    sctx.drawImage(vid, 0, 0, 96, 54);
    const px = sctx.getImageData(0, 0, 96, 54).data;
    if (prev) {
      let s = 0;
      for (let k = 0; k < px.length; k += 4) s += Math.abs(px[k] - prev[k]) + Math.abs(px[k + 1] - prev[k + 1]) + Math.abs(px[k + 2] - prev[k + 2]);
      d[i] = s / (px.length / 4) / 3; t[i] = i * step;
    }
    prev = px;
    /* 자막이 들어갈 영역(화면 아래쪽 60~86%)의 평균 색 */
    let r = 0, g = 0, b = 0, c = 0;
    for (let y = 32; y < 47; y++) for (let x = 0; x < 96; x++) { const o = (y * 96 + x) * 4; r += px[o]; g += px[o + 1]; b += px[o + 2]; c++; }
    S.cap.push([r / c, g / c, b / c]); S.capT.push(i * step);
    /* 화면 전체의 주된 색조 (채도 있는 픽셀만) */
    for (let k = 0; k < px.length; k += 8) {
      const [h, s, l] = rgbToHsl(px[k], px[k + 1], px[k + 2]);
      if (s > .25 && l > .15 && l < .9) S.hue[Math.floor(h / 10) % 36] += s;
    }
    if (i % 5 === 0) { $('prog').firstElementChild.style.width = (i / n * 100) + '%'; setStatus(`분석 중… ${Math.round(i / n * 100)}%`); }
  }
  /* 컷 후보: 주변보다 갑자기 크게 달라지는 지점 */
  const cuts = [];
  for (let i = 1; i < d.length; i++) {
    let m = 0, c = 0;
    for (let j = Math.max(1, i - 4); j <= Math.min(d.length - 1, i + 4); j++) if (j !== i) { m += d[j]; c++; }
    m = c ? m / c : 0;
    if (d[i] >= 18 && d[i] > 2.2 * m) cuts.push({ t: t[i], d: d[i] });
  }
  const kept = [];
  for (const c of cuts) {
    const last = kept[kept.length - 1];
    if (last && c.t - last.t < 0.35) { if (c.d > last.d) kept[kept.length - 1] = c; } else kept.push(c);
  }
  S.bounds = [0, ...kept.map(c => +c.t.toFixed(2)), S.total];
  /* 움직임: 컷 순간(스파이크)을 제외하려고 중앙값 사용 */
  const a3 = [], rest = [];
  for (let i = 1; i < d.length; i++) (t[i] < 3 ? a3 : rest).push(d[i]);
  S.motion = { first3: median(a3), rest: median(rest) };
  $('prog').style.display = 'none';
  await seekTo(0);
  S.ready = true; unlockSteps();
  setStatus(`컷 ${kept.length}개 찾음 · 틀리면 2단계에서 고치세요.`);
  setTop('분석 완료', true);
  onStructureChanged(true);
  goStep(2);
}

/* ---------------------------------------------------------------------
   예시 구조 (영상 없이 체험)
--------------------------------------------------------------------- */
function loadSample() {
  S.isSample = true; S.ready = true; S.filename = '예시 구조';
  S.thumbs = {}; S.shots = []; S.history = []; S.sel = -1; S.chosen = null;
  S.dur = S.total = 15; S.w = 1080; S.h = 1920;
  S.bounds = [0, 1.2, 2.6, 3.4, 5.5, 6.1, 8.7, 9.8, 11.2, 12, 13.4, 15];
  S.motion = { first3: 9, rest: 6.5 };
  S.cap = []; S.capT = [];
  for (let i = 0; i < 30; i++) S.cap.push([40 + (i % 5) * 6, 70 + (i % 7) * 5, 100 + (i % 4) * 8]);
  S.hue = new Array(36).fill(0); S.hue[20] = 30; S.hue[21] = 40; S.hue[22] = 25; S.hue[5] = 6;
  S.colors = null;
  unlockSteps(); setTop('예시 구조', true); setStatus('예시를 불러왔어요.');
  onStructureChanged(true);
  goStep(2);
}
$('bSample').onclick = $('mSample').onclick = loadSample;

/* ---------------------------------------------------------------------
   컷 구조 편집 (추가 / 합치기 / 되돌리기)
--------------------------------------------------------------------- */
function cutsList() { const b = S.bounds, o = []; for (let i = 0; i < b.length - 1; i++) o.push({ i, s: b[i], e: b[i + 1], len: b[i + 1] - b[i] }); return o; }
function pushHist() { S.history.push(JSON.stringify(S.bounds)); if (S.history.length > 50) S.history.shift(); $('undo').disabled = false; }
function undo() {
  if (!S.history.length) return;
  S.bounds = JSON.parse(S.history.pop()); $('undo').disabled = !S.history.length;
  S.sel = -1; onStructureChanged(false); toast('되돌림');
}
$('undo').onclick = undo;
function addCut(t) {
  t = +t.toFixed(2); const b = S.bounds;
  if (t <= 0.2 || t >= b[b.length - 1] - 0.2 || b.some(x => Math.abs(x - t) < 0.2)) return;
  pushHist(); b.push(t); b.sort((x, y) => x - y); onStructureChanged(false);
}
function mergeCut(i) { pushHist(); S.bounds.splice(i, 1); S.sel = -1; onStructureChanged(false); }
$('tl').addEventListener('click', e => {
  const r = $('tl').getBoundingClientRect();
  addCut((e.clientX - r.left) / r.width * S.bounds[S.bounds.length - 1]);
});
$('addNow').onclick = () => {
  if (S.isSample) { toast('예시에서는 타임라인을 눌러 추가하세요.'); return; }
  addCut(vid.currentTime);
};
vid.addEventListener('timeupdate', () => {
  if (!S.ready || !S.total) return;
  $('playhead').style.left = Math.min(100, vid.currentTime / S.total * 100) + '%';
});

function onStructureChanged(first) {
  renderProps(); renderStructure(); renderLayers();
  if (S.step === 4) renderColorStep();
}

function renderProps() {
  const cs = cutsList(), avg = cs.reduce((a, c) => a + c.len, 0) / cs.length;
  const asp = S.w && S.h ? (S.h > S.w ? '세로' : S.h < S.w ? '가로' : '정사각') : '-';
  const rhythm = avg < 1.5 ? '빠른 편' : avg < 3 ? '보통' : '느린 편';
  $('props').innerHTML = `<dl class="kv">
    <dt>파일</dt><dd>${S.filename.replace(/</g, '&lt;')}</dd>
    <dt>길이</dt><dd>${f1(S.dur)}초${S.dur > 90 ? ' (앞 90초 분석)' : ''}</dd>
    <dt>해상도</dt><dd>${S.w} × ${S.h} (${asp})</dd>
    <dt>컷</dt><dd>${cs.length}개</dd>
    <dt>리듬</dt><dd>${rhythm}</dd></dl>`;
}

function renderStructure() {
  const cs = cutsList(), total = S.bounds[S.bounds.length - 1];
  const lens = cs.map(c => c.len), avg = lens.reduce((a, b) => a + b, 0) / lens.length;
  const first3 = S.bounds.filter(x => x > 0 && x < 3).length;
  $('stats').innerHTML = [['컷 개수', cs.length, '개'], ['평균 컷 길이', f1(avg), '초'], ['가장 긴 컷', f1(Math.max(...lens)), '초'], ['첫 3초 전환', first3, '회']]
    .map(([a, b, u]) => `<div class="stc"><small>${a}</small><b>${b}<em>${u}</em></b></div>`).join('');
  $('rhythm').textContent = `평균 컷 ${f1(avg)}초 → ${avg < 1.5 ? '빠른 편' : avg < 3 ? '보통' : '느린 편'} (참고용 기준)`;
  $('tlSegs').innerHTML = cs.map(c => `<div class="seg ${c.i === S.sel ? 'sel' : ''}" style="left:${c.s / total * 100}%;width:${c.len / total * 100}%" title="컷 ${c.i + 1}: ${f1(c.s)}–${f1(c.e)}초">${c.len / total > 0.045 ? c.i + 1 : ''}</div>`).join('');
  const tk = [], st = total > 40 ? 10 : total > 20 ? 5 : 2;
  for (let x = 0; x <= total + 0.01; x += st) tk.push(x);
  $('axis').innerHTML = tk.map(x => `<span style="left:${x / total * 100}%">${x}s</span>`).join('');
  /* 첫 3초 진단 */
  const m = S.motion, ratioM = m.rest > 0 ? m.first3 / m.rest : 1;
  const verdict = ratioM > 1.3 ? '<b>움직임이 큰 편</b> · 시선을 끄는 시작'
    
    : ratioM >= 0.8 ? '전체와 <b>비슷한 움직임</b>' : '<b>조용하게 시작</b>';
  $('diag').innerHTML = `<b>첫 3초</b> · 전환 ${first3}회 · 움직임 ${m.first3.toFixed(1)} (이후 ${m.rest.toFixed(1)}) — ${verdict}<br><span class="mute">참고용 수치예요. 좋고 나쁨을 판정하지 않아요.</span>`;
}

/* ---------- 레이어(컷 목록) ---------- */
function renderLayers() {
  const cs = cutsList();
  $('layers').innerHTML = cs.map(c => `<div class="lay ${c.i === S.sel ? 'sel' : ''}" data-i="${c.i}">
    <div class="th" id="th${c.i}">${S.isSample ? c.i + 1 : ''}</div>
    <div><b>컷 ${String(c.i + 1).padStart(2, '0')}</b><small>${f1(c.s)}–${f1(c.e)}s · ${f1(c.len)}초</small></div>
    ${c.i > 0 ? `<button data-merge="${c.i}" title="앞 컷과 합치기">합치기</button>` : '<span></span>'}</div>`).join('');
  document.querySelectorAll('[data-merge]').forEach(b => b.onclick = e => { e.stopPropagation(); mergeCut(+b.dataset.merge); });
  document.querySelectorAll('.lay').forEach(el => el.onclick = () => {
    S.sel = +el.dataset.i; const c = cutsList()[S.sel];
    if (!S.isSample) seekTo(c.s + 0.05);
    renderStructure();
    document.querySelectorAll('.lay').forEach(x => x.classList.toggle('sel', +x.dataset.i === S.sel));
  });
  if (!S.isSample) cs.slice(0, 60).forEach(thumb);
}
function thumb(c) {
  const key = c.s.toFixed(2);
  const put = u => { const el = $('th' + c.i); if (el) el.innerHTML = `<img src="${u}" alt="">`; };
  if (S.thumbs[key]) { put(S.thumbs[key]); return; }
  const tc = document.createElement('canvas'); tc.width = 320; tc.height = 180;
  lock = lock.then(() => new Promise(res => {
    let done = false;
    const fin = () => {
      if (done) return; done = true; vid.removeEventListener('seeked', fin);
      try { tc.getContext('2d').drawImage(vid, 0, 0, 320, 180); const u = tc.toDataURL('image/jpeg', .7); S.thumbs[key] = u; put(u); } catch (e) { }
      res();
    };
    vid.addEventListener('seeked', fin); setTimeout(fin, 2500);
    vid.currentTime = Math.min(c.s + Math.min(0.25, c.len / 2), vid.duration - 0.02);
  }));
}

/* ---------------------------------------------------------------------
   4단계: 자막 색상 추천
--------------------------------------------------------------------- */
/* 자막 팔레트 16종 (글자색 + 외곽선 또는 박스) */
const PALETTES = [
  { name: '필름 화이트', tag: '시네마틱', text: '#FFFFFF', stroke: '#000000' },
  { name: '웜 크림', tag: '시네마틱', text: '#FFF4D6', stroke: '#3B2A1A' },
  { name: '쿨 아이스', tag: '시네마틱', text: '#E8F3FF', stroke: '#0B2540' },
  { name: '골든 아워', tag: '시네마틱', text: '#FFD27A', stroke: '#4A2C0A' },
  { name: '피치 핑크', tag: '감성', text: '#FFE3E8', stroke: '#8E3B5A' },
  { name: '라벤더', tag: '감성', text: '#F1E8FF', stroke: '#5B3F8C' },
  { name: '민트 크림', tag: '감성', text: '#E8FFF4', stroke: '#1F6B53' },
  { name: '밀크 브라운', tag: '감성', text: '#FFFFFF', box: '#6B4F3A', alpha: 0.85 },
  { name: '옐로 펀치', tag: '임팩트', text: '#FFE600', stroke: '#000000' },
  { name: '네온 라임', tag: '임팩트', text: '#C6FF00', stroke: '#1A1A1A' },
  { name: '핫 핑크', tag: '임팩트', text: '#FF3D8B', stroke: '#FFFFFF' },
  { name: '레드 포인트', tag: '임팩트', text: '#FFFFFF', stroke: '#E5252A' },
  { name: '블랙 박스', tag: '클린', text: '#FFFFFF', box: '#000000', alpha: 0.7 },
  { name: '화이트 박스', tag: '클린', text: '#1A1A1A', box: '#FFFFFF', alpha: 0.88 },
  { name: '옐로 박스', tag: '클린', text: '#1A1A1A', box: '#FFE14D', alpha: 0.95 },
  { name: '그린 박스', tag: '클린', text: '#FFFFFF', box: '#1E7A3E', alpha: 0.9 }
];
const TAGS = ['전체', '시네마틱', '감성', '임팩트', '클린'];
let curTag = '전체';

function dominantHue() {
  const h = S.hue, sm = h.map((_, i) => h[(i + 35) % 36] + h[i] + h[(i + 1) % 36]);
  if (h.reduce((a, b) => a + b, 0) < 20) return null;
  let bi = 0; sm.forEach((v, i) => { if (v > sm[bi]) bi = i; });
  return bi * 10 + 5;
}
function evalColor(textRGB) {
  const caps = S.cap; if (!caps.length) return { avg: 0, ok: 0 };
  let sum = 0, ok = 0;
  caps.forEach(c => { const r = ratio(textRGB, c); sum += r; if (r >= 3) ok++; });
  return { avg: sum / caps.length, ok: Math.round(ok / caps.length * 100) };
}
const rgba = (hex, a) => { const c = fromHex(hex); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };

/* 점수 = 글자·배경 대비 + 영상 색과의 대비 + 색 어울림 (0~100) */
function paletteScore(p, avg, hue) {
  const t = fromHex(p.text), back = fromHex(p.box || p.stroke);
  const own = Math.min(ratio(t, back), 12);
  const fr = p.box ? Math.min(ratio(back, avg), 12) : Math.min(Math.max(ratio(t, avg), ratio(back, avg)), 12);
  let raw = p.box ? own * 0.7 + fr * 0.3 : own * 0.4 + fr * 0.6, bonus = 0;
  const sat = [t, back].map(c => rgbToHsl(c[0], c[1], c[2]));
  if (sat.every(c => c[1] < 0.2)) bonus = 0.6;
  else if (hue !== null) {
    for (const [h, sa] of sat) {
      if (sa < 0.25) continue;
      const dd = Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
      if (dd < 35 || Math.abs(dd - 180) < 35) { bonus = 1.5; break; }
    }
  }
  return Math.max(0, Math.min(100, Math.round((raw + bonus) / 13.5 * 100)));
}
function sampleStyle(p) {
  return p.box
    ? `color:${p.text};background:${rgba(p.box, p.alpha)};padding:2px 8px;border-radius:4px`
    : `color:${p.text};text-shadow:-1.5px -1.5px 0 ${p.stroke},1.5px -1.5px 0 ${p.stroke},-1.5px 1.5px 0 ${p.stroke},1.5px 1.5px 0 ${p.stroke}`;
}
function cardHtml(p, bg, big) {
  const second = p.box ? ['박스', p.box] : ['외곽선', p.stroke];
  return `<div class="${big ? 'pc' : 'gc'} ${S.chosen && S.chosen.name === p.name ? 'sel' : ''}" data-n="${p.name}">
    <div class="sw" style="background:${bg}"><span style="${sampleStyle(p)}">Aa</span></div>
    <div class="inf"><h4>${p.name}<em>${p.tag}</em></h4>
      <div class="hexs"><button data-copy="${p.text}">${p.text}</button><button data-copy="${second[1]}">${second[1]}</button></div>
      <small>글자 · ${second[0]}</small></div>
    <div class="score"><b>${p.score}</b>점</div></div>`;
}

async function renderColorStep() {
  if (!S.cap.length) return;
  const n = S.cap.length;
  const avg = [0, 1, 2].map(i => S.cap.reduce((a, c) => a + c[i], 0) / n);
  const hue = dominantHue();
  PALETTES.forEach(p => p.score = paletteScore(p, avg, hue));
  let pIdx = 0;
  if (!S.isSample) {
    const lums = S.cap.map(c => relLum(c)), med = median(lums); let bd = 1e9;
    lums.forEach((l, i) => { const dd = Math.abs(l - med); if (dd < bd) { bd = dd; pIdx = i; } });
  }
  S.colors = { avg, hue, previewT: S.capT[pIdx] || 0 };
  const ranked = [...PALETTES].sort((a, b) => b.score - a.score);
  if (!S.chosen) S.chosen = { ...ranked[0] };
  S.avgHex = toHex(avg.map(Math.round)); S.ranked = ranked;
  renderPalettes();
  await preparePreviewBase();
  drawPreview();
  $('pvNote').textContent = S.isSample ? '예시 배경' : `대표 프레임 ${f1(S.colors.previewT)}초`;
  updateCustom();
}
function renderPalettes() {
  const ranked = S.ranked, bg = S.avgHex;
  const top = [], seen = new Set();
  ranked.forEach(p => { if (top.length < 3 && !seen.has(p.tag)) { top.push(p); seen.add(p.tag); } });
  $('topList').innerHTML = top.map(p => cardHtml(p, bg, true)).join('');
  $('tabs').innerHTML = TAGS.map(t => `<button class="${t === curTag ? 'on' : ''}" data-t="${t}">${t}</button>`).join('');
  $('gallery').innerHTML = ranked.filter(p => curTag === '전체' || p.tag === curTag).map(p => cardHtml(p, bg, false)).join('');
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { curTag = b.dataset.t; renderPalettes(); });
  document.querySelectorAll('.pc,.gc').forEach(el => el.onclick = () => {
    S.chosen = { ...PALETTES.find(x => x.name === el.dataset.n) };
    document.querySelectorAll('.pc,.gc').forEach(x => x.classList.toggle('sel', x.dataset.n === el.dataset.n));
    drawPreview();
  });
  document.querySelectorAll('[data-copy]').forEach(b => b.onclick = e => { e.stopPropagation(); copyText(b.dataset.copy); toast(b.dataset.copy + ' 복사됨'); });
}

async function preparePreviewBase() {
  const bc = document.createElement('canvas'); bc.width = 540; bc.height = 960;
  const x = bc.getContext('2d');
  if (S.isSample || !S.url) {
    const g = x.createLinearGradient(0, 0, 0, 960);
    g.addColorStop(0, '#6E97B5'); g.addColorStop(.6, '#38566E'); g.addColorStop(1, '#22384A');
    x.fillStyle = g; x.fillRect(0, 0, 540, 960);
  } else {
    await seekTo(S.colors.previewT);
    const vw = vid.videoWidth, vh = vid.videoHeight, sc = Math.max(540 / vw, 960 / vh);
    x.drawImage(vid, (540 - vw * sc) / 2, (960 - vh * sc) / 2, vw * sc, vh * sc);
  }
  S.baseCv = bc;
}
function drawPreview() {
  const cv = $('pv'), x = cv.getContext('2d');
  if (!S.baseCv || !S.chosen) return;
  x.drawImage(S.baseCv, 0, 0);
  const p = S.chosen, text = $('capText').value || ' ';
  x.font = '800 44px "Pretendard","Malgun Gothic","Apple SD Gothic Neo",sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
  const lines = []; let line = '';
  for (const ch of text) { if (x.measureText(line + ch).width > 440 && line) { lines.push(line); line = ch; } else line += ch; }
  lines.push(line);
  lines.forEach((l, i) => {
    const y = 700 + i * 62;
    if (p.box) {
      const w = x.measureText(l).width + 36, h = 56, bx = 270 - w / 2, by = y - h / 2, r = 10;
      x.beginPath(); x.moveTo(bx + r, by); x.arcTo(bx + w, by, bx + w, by + h, r); x.arcTo(bx + w, by + h, bx, by + h, r);
      x.arcTo(bx, by + h, bx, by, r); x.arcTo(bx, by, bx + w, by, r); x.closePath();
      x.fillStyle = rgba(p.box, p.alpha); x.fill();
    } else { x.lineWidth = 9; x.strokeStyle = p.stroke; x.strokeText(l, 270, y); }
    x.fillStyle = p.text; x.fillText(l, 270, y);
  });
}
$('capText').addEventListener('input', drawPreview);

/* 내 색 확인 */
function updateCustom() {
  const rgb = fromHex($('cHex').value);
  if (!rgb) { $('cRes').textContent = 'HEX 형식이 아니에요 (예: #FFFFFF)'; return null; }
  if (!S.cap.length) return rgb;
  const avg = (S.colors && S.colors.avg) || [0, 0, 0], r = ratio(rgb, avg);
  $('cRes').textContent = `대비 ${r.toFixed(1)}:1 · ${r >= 4.5 ? '잘 읽혀요' : r >= 3 ? '외곽선과 함께 쓰세요' : '읽기 어려워요'}`;
  return rgb;
}
$('cColor').addEventListener('input', () => { $('cHex').value = $('cColor').value.toUpperCase(); updateCustom(); });
$('cHex').addEventListener('input', () => { const v = fromHex($('cHex').value); if (v) $('cColor').value = toHex(v).toLowerCase(); updateCustom(); });
$('cApply').onclick = () => {
  const rgb = updateCustom(); if (!rgb) return;
  S.chosen = { name: '내 색', tag: '직접', text: toHex(rgb), stroke: relLum(rgb) > 0.5 ? '#000000' : '#FFFFFF' };
  document.querySelectorAll('.pc,.gc').forEach(x => x.classList.remove('sel')); drawPreview(); toast('적용됨');
};
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch (e) { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); }
}

/* ---------------------------------------------------------------------
   3단계: 샷 리스트
--------------------------------------------------------------------- */
const TPL = {
  '와이드': [(P, M) => `${P} 전경을 넓게 — ${M} 분위기가 한눈에 보이게`, P => `${P}에 들어서는 첫인상을 와이드로`, P => `${P}의 전체 풍경, 하늘이나 수평선 포함`],
  '미디엄': [P => `${P}에서 눈에 띄는 대상을 허리 높이 구도로`, P => `${P}의 입구·간판·동선 중 하나`],
  '디테일': [P => `${P}의 질감 클로즈업 (물결·나뭇잎·손끝·음식 중 현장에서 선택)`, (P, M) => `"${M}" 느낌을 보여 주는 작은 소품이나 빛`, P => `${P}의 소리가 날 것 같은 디테일 한 컷`],
  '무빙': [P => `천천히 걸으며 앞으로 이동하는 컷 (${P})`, P => `팬 또는 틸트로 ${P} 풍경을 훑는 컷`],
  '인물': [P => `뒷모습으로 ${P}를 바라보는 인물`, P => `${P}를 걷는 인물, 발이나 손 위주`]
};
function buildShots() {
  const P = $('place').value.trim() || '이 장소', M = $('mood').value.trim() || '그날의', Sj = $('subject').value.trim();
  const cs = cutsList(), med = median(cs.map(c => c.len));
  const cyc = ['디테일', '미디엄', '디테일', '인물', '미디엄']; let ci = 0; const used = {};
  return cs.map((c, idx) => {
    let role = '전개', shot;
    if (idx === 0) { role = '후킹'; shot = '와이드'; }
    else if (idx === cs.length - 1) { role = '마무리'; shot = '와이드'; }
    else if (c.len >= 1.5 * med) { role = '강조'; shot = '무빙'; }
    else shot = cyc[ci++ % cyc.length];
    const k = used[shot] = (used[shot] || 0) + 1, list = TPL[shot];
    let ins = list[(k - 1) % list.length](P, M);
    if (idx === 0 && Sj) ins = `${Sj}를 ${P} 배경으로 가장 임팩트 있게 (첫 3초 후킹)`;
    return { i: idx, s: c.s, e: c.e, len: c.len, role, shot, ins, done: false };
  });
}
const esc = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function renderShots() {
  const box = $('shots');
  box.innerHTML = S.shots.map((s, i) => `<div class="shot ${s.done ? 'done' : ''}" data-i="${i}">
    <input type="checkbox" ${s.done ? 'checked' : ''} data-act="done" title="촬영 완료">
    <div class="tm">컷 ${i + 1} · ${f1(s.s)}–${f1(s.e)}s</div>
    <select data-act="role">${ROLE_TYPES.map(r => `<option ${r === s.role ? 'selected' : ''}>${r}</option>`).join('')}</select>
    <select data-act="shot">${SHOT_TYPES.map(r => `<option ${r === s.shot ? 'selected' : ''}>${r}</option>`).join('')}</select>
    <div class="ins"><input type="text" data-act="ins" value="${esc(s.ins)}"></div>
    <div class="ln">권장 촬영 ${Math.max(3, Math.ceil(s.len + 2))}초</div></div>`).join('');
  box.querySelectorAll('[data-act]').forEach(el => {
    const i = +el.closest('.shot').dataset.i, a = el.dataset.act;
    el.addEventListener(a === 'ins' ? 'input' : 'change', () => {
      const s = S.shots[i];
      if (a === 'done') { s.done = el.checked; el.closest('.shot').classList.toggle('done', s.done); progress(); }
      else if (a === 'role') s.role = el.value; else if (a === 'shot') s.shot = el.value; else s.ins = el.value;
    });
  });
  progress();
}
function progress() {
  const n = S.shots.length, d = S.shots.filter(s => s.done).length;
  $('bar2').classList.toggle('hidden', !n);
  $('pcnt').textContent = `${d} / ${n} 촬영 완료`; $('pbar').style.width = (n ? d / n * 100 : 0) + '%';
}
$('gen').onclick = () => {
  if (!S.ready) { $('status3').textContent = '먼저 영상이나 예시를 불러오세요.'; return; }
  S.shots = buildShots(); renderShots();
  ['copy', 'dl', 'print'].forEach(id => $(id).disabled = false);
  $('status3').textContent = `샷 ${S.shots.length}개 생성`;
};
function toMd() {
  const P = $('place').value.trim() || '(장소)', M = $('mood').value.trim(), total = S.bounds[S.bounds.length - 1];
  let o = `# 촬영 샷 리스트 — ${P}${M ? ' (' + M + ')' : ''}\n\n레퍼런스: ${S.filename || '-'} · 컷 ${S.shots.length}개 · 총 ${f1(total)}초\n`;
  if (S.chosen) o += `자막 색: ${S.chosen.name} · 글자 ${S.chosen.text} / ${S.chosen.box ? '박스 ' + S.chosen.box : '외곽선 ' + S.chosen.stroke}\n`;
  o += `\n| # | 시간 | 역할 | 샷 | 촬영 지시 | 권장 촬영 |\n|---|---|---|---|---|---|\n`;
  S.shots.forEach((s, i) => { o += `| ${i + 1} | ${f1(s.s)}–${f1(s.e)}s | ${s.role} | ${s.shot} | ${s.ins.replace(/\|/g, '/')} | ${Math.max(3, Math.ceil(s.len + 2))}초 |\n`; });
  return o;
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
}
$('copy').onclick = async () => { await copyText(toMd()); toast('복사됨'); };
$('dl').onclick = () => download('shot_list.md', toMd(), 'text/markdown');
$('print').onclick = () => window.print();

/* 구조 JSON 내보내기 */
$('mJson').onclick = () => {
  if (!S.ready) { toast('먼저 영상이나 예시를 불러오세요.'); return; }
  const cs = cutsList(), avg = cs.reduce((a, c) => a + c.len, 0) / cs.length;
  const obj = {
    file: S.filename, duration: +S.dur.toFixed(2), resolution: `${S.w}x${S.h}`,
    cuts: cs.map(c => ({ index: c.i + 1, start: +c.s.toFixed(2), end: +c.e.toFixed(2), length: +c.len.toFixed(2) })),
    metrics: { cutCount: cs.length, averageCutLength: +avg.toFixed(2), motionFirst3s: +S.motion.first3.toFixed(2), motionRest: +S.motion.rest.toFixed(2) },
    captionColor: S.chosen || null,
    shots: S.shots.map(s => ({ cut: s.i + 1, role: s.role, shot: s.shot, instruction: s.ins, done: s.done }))
  };
  download('kuleshov_structure.json', JSON.stringify(obj, null, 2), 'application/json');
};

/* ---------------------------------------------------------------------
   (선택) Gemini로 샷 라벨 다듬기 — 사용자 본인 키, 저장 안 함
--------------------------------------------------------------------- */
$('ai').onclick = async () => {
  const st = $('statusAi'), key = $('key').value.trim();
  if (!S.shots.length) { st.textContent = '먼저 샷 리스트를 만드세요.'; return; }
  if (S.isSample) { st.textContent = '예시에는 이미지가 없어요. 영상을 열어 주세요.'; return; }
  if (!key) { st.textContent = 'API 키를 입력해 주세요.'; return; }
  const idxs = S.shots.map((s, i) => i).filter(i => S.thumbs[S.bounds[i].toFixed(2)]).slice(0, 14);
  if (!idxs.length) { st.textContent = '대표 이미지를 만드는 중이에요. 잠시 후 다시 눌러 주세요.'; return; }
  st.textContent = '묻는 중…';
  const parts = [{ text: `당신은 숏폼 편집 도우미입니다. 아래는 레퍼런스 숏폼의 컷 대표 이미지입니다. 컷마다 역할(후킹/전개/강조/마무리 중 하나), 샷 종류(와이드/미디엄/디테일/무빙/인물 중 하나), 그리고 사용자가 장소 "${$('place').value || '미정'}", 분위기 "${$('mood').value || '미정'}"에서 비슷한 컷을 찍기 위한 촬영 지시를 한국어 한 문장으로 작성하세요. JSON 배열만 출력: [{"index":컷번호(1부터),"role":"","shot":"","instruction":""}]` }];
  idxs.forEach(i => { parts.push({ text: `컷 ${i + 1}` }); parts.push({ inlineData: { mimeType: 'image/jpeg', data: S.thumbs[S.bounds[i].toFixed(2)].split(',')[1] } }); });
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(key), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json' } })
    });
    if (!r.ok) throw new Error('요청 실패 (' + r.status + ') · 키를 확인하세요.');
    const j = await r.json();
    const arr = JSON.parse(j.candidates[0].content.parts[0].text);
    arr.forEach(a => {
      const s = S.shots[a.index - 1]; if (!s) return;
      if (ROLE_TYPES.includes(a.role)) s.role = a.role;
      if (SHOT_TYPES.includes(a.shot)) s.shot = a.shot;
      if (a.instruction) s.ins = a.instruction;
    });
    renderShots(); st.textContent = '반영했어요. 직접 확인하세요.';
  } catch (e) { st.textContent = '오류: ' + e.message; }
};

/* 초기 상태 */
setTop('대기 중');
