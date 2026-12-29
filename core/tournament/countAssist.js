/**
 * core/tournament/countAssist.js
 *
 * Turnuva maçının oyun sonu yardımcısı. Saf ve belirlenimci: aynı konum her
 * zaman aynı öneriyi verir (tohumlu rastgele oyun sonları, süre sınırı yok).
 *
 *  • endgameHints — bir oyuncu pas verince: sınırı açık noktalar ve tek
 *    nefesi kalmış gruplar. Motorun ölü saydığı taşlar hesaba katılır; böylece
 *    rakip alanındaki ölü taş "sınır açık" diye gösterilmez.
 *  • suggestDead — iki pastan sonra sayımın başlangıç önerisi. Oyuncular
 *    taşa dokunarak değiştirir; karar yine iki oyuncunun onayıdır.
 *  • estimate — sınırı açık bölgeleri sahiplik haritasıyla sayan tahmin.
 *    Yalnız öğretmene (hakem kararına yardım) gösterilir; sonucu belirlemez.
 */
import { playoutOwnership, deadGroups, areaScore as ownershipArea, seededRng } from '../robotScoring.js?v=2026-12-21.13';
import { countingIssues, decideByScore, neighbors, groupOf, BLACK, WHITE } from './rules.js?v=2026-12-21.13';

const PLAYOUTS = 400;
/** Boş bölge bu kadar (−100..100) bir renge eğikse o rengin sayılır. */
const REGION_LEAN = 15;

/** Sahiplik haritası: nokta başına -100..100 tam sayı (siyah +). Kayda sığar, tekrar hesaplanmaz. */
export function ownershipOf(grid, size, toPlay = BLACK) {
  const own = playoutOwnership({ grid, size, toPlay }, { playouts: PLAYOUTS, budgetMs: Infinity, rng: seededRng(7) });
  return Array.from(own, v => Math.round(v * 100));
}

const asFloat = own => Float32Array.from(own, v => v / 100);

/**
 * Bölge kuralı: grup yalnız rakibin sayılan boş bölgelerine değiyorsa (kendi
 * rengine eğik ya da yalnız kendi taşlarıyla çevrili hiçbir boşluğu yoksa)
 * ölüdür. Rastgele oyun sonları geniş alandaki tek taşı "belki yaşar" saydığı
 * için tek başına yetmez; iki göze sahip grup bu kuralla asla ölü sayılmaz.
 */
function regionDead(grid, size, ownership) {
  const nbr = neighbors(size);
  const regionOf = new Int32Array(grid.length).fill(-1);
  const owner = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] || regionOf[i] >= 0) continue;
    const id = owner.length, region = [i];
    regionOf[i] = id;
    let touch = 0, sum = 0;
    for (let k = 0; k < region.length; k++) {
      sum += ownership[region[k]];
      for (const n of nbr[region[k]]) {
        if (grid[n]) touch |= grid[n];
        else if (regionOf[n] < 0) { regionOf[n] = id; region.push(n); }
      }
    }
    const mean = sum / region.length;
    owner.push(touch === BLACK ? BLACK : touch === WHITE ? WHITE : mean >= REGION_LEAN ? BLACK : mean <= -REGION_LEAN ? WHITE : 0);
  }
  const dead = new Set(), seen = new Uint8Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] || seen[i]) continue;
    const color = grid[i];
    const { stones } = groupOf(grid, size, i);
    stones.forEach(s => { seen[s] = 1; });
    const touching = new Set();
    for (const s of stones) for (const n of nbr[s]) if (!grid[n]) touching.add(regionOf[n]);
    if (touching.size && [...touching].every(r => owner[r] === 3 - color)) stones.forEach(s => dead.add(s));
  }
  return dead;
}

/** Motorun ölü saydığı taşlar (nokta kümesi): sahiplik haritası + bölge kuralı. */
export function suggestDead(grid, size, ownership) {
  const dead = deadGroups(grid, size, asFloat(ownership));
  for (const p of regionDead(grid, size, ownership)) dead.add(p);
  return dead;
}

/** Pas sonrası ipuçları: { open:number[], atari:[{color, stones, liberty}], dead:number[] } */
export function endgameHints(grid, size, ownership) {
  const dead = suggestDead(grid, size, ownership);
  const { open, atari } = countingIssues(grid, size, dead);
  return { open, atari, dead: [...dead].sort((a, b) => a - b) };
}

/** Öğretmen için tahmini sonuç: işaretli ölü taşlar + sahiplik haritası. */
export function estimate(grid, size, dead, ownership, komi) {
  const s = ownershipArea(grid, size, dead, asFloat(ownership));
  return decideByScore(s.black, s.white, komi);
}
