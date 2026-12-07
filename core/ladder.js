/**
 * core/ladder.js — KataGo'nun merdiven (shicho) girdileri.
 *
 * KataGo ağı V7 girdisinde dört merdiven kanalı bekler (cpp/neuralnet/nninputs.cpp):
 *   14  şimdiki tahtada merdivenle alınan taşlar
 *   15  bir hamle önceki tahtada merdivenle alınan taşlar
 *   16  iki hamle önceki tahtada merdivenle alınan taşlar
 *   17  rakibin iki nefesli zincirini merdivene sokan hamleler
 * Arama, KataGo'nun Board::searchIsLadderCaptured ve
 * searchIsLadderCapturedAttackerFirst2Libs fonksiyonlarının aynısıdır
 * (özyinelemeli yazıldı; sonuç sırası değil yalnız doğru/yanlış önemli).
 *
 * Tahta: grid Int8Array (0 boş, 1 siyah, 2 beyaz), size; nokta = y*size+x.
 */

import { playStone } from './goAI.js?v=2026-11-05.robot';

function neighbors(p, size) {
  const x = p % size, y = (p / size) | 0;
  const out = [];
  if (x > 0) out.push(p - 1);
  if (x < size - 1) out.push(p + 1);
  if (y > 0) out.push(p - size);
  if (y < size - 1) out.push(p + size);
  return out;
}

/** Zincir ve nefesleri (bulunma sırasıyla). */
export function chainAt(grid, size, p) {
  const color = grid[p];
  const stones = [p];
  const libs = [];
  const seen = new Set([p]);
  const libSeen = new Set();
  for (let i = 0; i < stones.length; i++) {
    for (const n of neighbors(stones[i], size)) {
      if (grid[n] === 0) { if (!libSeen.has(n)) { libSeen.add(n); libs.push(n); } }
      else if (grid[n] === color && !seen.has(n)) { seen.add(n); stones.push(n); }
    }
  }
  return { color, stones, libs };
}

function immediateLibs(grid, size, p) {
  let n = 0;
  for (const q of neighbors(p, size)) if (grid[q] === 0) n++;
  return n;
}

/** Savunanın nefes kazandıran alma hamleleri: zincire bitişik, tek nefesli rakip zincirlerinin nefesi. */
function libertyGainingCaptures(grid, size, chain) {
  const opp = 3 - chain.color;
  const out = [];
  const done = new Set();
  for (const s of chain.stones) {
    for (const n of neighbors(s, size)) {
      if (grid[n] !== opp || done.has(n)) continue;
      const c = chainAt(grid, size, n);
      for (const q of c.stones) done.add(q);
      if (c.libs.length === 1 && !out.includes(c.libs[0])) out.push(c.libs[0]);
    }
  }
  return out;
}

/** pla `p`ye oynasa ko alması olur mu (çevre tamamen rakip, tam bir tek taş alınır). */
function wouldBeKoCapture(grid, size, p, pla) {
  if (grid[p] !== 0) return false;
  const opp = 3 - pla;
  let capturable = -1;
  for (const n of neighbors(p, size)) {
    if (grid[n] !== opp) return false;
    const c = chainAt(grid, size, n);
    if (c.libs.length === 1) {
      if (capturable >= 0 && capturable !== n && !c.stones.includes(capturable)) return false;
      capturable = n;
    }
  }
  if (capturable < 0) return false;
  return chainAt(grid, size, capturable).stones.length === 1;
}

function libsAfterPlay(grid, size, p, pla) {
  const r = playStone({ grid, size, ko: -1 }, pla, p % size, (p / size) | 0);
  return r ? chainAt(r.grid, size, p).libs.length : 0;
}

/** Arama derinliği sınırı (KataGo: x*y*3/2+1 yığın). */
function depthLimit(size) {
  return ((size * size * 3) / 2) | 0;
}

/**
 * `loc`taki zincir merdivenle alınır mı?
 * @param {boolean} defenderFirst  true: sıra savunanda (zincirin tek nefesi olmalı)
 */
export function isLadderCaptured(grid, size, loc, defenderFirst, ko = -1) {
  const pla = grid[loc];
  if (!pla) return false;
  const rootLibs = chainAt(grid, size, loc).libs.length;
  if (rootLibs > 2 || (defenderFirst && rootLibs > 1)) return false;
  const opp = 3 - pla;
  const limit = depthLimit(size);

  function search(g, k, depth) {
    const isDefender = defenderFirst ? depth % 2 === 0 : depth % 2 === 1;
    if (g[loc] !== pla) return true;                       // zincir alındı
    if (depth > limit) return false;
    const chain = chainAt(g, size, loc);
    const libs = chain.libs.length;
    if (!isDefender && libs <= 1) return true;
    if (libs >= 3) return false;

    let moves;
    if (isDefender) {
      moves = libertyGainingCaptures(g, size, chain);
      for (const l of chain.libs) if (!moves.includes(l)) moves.push(l);
    } else {
      const [m0, m1] = chain.libs;
      const l0 = immediateLibs(g, size, m0);
      const l1 = immediateLibs(g, size, m1);
      // Çift ko ölümü: savunanın iki nefesi de ko ağzıysa saldıran kazanır.
      if (l0 === 0 && l1 === 0 && wouldBeKoCapture(g, size, m0, opp) && wouldBeKoCapture(g, size, m1, opp)
        && libsAfterPlay(g, size, m0, pla) <= 2 && libsAfterPlay(g, size, m1, pla) <= 2
        && !libertyGainingCaptures(g, size, chain).length) return true;
      if (l0 >= 3 && l1 >= 3) return false;
      moves = l0 >= 3 ? [m0] : l1 >= 3 ? [m1] : [m0, m1];
    }

    for (const m of moves) {
      const r = playStone({ grid: g, size, ko: k }, isDefender ? pla : opp, m % size, (m / size) | 0);
      if (!r) continue;                                    // kural dışı: başarısız hamle sayılır
      const res = search(r.grid, r.ko, depth + 1);
      if (isDefender && !res) return false;
      if (!isDefender && res) return true;
    }
    return isDefender;
  }

  // Kökte savunan için ko yok sayılır: bütün kolar savunanın lehine varsayılır.
  return search(grid, defenderFirst ? -1 : ko, 0);
}

/**
 * İki nefesli zincir: saldıran önce oynarsa merdiven çalışır mı?
 * @returns {{captured:boolean, working:number[]}} working: merdiveni başlatan hamleler
 */
export function ladderAttackerFirst(grid, size, loc, ko = -1) {
  const pla = grid[loc];
  if (!pla) return { captured: false, working: [] };
  const chain = chainAt(grid, size, loc);
  if (chain.libs.length !== 2) return { captured: false, working: [] };
  const opp = 3 - pla;
  const working = [];
  for (const m of chain.libs) {
    const r = playStone({ grid, size, ko }, opp, m % size, (m / size) | 0);
    if (r && isLadderCaptured(r.grid, size, loc, true)) working.push(m);
  }
  return { captured: working.length > 0, working };
}

/**
 * KataGo iterLadders: 1–2 nefesli her zincir bir kez çözülür; merdivenle
 * alınan zincirin her taşı için f(taş, işleyenHamleler) çağrılır.
 * (KataGo'daki gibi, aynı zincirin sonraki taşlarında işleyen hamle listesi boştur.)
 */
export function iterLadders(grid, size, ko, f) {
  const solved = new Map();   // zincir kimliği (ilk taş) → sonuç
  const chainOf = new Int32Array(size * size).fill(-1);
  for (let p = 0; p < size * size; p++) {
    if (!grid[p]) continue;
    if (chainOf[p] < 0) {
      const c = chainAt(grid, size, p);
      for (const s of c.stones) chainOf[s] = p;
      solved.set(p, { libs: c.libs.length, value: null });
    }
    const entry = solved.get(chainOf[p]);
    if (entry.libs !== 1 && entry.libs !== 2) continue;
    if (entry.value === null) {
      if (entry.libs === 1) {
        entry.value = isLadderCaptured(grid, size, p, true);
        if (entry.value) f(p, []);
      } else {
        const r = ladderAttackerFirst(grid, size, p, ko);
        entry.value = r.captured;
        if (r.captured) f(p, r.working);
      }
    } else if (entry.value) {
      f(p, []);
    }
  }
}
