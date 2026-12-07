/**
 * tests/scratchBoard.test.js — Sınıf Sahnesi canlı varyasyon tahtası.
 * Çalıştır: node tests/scratchBoard.test.js
 */
import { GameTree } from '../core/gameTree.js';
import { ScratchBoard } from '../core/scratchBoard.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'eşit değil'}: beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)}`); }

console.log('\n▶ Karalama tahtası');

test('ağaca dokunmaz, kural uygular, sıfırlanır', () => {
  const g = GameTree.empty(9);
  const node = g.play(g.root, 4, 4).node;
  const s = g.stateAt(node);
  const scratch = new ScratchBoard(s.board, s.nextColor);
  eq(scratch.play(4, 6).ok, true);
  eq(scratch.board.colorAt(4, 6), 'white');
  eq(scratch.numbers.get('4,6'), 1);
  eq(scratch.play(4, 6).reason, 'OCCUPIED');
  eq(g.stateAt(node).board.colorAt(4, 6), null, 'ağaçtaki konum değişmedi');
  eq(node.children.length, 0);
  scratch.reset();
  eq(scratch.board.colorAt(4, 6), null);
  eq(scratch.nextColor, 'white');
});

test('taş alır', () => {
  const g = GameTree.empty(9);
  let n = g.root;
  for (const [x, y] of [[1, 0], [0, 0]]) n = g.play(n, x, y).node;   // B b1, W a1
  const s = g.stateAt(n);
  const scratch = new ScratchBoard(s.board, s.nextColor);
  const r = scratch.play(0, 1);                                      // B a2: a1 alınır
  eq(r.ok, true);
  eq(r.captured.length, 1);
  eq(scratch.board.colorAt(0, 0), null);
});

console.log(`\n${passed} geçti, ${failed} başarısız`);
if (failed) process.exit(1);
