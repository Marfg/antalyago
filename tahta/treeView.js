/**
 * tahta/treeView.js — hamle ağacı paneli.
 *
 * Yerleşim: sütun = derinlik (hamle sırası), satır = varyasyon. İlk çocuk
 * ebeveynle aynı satırda devam eder; diğer çocuklar aşağıda ilk boş satıra
 * iner. Büyük dosyalar (on binlerce düğüm) için yalnızca görünen pencere
 * çizilir.
 */

import { moveOf, hasSetup } from '../core/gameTree.js?v=2026-12-07.k3';

const NS = 'http://www.w3.org/2000/svg';
const DX = 26;      // sütun aralığı
const DY = 26;      // satır aralığı
const PAD = 18;
const R = 7.5;

function el(name, attrs = {}, parent = null) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

export class TreeView {
  /**
   * @param {HTMLElement} scroller  kaydırılabilir kap
   * @param {{onSelect:(node:object)=>void}} handlers
   */
  constructor(scroller, handlers) {
    this.scroller = scroller;
    this.handlers = handlers;
    this.spacer = document.createElement('div');
    this.spacer.className = 'tt-spacer';
    this.svg = el('svg', { class: 'tt-svg', 'aria-hidden': 'true' });
    this.spacer.appendChild(this.svg);
    scroller.appendChild(this.spacer);
    this.tree = null;
    this.current = null;
    this._frame = 0;
    scroller.addEventListener('scroll', () => this._schedule());
    new ResizeObserver(() => this._schedule()).observe(scroller);
    this.svg.addEventListener('click', e => {
      const id = e.target.closest?.('[data-i]')?.getAttribute('data-i');
      if (id !== null && id !== undefined) this.handlers.onSelect(this.nodes[Number(id)]);
    });
  }

  /** Ağaç yapısı değiştiğinde çağrılır. */
  setTree(tree) {
    this.tree = tree;
    this._layout();
  }

  _layout() {
    const size = this.tree.size;
    this.nodes = [];
    this.pos = new Map();      // node → index
    this.depth = [];
    this.row = [];
    this.parentIdx = [];
    this.kind = [];            // 'root' | 'black' | 'white' | 'setup' | 'empty'
    this.flags = [];           // 1: yorum, 2: ad, 4: ders adımı
    this.rows = [];            // satır → düğüm indeksleri (derinliğe göre sıralı)
    const rowEnd = [];         // satır → en büyük dolu derinlik

    const stack = [[this.tree.root, 0, 0, -1]];
    let maxDepth = 0;
    while (stack.length) {
      const [node, depth, row, parent] = stack.pop();
      const i = this.nodes.length;
      this.nodes.push(node);
      this.pos.set(node, i);
      this.depth.push(depth);
      this.row.push(row);
      this.parentIdx.push(parent);
      const m = moveOf(node, size);
      this.kind.push(parent === -1 ? 'root' : m ? m.color : hasSetup(node) ? 'setup' : 'empty');
      this.flags.push((node.props.C ? 1 : 0) | (node.props.N ? 2 : 0) | (node.props.AGST ? 4 : 0));
      (this.rows[row] ??= []).push(i);
      rowEnd[row] = depth;
      if (depth > maxDepth) maxDepth = depth;

      // Çocukları ters sırayla yığına koy ki ilk çocuk önce işlensin.
      // Satır seçimi çocuk işlenirken yapılır; burada yer tutucu.
      for (let k = node.children.length - 1; k >= 0; k--) stack.push([node.children[k], depth + 1, k === 0 ? row : null, i]);
      // null satırlar, yığının tepesine çıktıkları anda (önceki kardeşin alt
      // ağacı bittikten sonra) atanır; böylece o alt ağacın satırları görülür.
      this._fixPending(stack, rowEnd);
    }
    this.maxDepth = maxDepth;
    this.rowCount = this.rows.length;
    const w = PAD * 2 + maxDepth * DX;
    const h = PAD * 2 + (this.rowCount - 1) * DY;
    this.spacer.style.width = `${w}px`;
    this.spacer.style.height = `${h}px`;
    this._schedule();
  }

  // Yığının tepesindeki öğenin satırı yoksa ata. (İlk çocuk dışındakiler.)
  _fixPending(stack, rowEnd) {
    const top = stack[stack.length - 1];
    if (top && top[2] === null) this._assignRow(top, rowEnd);
  }

  _assignRow(item, rowEnd) {
    const depth = item[1];
    const parentRow = this.row[item[3]];
    let r = parentRow + 1;
    while (rowEnd[r] !== undefined && rowEnd[r] >= depth - 1) r++;
    item[2] = r;
  }

  /** Düğümün yorum/ad işareti değiştiğinde (yerleşim aynı kalır). */
  updateFlags(node) {
    const i = this.pos?.get(node);
    if (i === undefined) return;
    this.flags[i] = (node.props.C ? 1 : 0) | (node.props.N ? 2 : 0) | (node.props.AGST ? 4 : 0);
    this._schedule();
  }

  setCurrent(node) {
    this.current = node;
    this.onPath = new Set();
    for (let n = node; n; n = n.parent) this.onPath.add(n);
    this._scrollIntoView(node);
    this._render();
  }

  _xy(i) {
    return [PAD + this.depth[i] * DX, PAD + this.row[i] * DY];
  }

  _scrollIntoView(node) {
    const i = this.pos?.get(node);
    if (i === undefined) return;
    const [x, y] = this._xy(i);
    const s = this.scroller;
    const mx = Math.min(80, s.clientWidth / 3);
    const my = Math.min(40, s.clientHeight / 3);
    if (x < s.scrollLeft + mx) s.scrollLeft = Math.max(0, x - mx * 2);
    else if (x > s.scrollLeft + s.clientWidth - mx) s.scrollLeft = x - s.clientWidth + mx * 2;
    if (y < s.scrollTop + my) s.scrollTop = Math.max(0, y - my * 2);
    else if (y > s.scrollTop + s.clientHeight - my) s.scrollTop = y - s.clientHeight + my * 2;
  }

  _schedule() {
    if (this._frame) return;
    this._frame = requestAnimationFrame(() => { this._frame = 0; this._render(); });
  }

  _render() {
    if (!this.tree || !this.nodes) return;
    const s = this.scroller;
    const x0 = s.scrollLeft - DX * 2;
    const x1 = s.scrollLeft + s.clientWidth + DX * 2;
    const y0 = s.scrollTop - DY * 2;
    const y1 = s.scrollTop + s.clientHeight + DY * 2;
    const d0 = Math.max(0, Math.floor((x0 - PAD) / DX));
    const d1 = Math.ceil((x1 - PAD) / DX);
    const r0 = Math.max(0, Math.floor((y0 - PAD) / DY));
    const r1 = Math.min(this.rowCount - 1, Math.ceil((y1 - PAD) / DY));

    this.svg.setAttribute('width', this.spacer.style.width);
    this.svg.setAttribute('height', this.spacer.style.height);
    const svg = this.svg;
    svg.replaceChildren();

    // Derinlik cetveli (her 10 hamlede bir)
    const ruler = el('g', { class: 'tt-ruler' }, svg);
    for (let d = Math.ceil(d0 / 10) * 10; d <= d1; d += 10) {
      if (d === 0) continue;
      const t = el('text', { x: PAD + d * DX, y: Math.max(10, s.scrollTop + 10) }, ruler);
      t.textContent = String(d);
    }

    const edges = el('g', { class: 'tt-edges' }, svg);
    const edgesOn = el('g', { class: 'tt-edges is-path' }, svg);
    const nodesG = el('g', { class: 'tt-nodes' }, svg);
    const visible = [];
    // Görünen satırlardaki görünen düğümler. Bağlantı çizgisi yukarıdaki
    // ebeveyne uzanabildiği için görünen bölgenin altındaki satırlar da taranır
    // (ebeveyni görünen pencerede olan dallar).
    const rEnd = Math.min(this.rowCount - 1, r1 + 400);
    for (let r = r0; r <= rEnd; r++) {
      const list = this.rows[r];
      if (!list) continue;
      // derinliğe göre sıralı → ikili arama
      let lo = 0;
      let hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (this.depth[list[mid]] < d0) lo = mid + 1; else hi = mid; }
      for (let k = lo; k < list.length && this.depth[list[k]] <= d1; k++) {
        const i = list[k];
        if (r > r1) {
          // Yalnızca dalın ilk düğümü, ebeveyni görünürse çizgi için gerekir.
          const p = this.parentIdx[i];
          if (p === -1 || this.row[p] === r || this.row[p] > r1) continue;
          this._edge(i, edges, edgesOn);
          continue;
        }
        visible.push(i);
      }
    }

    for (const i of visible) if (this.parentIdx[i] !== -1) this._edge(i, edges, edgesOn);
    for (const i of visible) this._node(i, nodesG);
  }

  _edge(i, g, gOn) {
    const p = this.parentIdx[i];
    const [x, y] = this._xy(i);
    const [px, py] = this._xy(p);
    const on = this.onPath.has(this.nodes[i]);
    const d = py === y ? `M${px} ${py}H${x}` : `M${px} ${py}V${y - DY / 2}L${x} ${y}`;
    el('path', { d }, on ? gOn : g);
  }

  _node(i, g) {
    const [x, y] = this._xy(i);
    const kind = this.kind[i];
    const node = this.nodes[i];
    const cls = `tt-node tt-node--${kind}${node === this.current ? ' is-current' : ''}${this.onPath.has(node) ? ' is-path' : ''}`;
    const grp = el('g', { class: cls, 'data-i': String(i) }, g);
    if (node === this.current) el('circle', { cx: x, cy: y, r: R + 4.5, class: 'tt-ring' }, grp);
    if (kind === 'setup' || kind === 'root') {
      el('rect', { x: x - R + 1, y: y - R + 1, width: (R - 1) * 2, height: (R - 1) * 2, rx: 2.5, class: 'tt-shape' }, grp);
    } else {
      el('circle', { cx: x, cy: y, r: R, class: 'tt-shape' }, grp);
    }
    if (this.flags[i] & 4) el('rect', { x: x - R - 3, y: y + R + 1.5, width: (R + 3) * 2, height: 3, rx: 1.5, class: 'tt-step' }, grp);
    if (this.flags[i] & 1) el('circle', { cx: x + R * 0.85, cy: y - R * 0.85, r: 2.6, class: 'tt-comment' }, grp);
    el('rect', { x: x - DX / 2, y: y - DY / 2, width: DX, height: DY, class: 'tt-hit' }, grp);
  }
}
