/**
 * tests/ladder.test.js — KataGo merdiven girdileri (core/ladder.js).
 * Çalıştır: node tests/ladder.test.js
 */
import { isLadderCaptured, ladderAttackerFirst, iterLadders } from '../core/ladder.js';
import { buildInputs, NET_CHANNELS, NET_SIZE } from '../core/kataFeatures.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'eşit değil'}: beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)}`); }

const B = 1, W = 2;
function board(size, stones) {
  const grid = new Int8Array(size * size);
  for (const [x, y, c] of stones) grid[y * size + x] = c;
  return grid;
}
const P = (x, y, size) => y * size + x;

// Merdiven başlangıcı: beyaz (2,6), siyah solda, altta ve sağ altta. Beyazın iki nefesi var;
// siyah üstten (2,5) atari ederse beyaz sağ üste doğru basamak basamak kaçar.
const START = [[2, 6, W], [1, 6, B], [2, 7, B], [3, 7, B]];
const STONE = [2, 6];

console.log('\n▶ Merdiven araması');

test('boş tahtada merdiven çalışır (saldıran önce)', () => {
  const g = board(9, START);
  const r = ladderAttackerFirst(g, 9, P(...STONE, 9));
  eq(r.captured, true);
  eq(r.working.join(), String(P(2, 5, 9)), 'yalnız üstten atari işler');
});

test('merdiven kırıcı taş varsa çalışmaz', () => {
  const g = board(9, [...START, [6, 2, W]]);
  eq(ladderAttackerFirst(g, 9, P(...STONE, 9)).captured, false);
});

test('kırıcı saldıranın taşıysa merdiven yine çalışır', () => {
  const g = board(9, [...START, [6, 2, B]]);
  eq(ladderAttackerFirst(g, 9, P(...STONE, 9)).captured, true);
});

test('atari: savunan kaçamıyorsa alınır, üç nefese çıkıyorsa alınmaz', () => {
  // Beyaz atari'de, tek nefesi (3,6); uzayınca iki nefes → merdiven sürer.
  const caught = board(9, [...START, [2, 5, B]]);
  eq(isLadderCaptured(caught, 9, P(...STONE, 9), true), true);
  // Tek nefesi (2,3) ve uzayınca üç nefes: kaçar.
  const free = board(9, [[2, 2, W], [1, 2, B], [2, 1, B], [3, 2, B]]);
  eq(isLadderCaptured(free, 9, P(2, 2, 9), true), false);
});

test('çok nefesli zincir merdivende değildir', () => {
  const g = board(9, [[4, 4, W]]);
  eq(ladderAttackerFirst(g, 9, P(4, 4, 9)).captured, false);
  eq(isLadderCaptured(g, 9, P(4, 4, 9), true), false);
});

test('iterLadders zincirin her taşını bildirir, işleyen hamleleri yalnız ilkinde', () => {
  // İki taşlı beyaz zincir, iki nefes, merdivende.
  const g = board(9, [[2, 2, W], [2, 3, W], [1, 2, B], [1, 3, B], [2, 1, B], [3, 2, B]]);
  const seen = [];
  iterLadders(g, 9, -1, (p, working) => seen.push([p, working.length]));
  const white = seen.filter(([p]) => g[p] === W);
  eq(white.length, 2, 'iki beyaz taş');
  eq(white[0][1] > 0, true, 'ilk taşta işleyen hamle');
  eq(white[1][1], 0, 'sonraki taşta boş liste');
});

console.log('\n▶ Ağ girdileri');

const at = (bin, x, y, ch) => bin[(y * NET_SIZE + x) * NET_CHANNELS + ch];

test('ladders kapalıyken kanallar sıfır (robot)', () => {
  const grid = board(9, START);
  const { bin } = buildInputs({ grid, size: 9, ko: -1, komi: 7, toPlay: B, history: [] });
  eq(at(bin, ...STONE, 14), 0);
});

test('kanal 14-17: merdivendeki rakip taş ve işleyen hamleler', () => {
  const grid = board(9, START);
  const pos = { grid, size: 9, ko: -1, komi: 7, toPlay: B, history: [], ladders: true };
  const { bin } = buildInputs(pos);
  eq(at(bin, ...STONE, 14), 1, 'şimdiki merdiven');
  eq(at(bin, ...STONE, 15), 1, 'önceki tahta yoksa şimdiki kullanılır');
  eq(at(bin, ...STONE, 16), 1);
  const w = ladderAttackerFirst(grid, 9, P(...STONE, 9)).working;
  eq(w.length, 1);
  for (const m of w) eq(at(bin, m % 9, (m / 9) | 0, 17), 1, 'işleyen hamle');
  // Sıra beyazdaysa merdivendeki taş kendi taşıdır: kanal 17 boş kalır.
  const own = buildInputs({ ...pos, toPlay: W });
  for (const m of w) eq(at(own.bin, m % 9, (m / 9) | 0, 17), 0);
  // Önceki tahtada merdiven yoksa 15 boş.
  const prev = buildInputs({ ...pos, prevGrids: [board(9, [[2, 6, W]]), board(9, [])] });
  eq(at(prev.bin, ...STONE, 15), 0);
  eq(at(prev.bin, ...STONE, 14), 1);
});

console.log(`\n${passed} geçti, ${failed} başarısız`);
if (failed) process.exit(1);
