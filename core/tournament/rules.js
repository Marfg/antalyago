/**
 * core/tournament/rules.js
 *
 * Turnuva maçının Go kuralları: sıra, boş kesişim, taş alma, intihar yasağı,
 * basit ko ve Çin tipi alan sayımı. Robot ve ders motorlarından bağımsızdır,
 * çünkü sunucu paketine robot araması ya da sahne kodu girmemelidir.
 *
 * Koordinat: x sütun (soldan), y satır (üstten). Tahta Int8Array, 0 boş.
 * Basit ko: tek taş alıp hemen geri alınabilecek noktaya hemen oynamak yasak.
 * Daha uzun döngü (daha önce görülmüş bir konumun tekrarı) reddedilmez,
 * `repeated: true` ile işaretlenir; maç hakem incelemesi açar.
 */

export const EMPTY = 0, BLACK = 1, WHITE = 2;
export const opponent = color => 3 - color;
export const colorName = color => (color === BLACK ? 'black' : 'white');

const neighborCache = new Map();
export function neighbors(size) {
  if (neighborCache.has(size)) return neighborCache.get(size);
  const list = [];
  for (let p = 0; p < size * size; p++) {
    const x = p % size, y = (p / size) | 0, n = [];
    if (x > 0) n.push(p - 1);
    if (x < size - 1) n.push(p + 1);
    if (y > 0) n.push(p - size);
    if (y < size - 1) n.push(p + size);
    list.push(n);
  }
  neighborCache.set(size, list);
  return list;
}

export const pointOf = (size, x, y) => y * size + x;
export const xyOf = (size, p) => ({ x: p % size, y: (p / size) | 0 });
export const positionKey = grid => grid.join('');

export function groupOf(grid, size, start) {
  const nbr = neighbors(size), color = grid[start];
  const stones = [start], seen = new Set(stones);
  let liberties = 0;
  const libs = new Set();
  for (let i = 0; i < stones.length; i++) {
    for (const n of nbr[stones[i]]) {
      if (grid[n] === EMPTY) { if (!libs.has(n)) { libs.add(n); liberties++; } }
      else if (grid[n] === color && !seen.has(n)) { seen.add(n); stones.push(n); }
    }
  }
  return { stones, liberties };
}

export function createBoard(size = 9) {
  const grid = new Int8Array(size * size);
  return { size, grid, ko: -1, history: new Set([positionKey(grid)]) };
}

/**
 * Hamleyi dener; tahtayı değiştirmez.
 * @returns {{ok:false, reason:string} | {ok:true, grid, ko, captured:number[], repeated:boolean}}
 */
export function tryMove(board, color, x, y) {
  const { size, grid } = board;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    return { ok: false, reason: 'OUT_OF_BOUNDS' };
  }
  const p = pointOf(size, x, y);
  if (grid[p] !== EMPTY) return { ok: false, reason: 'OCCUPIED' };
  if (p === board.ko) return { ok: false, reason: 'KO' };
  const next = Int8Array.from(grid);
  next[p] = color;
  const captured = [];
  for (const n of neighbors(size)[p]) {
    if (next[n] !== opponent(color)) continue;
    const g = groupOf(next, size, n);
    if (g.liberties === 0) for (const s of g.stones) { next[s] = EMPTY; captured.push(s); }
  }
  const own = groupOf(next, size, p);
  if (own.liberties === 0) return { ok: false, reason: 'SUICIDE' };
  const ko = captured.length === 1 && own.stones.length === 1 && own.liberties === 1 ? captured[0] : -1;
  return { ok: true, grid: next, ko, captured, repeated: board.history.has(positionKey(next)) };
}

/** Kabul edilmiş hamleyi tahtaya işler. */
export function commitMove(board, result) {
  board.grid = result.grid;
  board.ko = result.ko;
  board.history.add(positionKey(result.grid));
}

export function commitPass(board) { board.ko = -1; }

/**
 * Alan sayımı: canlı taşlar + yalnız bir rengin çevrelediği boş bölgeler.
 * Ölü taşlar önce kaldırılır. İki renge değen bölge tarafsızdır, sayılmaz.
 */
export function areaScore(grid, size, dead = new Set()) {
  const nbr = neighbors(size);
  const b = Int8Array.from(grid);
  for (const p of dead) b[p] = EMPTY;
  const seen = new Uint8Array(b.length);
  const blackArea = [], whiteArea = [], dame = [];
  let blackStones = 0, whiteStones = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === BLACK) { blackStones++; continue; }
    if (b[i] === WHITE) { whiteStones++; continue; }
    if (seen[i]) continue;
    const region = [i];
    let touchB = false, touchW = false;
    seen[i] = 1;
    for (let k = 0; k < region.length; k++) {
      for (const n of nbr[region[k]]) {
        if (b[n] === BLACK) touchB = true;
        else if (b[n] === WHITE) touchW = true;
        else if (!seen[n]) { seen[n] = 1; region.push(n); }
      }
    }
    if (touchB && !touchW) blackArea.push(...region);
    else if (touchW && !touchB) whiteArea.push(...region);
    else dame.push(...region);
  }
  return {
    black: blackStones + blackArea.length,
    white: whiteStones + whiteArea.length,
    blackArea, whiteArea, dame,
  };
}

/**
 * Sayım için tahta "bitmiş" mi? İki pastan sonra çocuklara ipucu vermek için:
 *  - open: iki renge de değen boş bölgelerdeki sınır noktaları. Bölge küçükse
 *    (≤ 6) hepsi, büyükse sınırın kısa tarafı (açık kapı) gösterilir. Bu
 *    noktalar alan sayımında kimseye yazılmaz.
 *  - atari: ölü işaretlenmemiş, tek nefesi kalmış gruplar ve o nefes.
 * Karar vermez; yalnız oyunculara "oyuna devam edip kapatın" demek içindir.
 */
export function countingIssues(grid, size, dead = new Set()) {
  const nbr = neighbors(size);
  const b = Int8Array.from(grid);
  for (const p of dead) b[p] = EMPTY;
  const seen = new Uint8Array(b.length);
  const open = new Set();
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== EMPTY || seen[i]) continue;
    const region = [i];
    seen[i] = 1;
    const nearB = new Set(), nearW = new Set();
    for (let k = 0; k < region.length; k++) {
      const q = region[k];
      for (const n of nbr[q]) {
        if (b[n] === BLACK) nearB.add(q);
        else if (b[n] === WHITE) nearW.add(q);
        else if (!seen[n]) { seen[n] = 1; region.push(n); }
      }
    }
    if (!nearB.size || !nearW.size) continue;
    const pick = region.length <= 6 ? region : (nearB.size <= nearW.size ? [...nearB] : [...nearW]);
    pick.forEach(p => open.add(p));
  }
  const atari = [];
  const done = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    if (b[i] === EMPTY || done[i]) continue;
    const g = groupOf(b, size, i);
    g.stones.forEach(s => { done[s] = 1; });
    if (g.liberties !== 1) continue;
    const liberty = g.stones.flatMap(s => nbr[s]).find(n => b[n] === EMPTY);
    atari.push({ color: b[i], stones: g.stones, liberty });
  }
  return { complete: open.size === 0 && atari.length === 0, open: [...open].sort((a, c) => a - c), atari };
}

/** Alan puanı ve komiden sonucu çıkarır. Komi yarımlı olduğu için beraberlik olmaz. */
export function decideByScore(black, white, komi) {
  const whiteTotal = white + komi;
  return { winner: black > whiteTotal ? BLACK : WHITE, black, white: whiteTotal, margin: Math.abs(black - whiteTotal) };
}
