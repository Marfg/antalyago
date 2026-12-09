/**
 * tahta/analysis.js — SGF Editörü AI analizi (OGS'deki gibi).
 *
 * Tarayıcıdaki KataGo ağıyla (workers/analysisEngine.worker.js):
 *  - açık olan hattın her hamlesi hızlıca taranır → kazanma oranı / puan grafiği
 *    ve hata işaretleri,
 *  - bulunulan konum derin aranır → tahtada en iyi hamleler, üzerine gelince
 *    devam varyasyonu, isteğe bağlı alan tahmini.
 * Hiçbir şey sunucuya gitmez; model ilk açılışta bir kez iner (12 MB).
 */

import { coordLabel } from './boardView.js?v=2026-12-10.cp';
import { winrateLoss } from '../core/analysisSearch.js?v=2026-12-10.cp';

const WORKER_URL = './workers/analysisEngine.worker.js?v=2026-12-10.cp';
const BASE_VISITS = 400;
const SCAN_CHUNK = 48;
const SEARCH_DELAY = 180;
const PREF_KEY = 'antalyago-sgf-ai';
const COLOR_TR = { black: 'Siyah', white: 'Beyaz' };

export const MISTAKE = [
  { min: 0.2, cls: 'blunder', label: 'Büyük hata' },
  { min: 0.1, cls: 'mistake', label: 'Hata' },
  { min: 0.05, cls: 'inaccuracy', label: 'Kusur' },
];

const num = (v, d = 1) => v.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = v => `%${num(v * 100, 1)}`;

export function mistakeOf(loss) {
  return MISTAKE.find(m => loss >= m.min) ?? null;
}

function gridOf(tree, node) {
  const s = tree.stateAt(node);
  const size = tree.size;
  const grid = new Int8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = s.board.colorAt(x, y);
    if (c) grid[y * size + x] = c === 'black' ? 1 : 2;
  }
  return grid;
}

/** Ağaç konumunu motorun konum biçimine çevirir (bkz. core/kataFeatures.js). */
export function positionOf(tree, node, komi) {
  const s = tree.stateAt(node);
  const size = tree.size;
  const grid = gridOf(tree, node);
  // Merdiven girdileri için 1 ve 2 hamle önceki tahta; diz düğümünde geçmiş başlar
  // (KataGo getRecentBoard gibi en eski tahtada durur).
  const prevGrids = [];
  let back = node;
  for (let k = 0; k < 2; k++) {
    if (back.parent && tree.moveAt(back)) back = back.parent;
    prevGrids.push(back === node ? grid : gridOf(tree, back));
  }
  const k = s.board.koPoint;
  const history = [];
  for (let n = node; n && history.length < 5; n = n.parent) {
    const m = tree.moveAt(n);
    if (!m) break;                       // diz düğümü: geçmiş burada kesilir
    history.push({ color: m.color === 'black' ? 1 : 2, point: m.pass ? -1 : m.y * size + m.x });
  }
  history.reverse();
  return { grid, size, ko: k ? k.y * size + k.x : -1, komi, toPlay: s.nextColor === 'black' ? 1 : 2, history, prevGrids, ladders: true };
}

export function komiOf(tree) {
  const raw = String(tree.root.props.KM?.[0] ?? '').replace(',', '.');
  const v = parseFloat(raw);
  if (Number.isFinite(v)) return v;
  return parseInt(tree.root.props.HA?.[0] ?? '0', 10) >= 2 ? 0.5 : 6.5;
}

export function createAnalysis({ els, board, getTree, getCurrent, goTo, rerender, paused = () => false }) {
  const a = {
    active: false,
    worker: null,
    engine: 'off',        // off | loading | ready | failed
    loadFraction: 0,
    backend: '',
    nextId: 0,
    quick: new WeakMap(), // stateAt nesnesi → {winrate, lead, komi}
    deep: new WeakMap(),  // stateAt nesnesi → {result, komi, done, target}
    targets: new WeakMap(), // stateAt nesnesi → istenen ziyaret (Daha derin)
    search: null,         // {id, state, node, target}
    scan: null,           // {id, states}
    scanTotal: 0,
    searchTimer: 0,
    hover: null,          // üzerine gelinen aday {x,y}
    pinned: null,         // listede seçilen aday
    ownership: false,
    graphMode: 'winrate',
    graphHover: -1,       // grafikte üzerine gelinen hamle sırası
    geo: null,            // son çizimin ölçüleri (üzerine gelme için)
    line: [],
  };

  // ── Motor ──────────────────────────────────────────────────────

  function ensureWorker() {
    if (a.worker) return;
    a.engine = 'loading';
    a.worker = new Worker(WORKER_URL);
    a.worker.addEventListener('error', e => fail(e.message || 'Motor başlatılamadı'));
    a.worker.addEventListener('message', ({ data }) => onMessage(data));
  }

  function fail(error) {
    console.warn('AI analizi:', error);
    a.engine = 'failed';
    a.error = error;
    a.search = null;
    a.scan = null;
    refresh();
  }

  function onMessage(data) {
    if (data.type === 'PROGRESS') { a.loadFraction = data.fraction; refreshPanel(); return; }
    if (data.type === 'READY') {
      if (!data.ok) { fail(data.error); return; }
      a.engine = 'ready';
      a.backend = data.backend;
      schedule();
      refresh();
      return;
    }
    if (data.type === 'EVAL_PROGRESS') return;
    if (data.type === 'EVAL_RESULT') {
      const scan = a.scan;
      if (!scan || scan.id !== data.id) return;
      a.scan = null;
      if (data.ok) data.results.forEach((r, i) => a.quick.set(scan.states[i], { ...r, komi: scan.komi }));
      schedule();
      refreshGraph();
      refreshPanel();
      return;
    }
    if (data.type === 'UPDATE' || data.type === 'DONE') {
      const s = a.search;
      if (!s || s.id !== data.id) return;
      if (data.ok) a.deep.set(s.state, { result: data.result, komi: s.komi, done: data.type === 'DONE', target: s.target });
      if (data.type === 'DONE') { a.search = null; schedule(); }
      if (s.node === getCurrent()) refresh(); else refreshGraph();
    }
  }

  function post(msg, transfer = []) {
    a.worker.postMessage(msg, transfer);
  }

  // ── İş planı ──────────────────────────────────────────────────

  function deepFor(state, komi) {
    const d = a.deep.get(state);
    return d && d.komi === komi ? d : null;
  }

  function quickFor(state, komi) {
    const q = a.quick.get(state);
    return q && q.komi === komi ? q : null;
  }

  /** Konumun bilinen en iyi değeri: derin sonuç varsa o, yoksa hızlı tarama. */
  function valueOf(tree, node, komi) {
    const st = tree.stateAt(node);
    const d = deepFor(st, komi);
    if (d && d.result.visits >= 20) return { winrate: d.result.winrate, lead: d.result.lead, deep: true };
    return quickFor(st, komi);
  }

  /** Açık hat: kökten bulunulan konuma, oradan ana yol (ya da tercih) boyunca sona. */
  function lineOf(tree, node, prefOf) {
    const line = tree.pathTo(node);
    for (let n = prefOf(node); n; n = prefOf(n)) line.push(n);
    return line;
  }

  function schedule() {
    clearTimeout(a.searchTimer);
    if (!a.active || a.engine !== 'ready') return;
    const tree = getTree();
    const node = getCurrent();
    if (!tree || tree.size > 19 || tree.size < 5) return;
    const komi = komiOf(tree);
    const st = tree.stateAt(node);
    const d = deepFor(st, komi);
    const target = Math.max(BASE_VISITS, a.targets.get(st) ?? 0);

    // Önce bulunulan konum: başka konumu arıyorsa durdur.
    if (a.search && a.search.state !== st) {
      post({ type: 'STOP', id: a.search.id });
      a.search = null;
    }
    const needSearch = !(d && d.done && d.target >= target) && !a.search;
    if (needSearch) {
      // Hızlı gezinmede her ara konumu arama: kısa bir bekleme.
      if (a.scan) return;  // tarama partisi bitince schedule() yeniden çağrılır
      a.searchTimer = setTimeout(() => startSearch(tree, node, st, komi, target), SEARCH_DELAY);
      return;
    }
    if (a.search || a.scan) return;
    // Sonra hattın taranmamış konumları, bulunulan konuma yakın olanlar önce.
    const line = a.line;
    const at = line.indexOf(node);
    const missing = line
      .map((n, i) => ({ n, i, st: tree.stateAt(n) }))
      .filter(x => !quickFor(x.st, komi))
      .sort((p, q) => Math.abs(p.i - at) - Math.abs(q.i - at))
      .slice(0, SCAN_CHUNK);
    if (!missing.length) return;
    const id = ++a.nextId;
    a.scan = { id, states: missing.map(x => x.st), komi };
    post({ type: 'EVAL', id, positions: missing.map(x => positionOf(tree, x.n, komi)) });
  }

  function startSearch(tree, node, st, komi, target) {
    if (!a.active || a.search || a.scan || node !== getCurrent()) return;
    const id = ++a.nextId;
    a.search = { id, state: st, node, komi, target };
    post({ type: 'SEARCH', id, position: positionOf(tree, node, komi), maxVisits: target });
    refreshPanel();
  }

  // ── Tahta katmanı ─────────────────────────────────────────────

  function moverWin(color, blackWin) { return color === 'black' ? blackWin : 1 - blackWin; }
  function moverLead(color, blackLead) { return color === 'black' ? blackLead : -blackLead; }

  /** BoardView.setAnalysis için katman. */
  function overlay() {
    if (!a.active) return null;
    const tree = getTree();
    const node = getCurrent();
    const st = tree.stateAt(node);
    const komi = komiOf(tree);
    const d = deepFor(st, komi);
    if (!d) return { candidates: [], ownership: null, pv: null };
    const r = d.result;
    const color = st.nextColor;
    const moves = r.moves.filter(m => !m.pass);
    const best = r.moves[0];
    const minVisits = Math.max(2, r.visits * 0.03);
    const candidates = moves
      .filter((m, i) => i === 0 || m.visits >= minVisits)
      .slice(0, 10)
      .map(m => {
        const w = moverWin(color, m.winrate);
        const loss = best ? moverWin(color, best.winrate) - w : 0;
        const tone = m.order === 0 ? 'best' : loss < 0.03 ? 'good' : loss < 0.1 ? 'ok' : 'bad';
        const lead = moverLead(color, m.lead);
        return { x: m.x, y: m.y, tone, label: num(w * 100, 0), sub: `${lead >= 0 ? '+' : '−'}${num(Math.abs(lead), 1)}` };
      });
    const focus = a.hover ?? a.pinned;
    let pv = null;
    if (focus) {
      const m = r.moves.find(c => !c.pass && c.x === focus.x && c.y === focus.y);
      if (m) {
        let c = color;
        pv = [];
        for (const [i, p] of m.pv.entries()) {
          if (!p.pass) pv.push({ x: p.x, y: p.y, color: c, n: i + 1 });
          c = c === 'black' ? 'white' : 'black';
        }
      }
    }
    return { candidates: pv ? [] : candidates, ownership: a.ownership ? r.ownership : null, pv };
  }

  function hover(p) {
    if (!a.active || paused()) return;
    const prev = a.hover;
    a.hover = p && overlay()?.candidates.some(c => c.x === p.x && c.y === p.y) ? p : (a.hover && p && pvHas(p) ? a.hover : null);
    if (prev?.x !== a.hover?.x || prev?.y !== a.hover?.y) board.setAnalysis(overlay());
  }

  /** PV gösterilirken fare varyasyon taşlarının üzerinde gezinse de PV açık kalsın. */
  function pvHas(p) {
    const tree = getTree();
    const st = tree.stateAt(getCurrent());
    const d = deepFor(st, komiOf(tree));
    const m = d?.result.moves.find(c => !c.pass && c.x === a.hover.x && c.y === a.hover.y);
    return Boolean(m?.pv.some(q => !q.pass && q.x === p.x && q.y === p.y));
  }

  // ── Panel ─────────────────────────────────────────────────────

  function statusText() {
    if (a.engine === 'loading') return a.loadFraction > 0 && a.loadFraction < 1 ? `Model iniyor… ${pct(a.loadFraction)}` : 'Model hazırlanıyor…';
    if (a.engine === 'failed') return 'Analiz motoru açılamadı. Tarayıcı WebGL desteklemiyor olabilir.';
    const tree = getTree();
    if (tree.size > 19 || tree.size < 5) return 'Bu tahta boyutu analiz edilemiyor (5×5 – 19×19).';
    const parts = [];
    const d = deepFor(tree.stateAt(getCurrent()), komiOf(tree));
    if (a.search) parts.push(`Hesaplanıyor… ${d?.result.visits ?? 0} / ${a.search.target} ziyaret`);
    else if (d) parts.push(`${d.result.visits} ziyaret`);
    const missing = a.line.filter(n => !quickFor(tree.stateAt(n), komiOf(tree))).length;
    if (missing) parts.push(`oyun taranıyor (${a.line.length - missing}/${a.line.length})`);
    parts.push(`KataGo b10 · ${a.backend === 'webgl' ? 'ekran kartı' : 'işlemci'}`);
    return parts.join(' · ');
  }

  function refreshPanel() {
    els.toggle.setAttribute('aria-pressed', String(a.active));
    els.toggle.textContent = a.active ? 'Analizi kapat' : 'Analizi aç';
    els.body.hidden = !a.active;
    els.graphWrap.hidden = !a.active;
    els.graphWrap.parentElement.classList.toggle('has-ai-graph', a.active);
    if (!a.active) return;
    els.status.textContent = statusText();
    const tree = getTree();
    const node = getCurrent();
    const komi = komiOf(tree);
    const st = tree.stateAt(node);
    const v = valueOf(tree, node, komi);
    els.bar.style.setProperty('--tb-ai-black', v ? `${(v.winrate * 100).toFixed(1)}%` : '50%');
    els.blackPct.textContent = v ? `Siyah ${pct(v.winrate)}` : 'Siyah –';
    els.whitePct.textContent = v ? `${pct(1 - v.winrate)} Beyaz` : '– Beyaz';
    els.lead.textContent = v
      ? Math.abs(v.lead) < 0.5 ? 'Puanlar başa baş' : `${v.lead > 0 ? 'Siyah' : 'Beyaz'} ${num(Math.abs(v.lead), 1)} puan önde`
      : '';

    // Son hamlenin değerlendirmesi
    const m = tree.moveAt(node);
    els.verdict.hidden = true;
    els.verdict.className = 'tb-ai-verdict';
    if (m && node.parent) {
      const before = valueOf(tree, node.parent, komi);
      if (before && v) {
        const loss = winrateLoss(m.color, before.winrate, v.winrate);
        const kind = mistakeOf(loss);
        const where = m.pass ? 'pas' : coordLabel(m.x, m.y, tree.size);
        const pd = deepFor(tree.stateAt(node.parent), komi);
        const bestMove = pd?.result.moves[0];
        const bestText = bestMove && !(bestMove.x === m.x && bestMove.y === m.y) && !(bestMove.pass && m.pass)
          ? ` AI'nin seçimi: ${bestMove.pass ? 'pas' : coordLabel(bestMove.x, bestMove.y, tree.size)}.` : '';
        els.verdict.textContent = kind
          ? `${kind.label}: ${COLOR_TR[m.color]} ${where}, kazanma şansını ${num(loss * 100, 1)} puan düşürdü.${bestText}`
          : `${COLOR_TR[m.color]} ${where}: iyi hamle${loss < 0.01 ? '' : ` (−${num(Math.max(0, loss) * 100, 1)})`}.${bestMove && bestText ? bestText : ''}`;
        els.verdict.classList.add(kind ? `is-${kind.cls}` : 'is-good');
        els.verdict.hidden = false;
      }
    }

    // Aday hamleler listesi
    const d = deepFor(st, komi);
    els.moves.replaceChildren();
    if (d) {
      const color = st.nextColor;
      const listed = d.result.moves.filter((c, i) => i === 0 || c.visits >= Math.max(2, d.result.visits * 0.02)).slice(0, 6);
      for (const c of listed) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tb-ai-move';
        const pinned = a.pinned && !c.pass && a.pinned.x === c.x && a.pinned.y === c.y;
        btn.setAttribute('aria-pressed', String(Boolean(pinned)));
        const lead = moverLead(color, c.lead);
        btn.innerHTML = `<b></b><span class="tb-ai-move-w"></span><span class="tb-ai-move-l"></span><span class="tb-ai-move-v"></span>`;
        btn.children[0].textContent = c.pass ? 'Pas' : coordLabel(c.x, c.y, tree.size);
        btn.children[1].textContent = pct(moverWin(color, c.winrate));
        btn.children[2].textContent = `${lead >= 0 ? '+' : '−'}${num(Math.abs(lead), 1)}`;
        btn.children[3].textContent = `${c.visits}`;
        btn.title = c.pass ? '' : 'Devam varyasyonunu tahtada göster';
        if (!c.pass) {
          btn.addEventListener('click', () => {
            a.pinned = pinned ? null : { x: c.x, y: c.y };
            board.setAnalysis(overlay());
            refreshPanel();
          });
          btn.addEventListener('pointerenter', () => { a.hover = { x: c.x, y: c.y }; board.setAnalysis(overlay()); });
          btn.addEventListener('pointerleave', () => { a.hover = null; board.setAnalysis(overlay()); });
        }
        li.appendChild(btn);
        els.moves.appendChild(li);
      }
      els.movesHead.textContent = `${COLOR_TR[color]} için en iyi hamleler`;
    }
    els.movesWrap.hidden = !d;
    els.deeper.disabled = a.engine !== 'ready' || Boolean(a.search);
    els.own.checked = a.ownership;
    for (const b of els.graphModes) b.setAttribute('aria-checked', String(b.dataset.aiGraph === a.graphMode));
  }

  // ── Grafik ────────────────────────────────────────────────────

  const NS = 'http://www.w3.org/2000/svg';
  function svgEl(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    parent.appendChild(n);
    return n;
  }

  function refreshGraph() {
    const svg = els.graph;
    svg.replaceChildren();
    if (!a.active) { a.geo = null; a.graphHover = -1; return; }
    const W = Math.max(200, svg.clientWidth || 600);
    const H = Math.max(60, svg.clientHeight || 96);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const tree = getTree();
    const komi = komiOf(tree);
    const line = a.line;
    const n = line.length;
    const xAt = i => (n <= 1 ? W / 2 : 4 + (i * (W - 8)) / (n - 1));
    const vals = line.map(node => valueOf(tree, node, komi));
    let scale = 10;
    if (a.graphMode === 'score') for (const v of vals) if (v) scale = Math.max(scale, Math.abs(v.lead) * 1.1);
    const yOf = v => a.graphMode === 'score'
      ? H / 2 - (v.lead / scale) * (H / 2 - 4)
      : 4 + (1 - v.winrate) * (H - 8);

    svgEl('rect', { x: 0, y: 0, width: W, height: H, class: 'tb-ai-graph-bg' }, svg);
    // Kılavuzlar: kazanmada %25/%75, puanda ±yarı ölçek.
    const guides = a.graphMode === 'score'
      ? [[scale / 2, `+${num(scale / 2, 0)}`], [-scale / 2, `−${num(scale / 2, 0)}`]]
      : [[0.75, '%75'], [0.25, '%25']];
    for (const [g] of guides) {
      const gy = yOf(a.graphMode === 'score' ? { lead: g } : { winrate: g });
      svgEl('line', { x1: 0, x2: W, y1: gy, y2: gy, class: 'tb-ai-graph-guide' }, svg);
    }
    svgEl('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, class: 'tb-ai-graph-mid' }, svg);

    // Bilinen noktalar arasında kesintisiz çizgi; boşluklar atlanır.
    const pts = [];
    vals.forEach((v, i) => { if (v) pts.push([xAt(i), yOf(v)]); });
    if (pts.length > 1) {
      const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
      svgEl('path', { d: `${d}L${pts[pts.length - 1][0].toFixed(1)} ${H}L${pts[0][0].toFixed(1)} ${H}Z`, class: 'tb-ai-graph-area' }, svg);
      svgEl('path', { d, class: 'tb-ai-graph-line' }, svg);
    }

    // Hata işaretleri
    for (let i = 1; i < n; i++) {
      const m = tree.moveAt(line[i]);
      if (!m || !vals[i] || !vals[i - 1]) continue;
      const kind = mistakeOf(winrateLoss(m.color, vals[i - 1].winrate, vals[i].winrate));
      if (!kind || kind.cls === 'inaccuracy') continue;   // grafikte yalnız hata ve büyük hata
      const dot = svgEl('circle', { cx: xAt(i), cy: yOf(vals[i]), r: kind.cls === 'blunder' ? 4.5 : 3.5, class: `tb-ai-dot is-${kind.cls}` }, svg);
      const t = document.createElementNS(NS, 'title');
      t.textContent = `${tree.stateAt(line[i]).moveNumber}. hamle · ${kind.label}`;
      dot.appendChild(t);
    }

    // Kılavuz yazıları çizginin üstünde kalsın.
    for (const [g, label] of guides) {
      const gy = yOf(a.graphMode === 'score' ? { lead: g } : { winrate: g });
      svgEl('text', { x: W - 5, y: gy - 3, 'text-anchor': 'end', class: 'tb-ai-graph-tick' }, svg).textContent = label;
    }

    const at = line.indexOf(getCurrent());
    if (at >= 0) svgEl('line', { x1: xAt(at), x2: xAt(at), y1: 0, y2: H, class: 'tb-ai-graph-now' }, svg);
    const hoverLine = svgEl('line', { y1: 0, y2: H, class: 'tb-ai-graph-hover', visibility: 'hidden' }, svg);
    const hoverDot = svgEl('circle', { r: 4, class: 'tb-ai-graph-hdot', visibility: 'hidden' }, svg);
    a.geo = { W, xAt, yOf, vals, tree, at, hoverLine, hoverDot };
    svg.dataset.count = String(n);
    showGraphPoint();
  }

  /** Grafiğin yanındaki oyuncu kutuları ve üzerine gelme kutusu. */
  function showGraphPoint() {
    const g = a.geo;
    const info = getTree().info();
    els.gpBName.textContent = info.black || COLOR_TR.black;
    els.gpWName.textContent = info.white || COLOR_TR.white;
    els.gpBName.title = `Siyah${info.black ? ` · ${info.black}` : ''}`;
    els.gpWName.title = `Beyaz${info.white ? ` · ${info.white}` : ''}`;
    if (!g) return;
    const hovering = a.graphHover >= 0 && a.graphHover < g.vals.length;
    const i = hovering ? a.graphHover : g.at;
    const v = i >= 0 ? g.vals[i] : null;
    if (!v) {
      els.gpB.textContent = els.gpW.textContent = '–';
    } else if (a.graphMode === 'score') {
      els.gpB.textContent = `${v.lead >= 0 ? '+' : '−'}${num(Math.abs(v.lead))}`;
      els.gpW.textContent = `${v.lead <= 0 ? '+' : '−'}${num(Math.abs(v.lead))}`;
    } else {
      els.gpB.textContent = `%${num(v.winrate * 100, 0)}`;
      els.gpW.textContent = `%${num((1 - v.winrate) * 100, 0)}`;
    }

    for (const el of [g.hoverLine, g.hoverDot]) el.setAttribute('visibility', hovering ? 'visible' : 'hidden');
    els.graphTip.hidden = !hovering;
    if (!hovering) return;
    const x = g.xAt(i);
    g.hoverLine.setAttribute('x1', x);
    g.hoverLine.setAttribute('x2', x);
    if (v) { g.hoverDot.setAttribute('cx', x); g.hoverDot.setAttribute('cy', g.yOf(v)); }
    else g.hoverDot.setAttribute('visibility', 'hidden');

    const node = a.line[i];
    const st = g.tree.stateAt(node);
    const m = g.tree.moveAt(node);
    const head = m ? `${st.moveNumber}. hamle · ${COLOR_TR[m.color]} ${m.pass ? 'pas' : coordLabel(m.x, m.y, g.tree.size)}` : 'Başlangıç';
    const rows = [`<b>${head}</b>`];
    if (v) {
      rows.push(`Siyah ${pct(v.winrate)} · Beyaz ${pct(1 - v.winrate)}`);
      rows.push(Math.abs(v.lead) < 0.5 ? 'Puanlar başa baş' : `${v.lead > 0 ? 'Siyah' : 'Beyaz'} ${num(Math.abs(v.lead))} puan önde`);
      const prev = i > 0 ? g.vals[i - 1] : null;
      const kind = m && prev ? mistakeOf(winrateLoss(m.color, prev.winrate, v.winrate)) : null;
      if (kind) rows.push(`<span class="is-${kind.cls}">${kind.label}</span>`);
    } else rows.push('Henüz taranmadı');
    els.graphTip.innerHTML = rows.join('<br>');
    // Kutuyu imlecin yanına koy, kenardan taşırma.
    const r = els.graph.getBoundingClientRect();
    const px = (x * r.width) / g.W;
    const tw = els.graphTip.offsetWidth;
    els.graphTip.style.left = `${px + 12 + tw <= r.width ? px + 12 : Math.max(0, px - 12 - tw)}px`;
  }

  function graphIndex(e) {
    const r = els.graph.getBoundingClientRect();
    const n = a.line.length;
    if (!n || !r.width) return -1;
    const f = (e.clientX - r.left - 4) / Math.max(1, r.width - 8);
    return Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
  }

  let dragging = false;
  els.graph.addEventListener('pointerdown', e => {
    dragging = true;
    els.graph.setPointerCapture(e.pointerId);
    const i = graphIndex(e);
    if (i >= 0) goTo(a.line[i]);
  });
  els.graph.addEventListener('pointermove', e => {
    const i = graphIndex(e);
    if (dragging) {
      if (i >= 0 && a.line[i] !== getCurrent()) goTo(a.line[i]);
      return;
    }
    if (e.pointerType !== 'mouse' || i === a.graphHover) return;
    a.graphHover = i;
    showGraphPoint();
  });
  els.graph.addEventListener('pointerleave', () => {
    if (a.graphHover < 0) return;
    a.graphHover = -1;
    showGraphPoint();
  });
  els.graph.addEventListener('pointerup', () => { dragging = false; });
  els.graph.addEventListener('pointercancel', () => { dragging = false; });
  new ResizeObserver(() => refreshGraph()).observe(els.graph);

  // ── Denetimler ────────────────────────────────────────────────

  els.toggle.addEventListener('click', () => setActive(!a.active));
  els.own.addEventListener('change', () => { a.ownership = els.own.checked; board.setAnalysis(overlay()); });
  els.deeper.addEventListener('click', () => {
    const tree = getTree();
    const st = tree.stateAt(getCurrent());
    const d = deepFor(st, komiOf(tree));
    a.targets.set(st, Math.max(BASE_VISITS, d?.result.visits ?? 0, a.targets.get(st) ?? 0) * 3);
    schedule();
    refreshPanel();
  });
  for (const b of els.graphModes) {
    b.addEventListener('click', () => { a.graphMode = b.dataset.aiGraph; refreshGraph(); refreshPanel(); });
  }

  function setActive(on) {
    a.active = on;
    try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch { /* özel pencere */ }
    if (on) ensureWorker();
    else if (a.search) { post({ type: 'STOP', id: a.search.id }); a.search = null; }
    a.hover = null;
    a.pinned = null;
    rerender();
  }

  /** Sayfa render'ından sonra çağrılır: hattı günceller, işi planlar, paneli çizer. */
  function refresh() {
    if (paused()) return;   // ders / sunum tahtayı kullanıyor
    if (!a.active) {
      board.setAnalysis(null);
      refreshPanel();
      refreshGraph();
      return;
    }
    board.setAnalysis(overlay());
    refreshPanel();
    refreshGraph();
  }

  function update(prefOf) {
    if (a.active) {
      const tree = getTree();
      const node = getCurrent();
      if (a.lastNode !== node) { a.pinned = null; a.hover = null; a.lastNode = node; }
      a.line = lineOf(tree, node, prefOf);
      schedule();
    }
    refresh();
  }

  // Önceki ziyarette açık bırakıldıysa açık başlar.
  let saved = '0';
  try { saved = localStorage.getItem(PREF_KEY) ?? '0'; } catch { /* özel pencere */ }

  return {
    get active() { return a.active; },
    get wanted() { return saved === '1'; },
    setActive,
    update,
    hover,
    keydown(e) {
      if (e.key === 'Escape' && a.pinned) { a.pinned = null; board.setAnalysis(overlay()); refreshPanel(); return true; }
      return false;
    },
  };
}
