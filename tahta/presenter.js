/**
 * tahta/presenter.js — Sınıf Sahnesi (Kademe 4): oyunu ya da konumu sınıfta sunmak.
 *
 * Öğretmen tam ekranda hamle hamle (→ ←) ilerler,
 * kalemle tahtanın üstüne çizer (çizimler konuma bağlı, dosyaya yazılmaz),
 * tahtaya tıklayarak canlı varyasyon gösterir (ağaca kaydedilmez) ve dilerse
 * dersi sesiyle birlikte kaydeder.
 */

import { ScratchBoard } from '../core/scratchBoard.js?v=2026-12-08.ai';
import { coordLabel } from './boardView.js?v=2026-12-08.ai';
import { createRecorder, canRecord } from './recorder.js?v=2026-12-08.ai';

const NS = 'http://www.w3.org/2000/svg';
const COLOR_TR = { black: 'Siyah', white: 'Beyaz' };
const RULE_TR = {
  OCCUPIED: 'Bu nokta dolu.',
  KO: 'Ko: bu taş hemen geri alınamaz.',
  SUICIDE: 'İntihar hamlesi.',
  OUT_OF_BOUNDS: 'Tahta dışında.',
};
export const INK_COLORS = Object.freeze({ red: '#e0483b', blue: '#2f7de1', yellow: '#f3c623' });
const NO_MARKS = { points: [], labels: [], lines: [], dimmed: [] };

export function createPresenter({ board, els, onExit }) {
  const p = {
    active: false,
    tree: null,
    node: null,
    explore: null,       // canlı varyasyon: { scratch, moves }
    pen: false,
    inkColor: 'red',
    ink: new WeakMap(),  // düğüm → [{color, d}]
    drawing: null,
    note: '',            // geçici bilgi satırı (kural dışı hamle vb.)
  };
  const recorder = createRecorder({ onState: renderRecord });
  let recTimer = 0;

  const inkLayer = document.createElementNS(NS, 'g');
  inkLayer.setAttribute('class', 'tb-ink-layer');

  // ── Çizim ───────────────────────────────────────────────────────

  function toBoard(e) {
    const ctm = board.svg.getScreenCTM();
    if (!ctm) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: Math.round(pt.x * 10) / 10, y: Math.round(pt.y * 10) / 10 };
  }

  function strokes() {
    if (!p.ink.has(p.node)) p.ink.set(p.node, []);
    return p.ink.get(p.node);
  }

  function drawInk() {
    inkLayer.replaceChildren();
    for (const s of p.ink.get(p.node) ?? []) inkLayer.appendChild(pathEl(s));
    if (p.drawing) inkLayer.appendChild(pathEl(p.drawing));
    // Dinamik katman yeniden yazılsa da çizim en üstte kalsın.
    if (inkLayer.parentNode !== board.svg || board.svg.lastChild !== inkLayer) board.svg.appendChild(inkLayer);
  }

  function pathEl(s) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', s.d);
    path.setAttribute('class', 'tb-ink');
    path.setAttribute('stroke', INK_COLORS[s.color]);
    return path;
  }

  board.svg.addEventListener('pointerdown', e => {
    if (!p.active || !p.pen || e.button > 0) return;
    const pt = toBoard(e);
    if (!pt) return;
    e.preventDefault();
    board.svg.setPointerCapture(e.pointerId);
    p.drawing = { color: p.inkColor, d: `M${pt.x} ${pt.y}l0.1 0`, last: pt };
    drawInk();
  });
  board.svg.addEventListener('pointermove', e => {
    if (!p.drawing) return;
    const pt = toBoard(e);
    if (!pt) return;
    const { last } = p.drawing;
    if (Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return;
    p.drawing.d += `L${pt.x} ${pt.y}`;
    p.drawing.last = pt;
    inkLayer.lastChild?.setAttribute('d', p.drawing.d);
  });
  const endStroke = () => {
    if (!p.drawing) return;
    strokes().push({ color: p.drawing.color, d: p.drawing.d });
    p.drawing = null;
    drawInk();
    renderTools();
  };
  board.svg.addEventListener('pointerup', endStroke);
  board.svg.addEventListener('pointercancel', endStroke);

  function setPen(on) {
    p.pen = on;
    board.svg.classList.toggle('is-pen', on);
    show();
  }

  function setInkColor(color) {
    p.inkColor = color;
    if (!p.pen) setPen(true); else renderTools();
  }

  function undoInk() {
    strokes().pop();
    drawInk();
    renderTools();
  }

  function clearInk() {
    p.ink.set(p.node, []);
    drawInk();
    renderTools();
  }

  // ── Gezinme ─────────────────────────────────────────────────────

  function goTo(node) {
    if (!node) return;
    p.explore = null;
    p.note = '';
    p.node = node;
    show();
  }

  function forward() {
    if (p.explore) { goTo(p.node); return; }
    goTo(p.node.children[0]);
  }

  function back() {
    if (p.explore) { goTo(p.node); return; }
    goTo(p.node.parent);
  }

  function toEnd() {
    let n = p.node;
    while (n.children[0]) n = n.children[0];
    goTo(n);
  }

  // ── Canlı varyasyon ─────────────────────────────────────────────

  function onPoint(x, y) {
    if (!p.active || p.pen) return;
    if (!p.explore) {
      const s = p.tree.stateAt(p.node);
      p.explore = { scratch: new ScratchBoard(s.board, s.nextColor), moves: 0 };
    }
    const res = p.explore.scratch.play(x, y);
    if (!res.ok) {
      p.note = RULE_TR[res.reason] ?? res.reason;
      if (!p.explore.moves) p.explore = null;
    } else {
      p.note = '';
      p.explore.moves++;
    }
    show();
  }

  // ── Görünüm ─────────────────────────────────────────────────────

  function show() {
    const tree = p.tree;
    const node = p.node;
    const s = tree.stateAt(node);
    if (p.explore) {
      const sc = p.explore.scratch;
      board.render({
        board: sc.board, lastMove: sc.lastMove, markers: NO_MARKS, numbers: sc.numbers,
        variations: [], ghost: p.pen ? null : { color: sc.nextColor }, pending: null,
      });
    } else {
      board.render({
        board: s.board, lastMove: s.lastMove, markers: tree.markersOf(node), numbers: null,
        variations: [], ghost: p.pen ? null : { color: s.nextColor }, pending: null,
      });
    }
    drawInk();

    // Bilgi kartı
    const info = tree.info();
    const { name, comment } = tree.textOf(node);
    els.kicker.textContent = info.black || info.white ? `${info.black || '?'} – ${info.white || '?'}` : `${tree.size}×${tree.size}`;
    els.title.textContent = name || info.title || info.event || 'Sunum';
    els.text.textContent = comment;
    els.text.hidden = !comment;

    const m = p.explore?.scratch.lastMove ?? s.lastMove;
    let line = p.explore?.scratch.lastMove
      ? `Canlı ${p.explore.moves}. hamle: ${COLOR_TR[m.color]} ${coordLabel(m.x, m.y, tree.size)}`
      : m ? `${s.moveNumber}. hamle: ${COLOR_TR[m.color]} ${m.pass ? 'pas' : coordLabel(m.x, m.y, tree.size)}` : 'Başlangıç konumu';
    line += ` · Sıra: ${COLOR_TR[p.explore ? p.explore.scratch.nextColor : s.nextColor]}`;
    els.moveLine.textContent = line;

    let note = p.note;
    if (!note && p.explore) note = `Canlı varyasyon (${p.explore.moves} hamle). Dosyaya kaydedilmez; → ya da Esc ile konuma dön.`;
    els.note.textContent = note;
    els.note.hidden = !note;
    els.note.classList.toggle('is-live', Boolean(p.explore));

    els.prev.disabled = !node.parent && !p.explore;
    els.next.disabled = !node.children.length && !p.explore;
    els.first.disabled = !node.parent && !p.explore;
    els.last.disabled = !node.children.length && !p.explore;
    els.liveReset.hidden = !p.explore;
    renderTools();
  }

  function renderTools() {
    els.pen.setAttribute('aria-pressed', String(p.pen));
    for (const b of els.inks) b.setAttribute('aria-checked', String(p.pen && b.dataset.ink === p.inkColor));
    const has = Boolean(p.ink.get(p.node)?.length);
    els.undo.disabled = !has;
    els.clear.disabled = !has;
    els.fullscreen.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
  }

  function renderRecord(st) {
    clearInterval(recTimer);
    els.record.setAttribute('aria-pressed', String(st.recording));
    els.recordLabel.textContent = st.recording ? 'Kaydı bitir' : 'Kaydet';
    els.recTime.hidden = !st.recording;
    if (st.recording) {
      const tick = () => {
        const sec = Math.floor((Date.now() - st.startedAt) / 1000);
        els.recTime.textContent = `● ${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}${st.mic ? '' : ' (mikrofonsuz)'}`;
      };
      tick();
      recTimer = setInterval(tick, 1000);
    } else if (p.active) {
      p.note = 'Kayıt bitti; video dosyası indirildi.';
      show();
    }
  }

  async function toggleRecord() {
    if (recorder.recording) { recorder.stop(); return; }
    const res = await recorder.start(p.tree.info().title || 'ders');
    if (!res.ok) { p.note = res.error; show(); }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { /* tarayıcı izin vermediyse sessizce geç */ }
    renderTools();
  }
  document.addEventListener('fullscreenchange', () => { if (p.active) renderTools(); });

  // ── Düğmeler ────────────────────────────────────────────────────

  els.prev.addEventListener('click', back);
  els.next.addEventListener('click', forward);
  els.first.addEventListener('click', () => goTo(p.tree.root));
  els.last.addEventListener('click', toEnd);
  els.liveReset.addEventListener('click', () => goTo(p.node));
  els.pen.addEventListener('click', () => setPen(!p.pen));
  for (const b of els.inks) b.addEventListener('click', () => setInkColor(b.dataset.ink));
  els.undo.addEventListener('click', undoInk);
  els.clear.addEventListener('click', clearInk);
  els.record.addEventListener('click', toggleRecord);
  els.record.hidden = !canRecord();
  els.fullscreen.addEventListener('click', toggleFullscreen);
  els.exit.addEventListener('click', () => exit());

  // ── Dışa açık ───────────────────────────────────────────────────

  /** Sunumu başlatır. fromNode ağaçta bulunulan konum. */
  function start(tree, fromNode, { fullscreen = true } = {}) {
    p.tree = tree;
    p.node = fromNode ?? tree.root;
    p.explore = null;
    p.note = '';
    p.ink = new WeakMap();
    p.active = true;
    els.root.hidden = false;
    setPen(false);
    if (fullscreen && !document.fullscreenElement) toggleFullscreen();
    return true;
  }

  function exit() {
    if (recorder.recording) recorder.stop();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    p.active = false;
    p.pen = false;
    p.drawing = null;
    board.svg.classList.remove('is-pen');
    inkLayer.remove();
    els.root.hidden = true;
    onExit(p.node);
  }

  return {
    get active() { return p.active; },
    get node() { return p.node; },
    start, exit, onPoint,
    keydown(e) {
      if (!p.active) return false;
      const k = e.key;
      if (k === 'ArrowRight' || (k === ' ' && !e.shiftKey)) forward();
      else if (k === 'ArrowLeft' || (k === ' ' && e.shiftKey)) back();
      else if (k === 'Home') goTo(p.tree.root);
      else if (k === 'End') toEnd();
      else if (k === 'p' || k === 'P') setPen(!p.pen);
      else if (k === '1') setInkColor('red');
      else if (k === '2') setInkColor('blue');
      else if (k === '3') setInkColor('yellow');
      else if (k === 'z' || k === 'Z' || k === 'Backspace') undoInk();
      else if (k === 'c' || k === 'C') clearInk();
      else if (k === 'f' || k === 'F') toggleFullscreen();
      else if (k === 'r' || k === 'R') toggleRecord();
      else if (k === 'Escape') {
        // Esc sırayla: canlı varyasyon → kalem → sunumdan çık.
        // (Tam ekrandayken tarayıcı Esc'yi kendisi kullanır; ikinci Esc buraya gelir.)
        if (p.explore) goTo(p.node);
        else if (p.pen) setPen(false);
        else exit();
      } else return false;
      return true;
    },
  };
}
