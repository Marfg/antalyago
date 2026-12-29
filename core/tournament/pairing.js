/**
 * core/tournament/pairing.js
 *
 * Bireysel İsviçre eşleştirmesi. Tüm geçerli çiftler bir grafiğe konur ve
 * ağırlıklı tam eşleştirme (matching.js) genel en iyi sonucu seçer:
 *   1. eşleşen kişi sayısı en yüksek,
 *   2. sonra bay en düşük puanlı ve daha önce bay geçmemiş oyuncuya,
 *   3. sonra puan farkı (karesi) en küçük,
 *   4. sonra renk dengesizliği en küçük,
 *   5. ilk turda mümkünse farklı şubeler,
 *   6. kalan eşitlikler kayıtlı kura tohumuyla.
 * Önceki turda maçına gelmeyenler (`absent`) önce kendi aralarında eşleşir:
 * gelen bir oyuncuyla eşleşmeleri puan farkından ağır cezalandırılır, aynı puanda
 * bay da önce gelenlere verilir. Eşleşen kişi sayısı yine en yüksek tutulur.
 *
 * Kesin kurallar (kenar hiç oluşmaz): kendiyle, önceki rakiple, ortak saat
 * turlarında ortak saati olmayanla eşleşme. Ortak saati hiç olmayan oyuncu
 * bay almaz ve puan kaybetmez: `unpaired` listesinde öğretmene "Ek saat iste"
 * için döner. Kural sessizce esnetilmez.
 */
import { maxWeightMatching } from './matching.js?v=2026-12-21.16';

/** Tohumlu RNG (mulberry32): aynı tohum aynı kura. */
export function seededRandom(seed) {
  let a = typeof seed === 'number' ? seed >>> 0 : [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 2166136261);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Geçmiş turlardan rakip, renk ve bay bilgisi. */
export function buildHistory(games = [], byes = []) {
  const opponents = new Map(), balance = new Map(), lastColor = new Map(), byeSet = new Set();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const g of [...games].sort((a, b) => a.round - b.round)) {
    add(opponents, g.blackId, g.whiteId);
    add(opponents, g.whiteId, g.blackId);
    balance.set(g.blackId, (balance.get(g.blackId) || 0) + 1);
    balance.set(g.whiteId, (balance.get(g.whiteId) || 0) - 1);
    lastColor.set(g.blackId, 'B');
    lastColor.set(g.whiteId, 'W');
  }
  for (const b of byes) byeSet.add(b.playerId);
  return {
    opponents, balance, lastColor, byes: byeSet,
    played: (a, b) => opponents.get(a)?.has(b) || false,
  };
}

/** Beş tur tekrarsız oyun bu havuzda mümkün mü? Değilse neden. */
export function checkFeasibility(playerCount, rounds) {
  if (playerCount < 2) return { ok: false, reason: 'TOO_FEW_PLAYERS', need: 2 };
  const odd = playerCount % 2 === 1;
  // Çift havuzda her oyuncu her tur oynar: rounds farklı rakip gerekir.
  // Tek havuzda her tur bir kişi bay geçer; bay en çok bir kez: rounds-1 rakip yeter, ama rounds ≤ n bay gerekir.
  const need = odd ? Math.max(rounds, 3) : rounds + 1;
  if (playerCount < need) return { ok: false, reason: 'NOT_ENOUGH_OPPONENTS', need };
  return { ok: true };
}

const SCORE_W = 1000, COLOR_W = 10, SECTION_W = 5, PREF_W = 4, JITTER = 4, BYE_W = 1e6, ABSENT_W = 1e5;

/**
 * Önceki turda maçına gelmeyenler. Oyuncu maç sayfasında "hazır" demediyse ya da
 * hiç komut vermediyse (hamle, pas, terk…) gelmemiş sayılır; öğretmenin "ikisi de
 * kaybetti" (kazanansız hükmen) dediği masada iki oyuncu da gelmemiş sayılır.
 * Maçı kazanan hiçbir zaman gelmemiş sayılmaz: 1. turda sayfa açılınca kendiliğinden
 * "hazır" yazılmıyordu; rakibini bekleyip hükmen ya da süreden kazanan gelmiş sayılır.
 * @param {Array<{blackId, whiteId, ready?:{black:boolean, white:boolean}|null, result?:{winnerId, reason}|null}>} matches
 */
export function noShowPlayers(matches = []) {
  const out = new Set();
  for (const m of matches) {
    const bothLost = m.result && m.result.reason === 'forfeit' && m.result.winnerId == null;
    const won = id => m.result?.winnerId != null && m.result.winnerId === id;
    if (bothLost || (!m.ready?.black && !won(m.blackId))) out.add(m.blackId);
    if (bothLost || (!m.ready?.white && !won(m.whiteId))) out.add(m.whiteId);
  }
  return [...out];
}

/**
 * @param {object} p
 * @param {number} p.round                  1'den başlar
 * @param {Array<{id, section, slots?:string[]}>} p.players  donmuş aktif katılımcılar;
 *   `slots` tercih sırasıyladır (0 = 1. tercih)
 * @param {Map<string, number>|object} p.points  güncel puanlar
 * @param {ReturnType<typeof buildHistory>} p.history
 * @param {boolean} p.slotMode              ilk iki turda true: yalnız ortak saatli çiftler
 * @param {string|number} p.seed
 * @param {string[]} [p.absent]             önceki turda maçına gelmeyenler: önce kendi aralarında
 */
export function pairRound({ round, players, points = {}, history = buildHistory(), slotMode = false, seed = 1, absent = [] }) {
  const away = new Set(absent);
  const ptsOf = id => (points instanceof Map ? points.get(id) : points[id]) || 0;
  const rnd = seededRandom(`${seed}:${round}`);
  const ids = players.map(p => p.id);
  if (new Set(ids).size !== ids.length) throw new Error('DUPLICATE_PLAYER');
  const n = players.length;
  const jitter = Array.from({ length: n * n }, () => Math.floor(rnd() * JITTER));

  // Ortak saatler, iki oyuncunun tercih sıraları toplamına göre (önce ikisinin de en çok istediği).
  const rankSum = (a, b, s) => a.slots.indexOf(s) + b.slots.indexOf(s);
  const commonSlots = (a, b) => (a.slots || []).filter(s => (b.slots || []).includes(s)).sort((s, t) => rankSum(a, b, s) - rankSum(a, b, t));
  const bal = id => history.balance.get(id) || 0;

  const candidates = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = players[i], b = players[j];
      if (history.played(a.id, b.id)) continue;
      const slots = slotMode ? commonSlots(a, b) : [];
      if (slotMode && !slots.length) continue;
      const diff = ptsOf(a.id) - ptsOf(b.id);
      const ba = bal(a.id), bb = bal(b.id);
      const colorCost = Math.sign(ba) === Math.sign(bb) && ba !== 0 ? Math.min(Math.abs(ba), Math.abs(bb)) : 0;
      const sectionCost = round === 1 && a.section === b.section ? 1 : 0;
      const prefCost = slots.length ? rankSum(a, b, slots[0]) : 0;
      const mixCost = away.has(a.id) !== away.has(b.id) ? 1 : 0;
      const cost = mixCost * ABSENT_W + diff * diff * SCORE_W + colorCost * COLOR_W + sectionCost * SECTION_W + prefCost * PREF_W + jitter[i * n + j];
      candidates.push({ i, j, cost, slots, ranks: slots.map(s => rankSum(a, b, s)) });
    }
  }

  const reachable = new Set(candidates.flatMap(c => [c.i, c.j]));
  const isolated = players.filter((_, i) => !reachable.has(i)).map(p => p.id);
  const pairable = [...reachable];

  // Bay: eşleşebilir oyuncu sayısı tekse sanal bir köşe eklenir.
  const BYE = n;
  const byeEdges = [];
  if (pairable.length % 2 === 1) {
    let eligible = pairable.filter(i => !history.byes.has(players[i].id));
    if (!eligible.length) eligible = pairable; // herkes bay geçtiyse: öğretmene not düşülür
    for (const i of eligible) byeEdges.push({ i, cost: ptsOf(players[i].id) * BYE_W + (away.has(players[i].id) ? 2 * ABSENT_W : 0) + jitter[i * n + i] });
  }

  const allCosts = [...candidates.map(c => c.cost), ...byeEdges.map(e => e.cost), 0];
  const BIG = Math.max(...allCosts) + 1;
  const edges = [
    ...candidates.map(c => [c.i, c.j, BIG - c.cost]),
    ...byeEdges.map(e => [e.i, BYE, BIG - e.cost]),
  ];
  const mate = edges.length ? maxWeightMatching(edges, { maxCardinality: true }) : [];

  const pairs = [];
  let bye = null;
  const matched = new Set();
  for (const c of candidates) {
    if (mate[c.i] === c.j) { pairs.push(c); matched.add(c.i).add(c.j); }
  }
  for (const e of byeEdges) if (mate[e.i] === BYE) { bye = players[e.i].id; matched.add(e.i); }
  const unpaired = players.filter((_, i) => !matched.has(i)).map(p => p.id);

  // Renkler: daha çok siyah oynamış olan beyaz; eşitse son turda siyah olan beyaz; yine eşitse kura.
  const colored = pairs.map(c => {
    const a = players[c.i].id, b = players[c.j].id;
    let aBlack;
    if (bal(a) !== bal(b)) aBlack = bal(a) < bal(b);
    else if (history.lastColor.get(a) !== history.lastColor.get(b) && history.lastColor.get(a)) aBlack = history.lastColor.get(a) === 'W';
    else aBlack = rnd() < 0.5;
    return { blackId: aBlack ? a : b, whiteId: aBlack ? b : a, slots: c.slots, ranks: c.ranks };
  });

  // Saat: ortak saatler içinde önce iki oyuncunun tercih sırası toplamı en küçük olan; eşitse
  // en az yoğun olan (önce bu turda atanmış masa, sonra seçen kişi sayısı).
  const popularity = new Map();
  for (const p of players) for (const s of p.slots || []) popularity.set(s, (popularity.get(s) || 0) + 1);
  const load = new Map();
  colored.sort((x, y) => (ptsOf(y.blackId) + ptsOf(y.whiteId)) - (ptsOf(x.blackId) + ptsOf(x.whiteId)) || (x.blackId < y.blackId ? -1 : 1));
  const result = colored.map((c, k) => {
    let slot = null;
    if (c.slots.length) {
      const rk = s => c.ranks?.[c.slots.indexOf(s)] ?? 0;
      slot = [...c.slots].sort((s, t) => rk(s) - rk(t) || (load.get(s) || 0) - (load.get(t) || 0) || (popularity.get(s) || 0) - (popularity.get(t) || 0) || (s < t ? -1 : 1))[0];
      load.set(slot, (load.get(slot) || 0) + 1);
    }
    return { table: k + 1, blackId: c.blackId, whiteId: c.whiteId, slot, alternatives: c.slots.filter(s => s !== slot) };
  });

  const reasons = [];
  if (isolated.length) reasons.push({ code: slotMode ? 'NO_COMMON_SLOT' : 'NO_NEW_OPPONENT', players: isolated });
  const stranded = unpaired.filter(id => !isolated.includes(id));
  if (stranded.length) reasons.push({ code: 'NO_COMPLETE_MATCHING', players: stranded });
  if (bye && history.byes.has(bye)) reasons.push({ code: 'REPEATED_BYE', players: [bye] });

  const absentIds = ids.filter(id => away.has(id));
  return { round, slotMode, pairs: result, bye, unpaired, reasons, absent: absentIds };
}
