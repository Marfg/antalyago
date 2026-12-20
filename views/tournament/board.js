/**
 * views/tournament/board.js
 *
 * 9×9 SVG tahta. Oyuncu, izleyici ve öğretmen aynı çizimi kullanır; hepsi
 * aynı 81 kesişimi görür. Dokunma alanı her kesişimde hücre boyundadır.
 * Satır 0 üstte; koordinat harfleri A–J (I yok), sayılar alttan 1–9.
 */

const NS = 'http://www.w3.org/2000/svg';
const LETTERS = 'ABCDEFGHJ';
export const coordName = (x, y, size = 9) => `${LETTERS[x]}${size - y}`;

function el(name, attrs = {}) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

/**
 * @param {HTMLElement} host
 * @param {object} s  {grid:string|number[], size, lastMove, dead:[{x,y}], blackArea, whiteArea, onTap(x,y), hoverColor}
 */
export function renderBoard(host, s) {
  const size = s.size || 9;
  const pad = 30, cell = 40, span = cell * (size - 1), full = span + pad * 2;
  const svg = el('svg', { viewBox: `0 0 ${full} ${full}`, class: 'tb-board', role: 'img', 'aria-label': s.label || 'Go tahtası, 9 × 9' });
  svg.append(el('rect', { x: 0, y: 0, width: full, height: full, rx: 10, class: 'tb-wood' }));
  for (let i = 0; i < size; i++) {
    const p = pad + i * cell;
    svg.append(el('line', { x1: pad, y1: p, x2: pad + span, y2: p, class: 'tb-line' }));
    svg.append(el('line', { x1: p, y1: pad, x2: p, y2: pad + span, class: 'tb-line' }));
    const lx = el('text', { x: p, y: full - 8, class: 'tb-coord' }); lx.textContent = LETTERS[i];
    const ly = el('text', { x: 11, y: p + 4, class: 'tb-coord' }); ly.textContent = String(size - i);
    svg.append(lx, ly);
  }
  for (const [x, y] of [[2, 2], [6, 2], [4, 4], [2, 6], [6, 6]]) svg.append(el('circle', { cx: pad + x * cell, cy: pad + y * cell, r: 3.2, class: 'tb-star' }));

  const grid = typeof s.grid === 'string' ? [...s.grid].map(Number) : (s.grid || []);
  const key = (x, y) => `${x},${y}`;
  const dead = new Set((s.dead || []).map(p => key(p.x, p.y)));
  for (const [list, cls] of [[s.blackArea, 'tb-area-b'], [s.whiteArea, 'tb-area-w']]) {
    for (const p of list || []) svg.append(el('rect', { x: pad + p.x * cell - 7, y: pad + p.y * cell - 7, width: 14, height: 14, class: cls }));
  }
  grid.forEach((c, i) => {
    if (!c) return;
    const x = i % size, y = Math.floor(i / size);
    const g = el('g', { class: `tb-stone ${c === 1 ? 'tb-b' : 'tb-w'}${dead.has(key(x, y)) ? ' tb-dead' : ''}` });
    g.append(el('circle', { cx: pad + x * cell + 1.5, cy: pad + y * cell + 2.5, r: 18.5, class: 'tb-shadow' }));
    g.append(el('circle', { cx: pad + x * cell, cy: pad + y * cell, r: 18.5 }));
    svg.append(g);
  });
  // Sayım ipuçları: sınırı açık noktalar ve tek nefesi kalmış grubun nefesi.
  for (const p of s.hints || []) {
    svg.append(el('circle', { cx: pad + p.x * cell, cy: pad + p.y * cell, r: 9, class: 'tb-hint' }));
  }
  const lm = s.lastMove;
  if (lm && !lm.pass && lm.x !== undefined) {
    svg.append(el('circle', { cx: pad + lm.x * cell, cy: pad + lm.y * cell, r: 6.5, class: lm.color === 'black' ? 'tb-last-on-b' : 'tb-last-on-w' }));
  }
  if (s.onTap) {
    svg.classList.add('tb-interactive');
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const hit = el('rect', { x: pad + x * cell - cell / 2, y: pad + y * cell - cell / 2, width: cell, height: cell, rx: cell / 2, class: `tb-hit${s.hoverColor ? ` tb-hover-${s.hoverColor}` : ''}`, tabindex: -1 });
        hit.setAttribute('aria-label', coordName(x, y, size));
        hit.addEventListener('click', () => s.onTap(x, y));
        svg.append(hit);
      }
    }
  }
  host.replaceChildren(svg);
}
