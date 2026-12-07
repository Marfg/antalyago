/**
 * tests/analysisSearch.test.js — SGF Editörü AI analizi araması (sahte ağla).
 * Çalıştır: node tests/analysisSearch.test.js
 */
import { analyzePosition, winrateLoss } from '../core/analysisSearch.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

const SIZE = 5;
function emptyPosition(toPlay = 1) {
  return { grid: new Int8Array(SIZE * SIZE), size: SIZE, ko: -1, komi: 0.5, toPlay, history: [] };
}

/* Sahte ağ: merkez (12) siyah için iyi. Politika düz, değer siyahın merkezde taşı varsa yüksek. */
function fakeEval(positions) {
  return Promise.resolve(positions.map(p => {
    const policy = new Float32Array(SIZE * SIZE + 1).fill(1 / (SIZE * SIZE + 1));
    const blackCenter = p.grid[12] === 1;
    const black = blackCenter ? 0.8 : 0.45;
    return {
      policy,
      winrate: p.toPlay === 1 ? black : 1 - black,
      lead: (p.toPlay === 1 ? 1 : -1) * (blackCenter ? 4 : -1),
      ownership: new Float32Array(SIZE * SIZE),
    };
  }));
}

console.log('\n▶ Analiz araması');

await test('ziyaret sınırı, sıralı adaylar, PV', async () => {
  let calls = 0;
  const r = await analyzePosition(emptyPosition(), ps => { calls++; return fakeEval(ps); }, { maxVisits: 120, batch: 8 });
  assert(r.visits >= 110 && r.visits <= 120, `ziyaret ${r.visits}`);
  assert(calls < 40, `toplu değerlendirme: ${calls} çağrı`);
  for (let i = 1; i < r.moves.length; i++) assert(r.moves[i - 1].visits >= r.moves[i].visits, 'ziyarete göre sıralı');
  const best = r.moves[0];
  assert(best.x === 2 && best.y === 2, `en iyi hamle merkez olmalı: ${JSON.stringify(best)}`);
  assert(best.pv.length >= 1 && best.pv[0].x === 2, 'PV adayın kendisiyle başlar');
});

await test('değerler siyah açısından (beyaz sırasında da)', async () => {
  const r = await analyzePosition(emptyPosition(2), fakeEval, { maxVisits: 60 });
  // Beyaz merkezi alırsa siyah merkez taşı yok: siyah %45.
  assert(Math.abs(r.moves[0].winrate - 0.45) < 0.2, `beyaz hamlesinden sonra siyah ~%45: ${r.moves[0].winrate}`);
  assert(r.winrate > 0 && r.winrate < 1);
});

await test('durdurma ve ara güncellemeler', async () => {
  let updates = 0;
  let stop = false;
  const r = await analyzePosition(emptyPosition(), async ps => { const out = await fakeEval(ps); await new Promise(res => setTimeout(res, 5)); return out; }, {
    maxVisits: 10_000, updateEvery: 10,
    onUpdate: () => { updates++; if (updates >= 3) stop = true; },
    shouldStop: () => stop,
  });
  assert(updates >= 3, 'ara güncelleme gelir');
  assert(r.visits < 10_000, 'durdurulunca biter');
});

await test('kayıp hamleyi yapan açısından', () => {
  assert(Math.abs(winrateLoss('black', 0.6, 0.4) - 0.2) < 1e-9);
  assert(Math.abs(winrateLoss('white', 0.6, 0.4) + 0.2) < 1e-9);
});

console.log(`\n${passed} geçti, ${failed} başarısız`);
if (failed) process.exit(1);
