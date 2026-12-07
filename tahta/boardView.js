/**
 * tahta/boardView.js — 2D SVG ahşap Go tahtası.
 *
 * Statik katman (ahşap, çizgiler, hoshi, koordinatlar) boyut değişince bir kez
 * kurulur; dinamik katman (taşlar, işaretler, varyasyon ipuçları, hayalet taş)
 * her render'da yeniden yazılır.
 */

const NS = 'http://www.w3.org/2000/svg';
const CELL = 40;
const MARGIN = 44; // koordinat etiketleri için kenar
const COLS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';

function el(name, attrs = {}, parent = null) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

function hoshiPoints(size) {
  if (size < 7) return [];
  const edge = size >= 13 ? 3 : 2;
  const far = size - 1 - edge;
  const mid = (size - 1) / 2;
  const pts = [[edge, edge], [far, edge], [edge, far], [far, far]];
  if (size % 2 === 1) {
    pts.push([mid, mid]);
    if (size >= 15) pts.push([mid, edge], [mid, far], [edge, mid], [far, mid]);
  }
  return pts;
}

export function coordLabel(x, y, size) {
  return `${COLS[x]}${size - y}`;
}

export class BoardView {
  /**
   * @param {HTMLElement} host
   * @param {{onPoint:(x:number,y:number)=>void}} handlers
   */
  constructor(host, handlers) {
    this.host = host;
    this.handlers = handlers;
    this.size = 0;
    this.ghost = null;   // {color:'black'|'white'|'erase'}
    this.hover = null;
    this.svg = el('svg', { class: 'tb-svg', role: 'img', 'aria-label': 'Go tahtası' });
    host.appendChild(this.svg);
    this._defs();
    this.staticLayer = el('g', {}, this.svg);
    this.dynLayer = el('g', {}, this.svg);
    this.aiLayer = el('g', { class: 'tb-ai-layer' }, this.svg);
    this.ghostLayer = el('g', { class: 'tb-ghost-layer' }, this.svg);

    this.svg.addEventListener('pointermove', e => this._move(e));
    this.svg.addEventListener('pointerleave', () => { this.hover = null; this._drawGhost(); this.handlers.onHover?.(null); });
    this.svg.addEventListener('click', e => {
      const p = this._pointFromEvent(e);
      if (p) this.handlers.onPoint(p.x, p.y);
    });
    // Sağ tık: diz araçlarında karşı renk.
    this.svg.addEventListener('contextmenu', e => {
      const p = this._pointFromEvent(e);
      if (!p) return;
      e.preventDefault();
      this.handlers.onPoint(p.x, p.y, { alt: true });
    });
  }

  _defs() {
    const defs = el('defs', {}, this.svg);
    const wood = el('linearGradient', { id: 'tb-wood', x1: '0', y1: '0', x2: '1', y2: '1' }, defs);
    el('stop', { offset: '0', 'stop-color': '#e2b878' }, wood);
    el('stop', { offset: '.45', 'stop-color': '#d6a663' }, wood);
    el('stop', { offset: '1', 'stop-color': '#c58f4e' }, wood);
    const grain = el('pattern', { id: 'tb-grain', width: '180', height: '14', patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(-4)' }, defs);
    el('path', { d: 'M0 4 Q45 1 90 5 T180 4', fill: 'none', stroke: 'rgba(120,72,30,.10)', 'stroke-width': '1.4' }, grain);
    el('path', { d: 'M0 10 Q60 13 120 9 T180 11', fill: 'none', stroke: 'rgba(255,236,200,.10)', 'stroke-width': '1' }, grain);
    const b = el('radialGradient', { id: 'tb-black', cx: '.36', cy: '.32', r: '.75' }, defs);
    el('stop', { offset: '0', 'stop-color': '#5a5a5e' }, b);
    el('stop', { offset: '.35', 'stop-color': '#2a2a2d' }, b);
    el('stop', { offset: '1', 'stop-color': '#0b0b0c' }, b);
    const w = el('radialGradient', { id: 'tb-white', cx: '.36', cy: '.32', r: '.8' }, defs);
    el('stop', { offset: '0', 'stop-color': '#ffffff' }, w);
    el('stop', { offset: '.6', 'stop-color': '#efebe3' }, w);
    el('stop', { offset: '1', 'stop-color': '#c9c3b8' }, w);
    const arrow = el('marker', { id: 'tb-arrowhead', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '5', markerHeight: '5', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0 0 L10 5 L0 10 z', class: 'tb-arrowhead' }, arrow);
  }

  px(i) { return MARGIN + i * CELL; }

  setSize(size) {
    if (size === this.size) return;
    this.size = size;
    const full = MARGIN * 2 + (size - 1) * CELL;
    this.svg.setAttribute('viewBox', `0 0 ${full} ${full}`);
    this.svg.setAttribute('aria-label', `${size}×${size} Go tahtası`);
    const g = this.staticLayer;
    g.replaceChildren();
    el('rect', { x: 0, y: 0, width: full, height: full, rx: 10, fill: 'url(#tb-wood)' }, g);
    el('rect', { x: 0, y: 0, width: full, height: full, rx: 10, fill: 'url(#tb-grain)' }, g);
    const lo = this.px(0);
    const hi = this.px(size - 1);
    let d = '';
    for (let i = 0; i < size; i++) {
      d += `M${lo} ${this.px(i)}H${hi}M${this.px(i)} ${lo}V${hi}`;
    }
    el('path', { d, class: 'tb-grid' }, g);
    el('rect', { x: lo, y: lo, width: hi - lo, height: hi - lo, class: 'tb-edge' }, g);
    for (const [x, y] of hoshiPoints(size)) el('circle', { cx: this.px(x), cy: this.px(y), r: 3.6, class: 'tb-hoshi' }, g);
    for (let i = 0; i < size; i++) {
      const t = (x, y, s) => { const n = el('text', { x, y, class: 'tb-coord' }, g); n.textContent = s; };
      t(this.px(i), MARGIN * 0.42, COLS[i]);
      t(this.px(i), full - MARGIN * 0.3, COLS[i]);
      t(MARGIN * 0.36, this.px(i) + 4, String(size - i));
      t(full - MARGIN * 0.36, this.px(i) + 4, String(size - i));
    }
  }

  /**
   * @param {object} view
   *  board, lastMove, markers{points,labels,lines,dimmed}, numbers(Map)|null,
   *  variations [{x,y,color,label}], ghost {color}|null
   */
  render(view) {
    this.setSize(view.board.size);
    this.ghost = view.ghost;
    this._view = view;
    const g = this.dynLayer;
    g.replaceChildren();
    this.aiLayer.replaceChildren(); // analiz katmanı her konumda yeniden verilir
    const r = CELL * 0.47;
    const { board, markers } = view;

    const covered = new Set(); // etiket/işaret olan noktalar (son hamle işareti bunları ezmesin)
    for (const m of markers.points) covered.add(`${m.x},${m.y}`);
    for (const l of markers.labels) covered.add(`${l.x},${l.y}`);
    const dimmed = new Set(markers.dimmed.map(p => `${p.x},${p.y}`));

    // Boş noktadaki etiketlerin altını ahşapla kapat (çizgiler okunmasın diye).
    for (const l of markers.labels) {
      if (board.colorAt(l.x, l.y)) continue;
      el('circle', { cx: this.px(l.x), cy: this.px(l.y), r: CELL * 0.36, class: 'tb-label-bg' }, g);
    }

    for (const s of board.stones) {
      const cx = this.px(s.x);
      const cy = this.px(s.y);
      const grp = el('g', { class: `tb-stone tb-stone--${s.color}${dimmed.has(`${s.x},${s.y}`) ? ' is-dim' : ''}` }, g);
      el('circle', { cx: cx + 1.6, cy: cy + 2.2, r, class: 'tb-stone-shadow' }, grp);
      el('circle', { cx, cy, r, fill: `url(#tb-${s.color})` }, grp);
      const n = view.numbers?.get(`${s.x},${s.y}`);
      if (n !== undefined && !covered.has(`${s.x},${s.y}`)) {
        const t = el('text', { x: cx, y: cy, class: `tb-num tb-on-${s.color}${n >= 100 ? ' is-long' : ''}` }, g);
        t.textContent = String(n);
      }
    }

    const lm = view.lastMove;
    if (lm && !lm.pass && !covered.has(`${lm.x},${lm.y}`) && !view.numbers) {
      el('circle', { cx: this.px(lm.x), cy: this.px(lm.y), r: CELL * 0.17, class: `tb-last tb-on-${lm.color}` }, g);
    }
    if (lm && !lm.pass && view.numbers) {
      el('circle', { cx: this.px(lm.x), cy: this.px(lm.y), r: r + 1.5, class: 'tb-last-ring' }, g);
    }

    if (board.koPoint && !board.isOccupied(board.koPoint.x, board.koPoint.y)) {
      const k = board.koPoint;
      el('rect', { x: this.px(k.x) - 7, y: this.px(k.y) - 7, width: 14, height: 14, class: 'tb-ko' }, g);
    }

    for (const v of view.variations ?? []) {
      const cx = this.px(v.x);
      const cy = this.px(v.y);
      el('circle', { cx, cy, r: r * 0.92, class: `tb-var tb-var--${v.color}` }, g);
      if (v.label) {
        const t = el('text', { x: cx, y: cy, class: `tb-var-label tb-on-${v.color}` }, g);
        t.textContent = v.label;
      }
    }

    // Ok ve çizgiler taşların üstünde, işaret ve etiketlerin altında kalır.
    for (const ln of markers.lines) this._line(g, ln.type, ln.from, ln.to, 'tb-line');

    for (const m of markers.points) {
      const on = board.colorAt(m.x, m.y) ?? 'empty';
      this._markShape(g, m.type, m.x, m.y, `tb-mark tb-on-${on}`);
    }

    for (const l of markers.labels) {
      const on = board.colorAt(l.x, l.y) ?? 'empty';
      this._labelText(g, l.x, l.y, l.text, `tb-label tb-on-${on}`);
    }


    // Ok/çizgi aracında seçilmiş başlangıç noktası
    if (view.pending) {
      el('circle', { cx: this.px(view.pending.x), cy: this.px(view.pending.y), r: CELL * 0.3, class: 'tb-pending' }, g);
    }

    this._drawGhost();
  }

  _markShape(g, type, x, y, cls) {
    const cx = this.px(x);
    const cy = this.px(y);
    const s = CELL * 0.22;
    if (type === 'triangle') el('path', { d: `M${cx} ${cy - s * 1.15}L${cx + s} ${cy + s * 0.6}L${cx - s} ${cy + s * 0.6}Z`, class: cls }, g);
    else if (type === 'square') el('rect', { x: cx - s * 0.85, y: cy - s * 0.85, width: s * 1.7, height: s * 1.7, class: cls }, g);
    else if (type === 'circle') el('circle', { cx, cy, r: s, class: cls }, g);
    else if (type === 'cross') el('path', { d: `M${cx - s} ${cy - s}L${cx + s} ${cy + s}M${cx + s} ${cy - s}L${cx - s} ${cy + s}`, class: cls }, g);
    else if (type === 'selected') el('rect', { x: cx - CELL / 2, y: cy - CELL / 2, width: CELL, height: CELL, class: 'tb-selected' }, g);
  }

  _labelText(g, x, y, text, cls) {
    const t = el('text', { x: this.px(x), y: this.px(y), class: `${cls}${text.length > 2 ? ' is-long' : ''}` }, g);
    t.textContent = text;
  }

  _line(g, type, from, to, cls) {
    el('line', {
      x1: this.px(from.x), y1: this.px(from.y), x2: this.px(to.x), y2: this.px(to.y),
      class: `${cls}${type === 'arrow' ? ' is-arrow' : ''}`,
      ...(type === 'arrow' ? { 'marker-end': 'url(#tb-arrowhead)' } : {}),
    }, g);
  }

  _pointFromEvent(e) {
    if (!this.size) return null;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    const x = Math.round((pt.x - MARGIN) / CELL);
    const y = Math.round((pt.y - MARGIN) / CELL);
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return null;
    return { x, y };
  }

  _move(e) {
    if (e.pointerType === 'touch') return;
    const p = this._pointFromEvent(e);
    const same = p && this.hover && p.x === this.hover.x && p.y === this.hover.y;
    if (same || (!p && !this.hover)) return;
    this.hover = p;
    this._drawGhost();
    this.handlers.onHover?.(p);
  }

  /**
   * AI analizi katmanı (tahta/analysis.js). null → temizle.
   * @param {{candidates:{x,y,tone,label,sub}[], ownership:Float32Array|null, pv:{x,y,color,n}[]|null}|null} ai
   */
  setAnalysis(ai) {
    const g = this.aiLayer;
    g.replaceChildren();
    if (!ai || !this.size || !this._view) return;
    const board = this._view.board;
    if (ai.ownership && ai.ownership.length === this.size * this.size) {
      for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) {
        const o = ai.ownership[y * this.size + x];
        if (Math.abs(o) < 0.2) continue;
        const side = CELL * (0.18 + 0.22 * Math.abs(o));
        el('rect', {
          x: this.px(x) - side / 2, y: this.px(y) - side / 2, width: side, height: side,
          class: `tb-own tb-own--${o > 0 ? 'black' : 'white'}`, opacity: (0.35 + 0.55 * Math.abs(o)).toFixed(2),
        }, g);
      }
    }
    for (const c of ai.candidates) {
      if (board.colorAt(c.x, c.y)) continue;
      const cx = this.px(c.x);
      const cy = this.px(c.y);
      el('circle', { cx, cy, r: CELL * 0.45, class: `tb-ai-cand is-${c.tone}` }, g);
      const t = el('text', { x: cx, y: cy - CELL * 0.08, class: 'tb-ai-cand-w' }, g);
      t.textContent = c.label;
      const s = el('text', { x: cx, y: cy + CELL * 0.22, class: 'tb-ai-cand-l' }, g);
      s.textContent = c.sub;
    }
    for (const p of ai.pv ?? []) {
      const cx = this.px(p.x);
      const cy = this.px(p.y);
      el('circle', { cx, cy, r: CELL * 0.47, fill: `url(#tb-${p.color})`, class: 'tb-ai-pv' }, g);
      const t = el('text', { x: cx, y: cy, class: `tb-num tb-on-${p.color}${p.n >= 10 ? ' is-long' : ''}` }, g);
      t.textContent = String(p.n);
    }
  }

  _drawGhost() {
    const g = this.ghostLayer;
    g.replaceChildren();
    const p = this.hover;
    if (!p || !this.ghost || !this._view) return;
    const occupied = this._view.board.colorAt(p.x, p.y);
    const cx = this.px(p.x);
    const cy = this.px(p.y);
    const on = occupied ?? 'empty';
    if (this.ghost.mark) {
      this._markShape(g, this.ghost.mark, p.x, p.y, `tb-mark tb-on-${on} tb-ghost-mark`);
      return;
    }
    if (this.ghost.label !== undefined) {
      if (!occupied) el('circle', { cx, cy, r: CELL * 0.36, class: 'tb-label-bg tb-ghost-mark' }, g);
      this._labelText(g, p.x, p.y, this.ghost.label, `tb-label tb-on-${on} tb-ghost-mark`);
      return;
    }
    if (this.ghost.line) {
      const start = this._view.pending;
      if (start && (start.x !== p.x || start.y !== p.y)) this._line(g, this.ghost.line, start, p, 'tb-line tb-ghost-mark');
      else el('circle', { cx, cy, r: CELL * 0.3, class: 'tb-pending tb-ghost-mark' }, g);
      return;
    }
    if (this.ghost.color === 'erase') {
      if (!occupied) return;
      const s = CELL * 0.2;
      el('path', { d: `M${cx - s} ${cy - s}L${cx + s} ${cy + s}M${cx + s} ${cy - s}L${cx - s} ${cy + s}`, class: 'tb-ghost-erase' }, g);
      return;
    }
    if (occupied && !this.ghost.replace) return;
    el('circle', { cx, cy, r: CELL * 0.47, fill: `url(#tb-${this.ghost.color})`, class: 'tb-ghost' }, g);
  }
}
