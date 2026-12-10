/**
 * core/robotScoring.js
 *
 * Robot oyununun sayım çekirdeği. Saf: DOM, worker ve ağ bilmez.
 *
 *  • areaScore     — alan sayımı. Kapalı bölge kuralla sayılır; sınırı
 *                    kapanmamış bölgede (iki renge de değen boşluk) her nokta
 *                    sahiplik haritasına göre verilir, emin olunmayan ya da
 *                    iki renge değen nokta nötr (dame) kalır. Böylece oyuncu
 *                    sınırı kapatmadan pas geçtiğinde koca bir alan boşa gitmez.
 *  • deadGroups    — sahiplik haritasından ölü grup önerisi.
 *  • playoutOwnership — ağ yoksa ya da zamanında yanıt vermezse kullanılan
 *                    Monte Carlo sahiplik tahmini (9×9'da ~100 ms).
 *
 * Sahiplik dizisi: nokta başına -1..1, siyah +.
 */

export const BLACK = 1;
export const WHITE = 2;

/** Sahiplik bu eşiği aşacak kadar rakibe aitse grup ölü sayılır. */
export const DEAD_THRESHOLD = 0.5;
/** Sınırı açık bölgede boş nokta ancak bu kadar eminse alana yazılır. */
export const OPEN_BORDER_THRESHOLD = 0.6;

const neighborCache = new Map();
function neighbors(size) {
  let table = neighborCache.get(size);
  if (table) return table;
  table = [];
  for (let p = 0; p < size * size; p++) {
    const x = p % size, y = (p / size) | 0, list = [];
    if (x > 0) list.push(p - 1);
    if (x < size - 1) list.push(p + 1);
    if (y > 0) list.push(p - size);
    if (y < size - 1) list.push(p + size);
    table.push(list);
  }
  neighborCache.set(size, table);
  return table;
}

/** Aynı renkten bağlı taşlar. */
function groupOf(grid, nbr, point) {
  const color = grid[point], group = [point], seen = new Set(group);
  for (let i = 0; i < group.length; i++) {
    for (const n of nbr[group[i]]) if (grid[n] === color && !seen.has(n)) { seen.add(n); group.push(n); }
  }
  return group;
}

/**
 * Sahiplik haritasına göre ölü taşlar (nokta kümesi). Grubun ortalama
 * sahipliği rakip tarafa DEAD_THRESHOLD'dan fazla eğikse grup ölüdür.
 *
 * `arbiter` (isteğe bağlı) ikinci görüş verir: ağın kararsız kaldığı
 * (|ortalama| < eşik) gruplar için çağrılır, bir kez. Örneğin rakibin geniş,
 * kapanmamış alanındaki tek taş: sırası gelen için ağ "belki yaşar" der,
 * rastgele oyun sonları ise taşın kurtulamadığını gösterir. Ağın emin olduğu
 * kararlar değişmez.
 */
export function deadGroups(grid, size, ownership, arbiter = null) {
  const dead = new Set();
  if (!ownership) return dead;
  const nbr = neighbors(size), seen = new Uint8Array(grid.length);
  const meanOf = (map, group) => group.reduce((sum, stone) => sum + map[stone], 0) / group.length;
  const against = (color, mean) => (color === BLACK ? -mean : mean);   // rakip tarafa eğim
  const unsure = [];
  for (let point = 0; point < grid.length; point++) {
    const color = grid[point];
    if (!color || seen[point]) continue;
    const group = groupOf(grid, nbr, point);
    group.forEach(stone => { seen[stone] = 1; });
    const lean = against(color, meanOf(ownership, group));
    if (lean > DEAD_THRESHOLD) group.forEach(stone => dead.add(stone));
    else if (lean > -DEAD_THRESHOLD) unsure.push({ color, group });
  }
  if (unsure.length && arbiter) {
    const second = arbiter();
    for (const { color, group } of unsure) {
      if (against(color, meanOf(second, group)) > DEAD_THRESHOLD) group.forEach(stone => dead.add(stone));
    }
  }
  return dead;
}

/**
 * Alan sayımı: taş + bölge. Ölü taşlar önce kaldırılır.
 * @returns {{black, white, blackTerritory:number[], whiteTerritory:number[], dame:number[]}}
 */
export function areaScore(grid, size, dead = new Set(), ownership = null) {
  const nbr = neighbors(size);
  const board = Int8Array.from(grid);
  for (const point of dead) board[point] = 0;
  const seen = new Uint8Array(board.length);
  const blackTerritory = [], whiteTerritory = [], dame = [];
  let black = 0, white = 0;
  for (let i = 0; i < board.length; i++) {
    if (board[i] === BLACK) { black++; continue; }
    if (board[i] === WHITE) { white++; continue; }
    if (seen[i]) continue;
    const region = [i];
    let touchesBlack = false, touchesWhite = false, disputed = false;
    seen[i] = 1;
    for (let k = 0; k < region.length; k++) {
      for (const n of nbr[region[k]]) {
        if (board[n] === BLACK) { touchesBlack = true; if (ownership && ownership[n] < -DEAD_THRESHOLD) disputed = true; }
        else if (board[n] === WHITE) { touchesWhite = true; if (ownership && ownership[n] > DEAD_THRESHOLD) disputed = true; }
        else if (!seen[n]) { seen[n] = 1; region.push(n); }
      }
    }
    if (touchesBlack && !touchesWhite) { blackTerritory.push(...region); continue; }
    if (touchesWhite && !touchesBlack) { whiteTerritory.push(...region); continue; }
    // Sınırı açık (ya da hiç taşa değmeyen) bölge: nokta nokta sahipliğe bak.
    // Oyuncu haritanın ölü dediği bir grubu canlı saydıysa (disputed) harita
    // bu bölgede geçersizdir: kurala döner, bölge nötr kalır.
    const map = disputed ? null : ownership;
    for (const point of region) {
      const own = map ? map[point] : 0;
      const nextTo = color => nbr[point].some(n => board[n] === color);
      if (own >= OPEN_BORDER_THRESHOLD && !nextTo(WHITE)) blackTerritory.push(point);
      else if (own <= -OPEN_BORDER_THRESHOLD && !nextTo(BLACK)) whiteTerritory.push(point);
      else dame.push(point);
    }
  }
  black += blackTerritory.length;
  white += whiteTerritory.length;
  return { black, white, blackTerritory, whiteTerritory, dame };
}

/* ── Monte Carlo yedeği ─────────────────────────────────────────────────── */

/** Tohumlu, hızlı RNG (mulberry32): testler tekrarlanabilir olsun. */
export function seededRng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Grubun farklı nefesleri, en fazla `limit` tane. */
function libertiesOf(board, nbr, group, limit = 2) {
  const libs = [];
  for (const stone of group) for (const n of nbr[stone]) {
    if (!board[n] && !libs.includes(n)) { libs.push(n); if (libs.length >= limit) return libs; }
  }
  return libs;
}

/**
 * Yerinde oynar. Yasadışıysa (ko, intihar) ya da alım yapmadan iki+ taşlık
 * grubu atariye sokuyorsa tahtayı geri alır ve -2 döner; yoksa yeni ko noktası.
 * Kendini atariye sokmayı reddetmek, rastgele oyunların canlı grupları kendi
 * nefesini doldurarak öldürmesini önler.
 */
function tryPlay(board, nbr, point, color, ko) {
  if (point === ko || board[point]) return -2;
  board[point] = color;
  const enemy = 3 - color;
  let captured = 0, lastCaptured = -1;
  for (const n of nbr[point]) {
    if (board[n] !== enemy) continue;
    const group = groupOf(board, nbr, n);
    if (libertiesOf(board, nbr, group, 1).length) continue;
    for (const stone of group) board[stone] = 0;
    captured += group.length;
    lastCaptured = group[0];
  }
  const own = groupOf(board, nbr, point);
  const libs = libertiesOf(board, nbr, own, 2).length;
  if (!libs || (!captured && libs === 1 && own.length >= 2)) { board[point] = 0; return -2; }
  return captured === 1 && own.length === 1 ? lastCaptured : -1;
}

/** Dört komşusu da kendi rengi: rastgele oyunda doldurulmaz. */
function isEye(board, nbr, point, color) {
  for (const n of nbr[point]) if (board[n] !== color) return false;
  return true;
}

/** Son hamleye göre acil noktalar: atarideki rakibi al, atarideki kendi grubunu kaçır. */
function urgentPoints(board, nbr, last, color) {
  if (last < 0 || !board[last]) return [];
  const points = [];
  if (board[last] !== color) {
    const libs = libertiesOf(board, nbr, groupOf(board, nbr, last), 2);
    if (libs.length === 1) points.push(libs[0]);
  }
  for (const n of nbr[last]) {
    if (board[n] !== color) continue;
    const libs = libertiesOf(board, nbr, groupOf(board, nbr, n), 2);
    if (libs.length === 1) points.push(libs[0]);
  }
  return points;
}

function playout(start, nbr, toPlay, ko, rng, out) {
  const board = Int8Array.from(start);
  const empties = [];
  for (let p = 0; p < board.length; p++) if (!board[p]) empties.push(p);
  let color = toPlay, passes = 0, moves = 0, last = -1;
  const limit = board.length * 3;
  while (passes < 2 && moves < limit) {
    let played = -1;
    for (const point of urgentPoints(board, nbr, last, color)) {
      const next = tryPlay(board, nbr, point, color, ko);
      if (next !== -2) { ko = next; played = point; break; }
    }
    // Boşlar listesinden rastgele dene; oynanamayanı sona it.
    for (let end = empties.length; played < 0 && end > 0; end--) {
      const pick = (rng() * end) | 0;
      const point = empties[pick];
      const next = board[point] || isEye(board, nbr, point, color) ? -2 : tryPlay(board, nbr, point, color, ko);
      if (next === -2) { empties[pick] = empties[end - 1]; empties[end - 1] = point; continue; }
      ko = next;
      played = point;
    }
    if (played >= 0) {
      passes = 0;
      moves++;
      // Boşlar listesini güncelle (alınan taşlar yeniden boş).
      empties.length = 0;
      for (let p = 0; p < board.length; p++) if (!board[p]) empties.push(p);
    } else { passes++; ko = -1; }
    last = played;
    color = 3 - color;
  }
  for (let p = 0; p < board.length; p++) {
    let c = board[p];
    if (!c) {
      const around = nbr[p].map(n => board[n]);
      c = around.every(v => v === BLACK) ? BLACK : around.every(v => v === WHITE) ? WHITE : 0;
    }
    if (c === BLACK) out[p] += 1; else if (c === WHITE) out[p] -= 1;
  }
}

/**
 * Rastgele oyun sonlarından sahiplik tahmini. Ağ kadar iyi değildir (seki ve
 * ince şekillerde yanılabilir) ama oyun sonu konumlarında ölü taşları güvenilir
 * bulur ve hiçbir zaman beklemez.
 * @param {{grid, size, ko?, toPlay?}} position
 * @param {{playouts?:number, budgetMs?:number, rng?:()=>number}} [options]
 */
export function playoutOwnership(position, { playouts = 400, budgetMs = 250, rng = seededRng(7) } = {}) {
  const { grid, size } = position;
  const nbr = neighbors(size);
  const sum = new Float32Array(grid.length);
  const start = Date.now();
  let done = 0;
  while (done < playouts) {
    playout(grid, nbr, position.toPlay || BLACK, position.ko ?? -1, rng, sum);
    done++;
    if (done >= 32 && Date.now() - start > budgetMs) break;
  }
  for (let p = 0; p < sum.length; p++) sum[p] /= done;
  return sum;
}
