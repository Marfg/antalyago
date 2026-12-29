/**
 * core/tournament/countAssist.js
 *
 * Turnuva maçının oyun sonu yardımcısı. Saf, belirlenimci ve hızlı: sunucu
 * Cloudflare'in ücretsiz planında istek başına ~10 ms CPU ile çalışır, bu
 * yüzden rastgele oyun sonu (robotun yöntemi, ~300 ms) kullanılmaz. Onun
 * yerine her boş noktayı en yakın taşın rengine veren etki haritası ve bölge
 * kuralı kullanılır (9×9'da 1 ms'nin altında).
 *
 *  • endgameHints — bir oyuncu pas verince: sınırı açık noktalar ve tek
 *    nefesi kalmış gruplar. Ölü sayılan taşlar hesaba katılır; böylece rakip
 *    alanındaki ölü taş "sınır açık" diye gösterilmez.
 *  • suggestDead — iki pastan sonra sayımın başlangıç önerisi. Oyuncular
 *    taşa dokunarak değiştirir; karar yine iki oyuncunun onayıdır.
 *  • estimate — sınırı açık bölgeleri etki haritasıyla sayan kaba tahmin.
 *    Yalnız öğretmene (hakem kararına yardım) gösterilir; sonucu belirlemez.
 */
import { areaScore as ownershipArea } from '../robotScoring.js?v=2026-12-21.17';
import { countingIssues, decideByScore, neighbors, groupOf, BLACK, WHITE } from './rules.js?v=2026-12-21.17';

/** Boş bölge bu kadar (−100..100) bir renge eğikse o rengin sayılır. */
const REGION_LEAN = 15;

/**
 * Etki haritası: nokta başına -100..100 tam sayı (siyah +). Taş kendi
 * rengidir; boş nokta en yakın (yol uzunluğu) taşın rengini alır, iki renge
 * eşit uzaksa 0. `ignore` içindeki (ölü sayılan) taşlar yok sayılır.
 */
function influence(grid, size, ignore = new Set()) {
  const nbr = neighbors(size);
  const dist = new Int16Array(grid.length).fill(-1);
  const own = new Int8Array(grid.length);   // 1 siyah, 2 beyaz, 3 eşit
  let frontier = [];
  for (let p = 0; p < grid.length; p++) {
    if (grid[p] && !ignore.has(p)) { dist[p] = 0; own[p] = grid[p]; frontier.push(p); }
  }
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const p of frontier) for (const n of nbr[p]) {
      if (dist[n] === -1) { dist[n] = d; own[n] = own[p]; next.push(n); }
      else if (dist[n] === d && own[n] !== own[p]) own[n] = 3;
    }
    frontier = next;
  }
  return Array.from(own, c => (c === BLACK ? 100 : c === WHITE ? -100 : 0));
}

/** Sahiplik haritası (−100..100, siyah +): kayda sığar. Sıra bilgisi artık kullanılmaz. */
export function ownershipOf(grid, size) {
  return influence(grid, size);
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
  const owner = [], walls = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] || regionOf[i] >= 0) continue;
    const id = owner.length, region = [i];
    regionOf[i] = id;
    let touch = 0, sum = 0;
    const edge = { [BLACK]: new Set(), [WHITE]: new Set() };
    for (let k = 0; k < region.length; k++) {
      sum += ownership[region[k]];
      for (const n of nbr[region[k]]) {
        if (grid[n]) { touch |= grid[n]; edge[grid[n]].add(n); }
        else if (regionOf[n] < 0) { regionOf[n] = id; region.push(n); }
      }
    }
    const mean = sum / region.length;
    const nb = edge[BLACK].size, nw = edge[WHITE].size;
    // Etki kararsızsa (ölü taşın dibindeki küçük boşluklar) çevreleyen taşların çoğunluğu karar verir.
    const lean = touch === BLACK ? BLACK : touch === WHITE ? WHITE : mean >= REGION_LEAN ? BLACK : mean <= -REGION_LEAN ? WHITE
      : nb >= 2 * nw ? BLACK : nw >= 2 * nb ? WHITE : 0;
    owner.push(lean);
    // Bölgeyi çevreleyen taş sayısı: sahibi en az iki katı değilse içerideki taş ölü sayılmaz
    // (neredeyse boş tahtada erken pas, eşit güçlü iki grup).
    walls.push({ [BLACK]: nb, [WHITE]: nw });
  }
  const dead = new Set(), seen = new Uint8Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] || seen[i]) continue;
    const color = grid[i];
    const { stones } = groupOf(grid, size, i);
    stones.forEach(s => { seen[s] = 1; });
    const touching = new Set();
    for (const s of stones) for (const n of nbr[s]) if (!grid[n]) touching.add(regionOf[n]);
    if (touching.size && [...touching].every(r => owner[r] === 3 - color && walls[r][3 - color] >= 2 * walls[r][color])) stones.forEach(s => dead.add(s));
  }
  return dead;
}

/**
 * Motorun ölü saydığı taşlar (nokta kümesi). İki geçiş: ölü taşlar ilk
 * haritada çevrelerini kendi renklerine çeker; onlar çıkarılınca harita
 * yeniden kurulur ve yeni ölüler eklenir.
 */
export function suggestDead(grid, size, ownership = influence(grid, size)) {
  const dead = regionDead(grid, size, ownership);
  for (const p of regionDead(grid, size, influence(grid, size, dead))) dead.add(p);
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
  const s = ownershipArea(grid, size, dead, asFloat(influence(grid, size, dead)));
  return decideByScore(s.black, s.white, komi);
}
