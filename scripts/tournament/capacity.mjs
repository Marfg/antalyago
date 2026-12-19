/**
 * Kapasite tahmini (yerel, Node). Ölçülen: eşleştirme süresi ve maç başına
 * komut süresi. Hesaplanan: tur başına istek ve WebSocket iletisi. Sonuçlar
 * tahmindir; Cloudflare'daki gerçek CPU süresi farklı olabilir.
 *   node scripts/tournament/capacity.mjs
 */
import { pairRound, buildHistory } from '../../core/tournament/pairing.js';
import { createMatch, applyCommand, tick } from '../../core/tournament/match.js';
import { DEFAULT_RULES, SECTIONS } from '../../core/tournament/config.js';

const SLOTS = ['s1', 's2', 's3', 's4', 's5', 's6'];
const players = n => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, section: SECTIONS[i % SECTIONS.length], slots: SLOTS.filter((_, k) => (i + k) % 3 !== 0) }));
const pct = (xs, q) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];

function timeDraft(n, round) {
  const ps = players(n);
  const games = [], points = {};
  let rnd = 1;
  for (let r = 1; r < round; r++) {
    const res = pairRound({ round: r, players: ps, points, history: buildHistory(games), slotMode: r <= 2, seed: r });
    for (const p of res.pairs) { games.push({ round: r, blackId: p.blackId, whiteId: p.whiteId }); const w = (rnd = (rnd * 16807) % 2147483647) % 2 ? p.blackId : p.whiteId; points[w] = (points[w] || 0) + 1; }
  }
  const history = buildHistory(games);
  const times = [];
  for (let k = 0; k < 7; k++) { const t0 = performance.now(); pairRound({ round, players: ps, points, history, slotMode: round <= 2, seed: 99 + k }); times.push(performance.now() - t0); }
  return pct(times, 0.5);
}

function timeMatch() {
  const m = createMatch({ id: 'm', round: 1, table: 1, blackId: 'a', whiteId: 'b', scheduledAt: 0, rules: DEFAULT_RULES });
  let now = 0;
  applyCommand(m, { type: 'ready', requestId: 'r1', actor: { role: 'player', playerId: 'a' } }, now);
  applyCommand(m, { type: 'ready', requestId: 'r2', actor: { role: 'player', playerId: 'b' } }, now);
  tick(m, now);
  const t = [];
  let i = 0, moves = 0;
  for (let y = 0; y < 9 && moves < 80; y++) for (let x = 0; x < 9 && moves < 80; x++) {
    now += 4000;
    const who = m.toPlay === 1 ? 'a' : 'b';
    const t0 = performance.now();
    const r = applyCommand(m, { type: 'play', x, y, requestId: `m${i++}`, expectedVersion: m.version, actor: { role: 'player', playerId: who } }, now);
    t.push(performance.now() - t0);
    if (r.ok) moves++;
    else applyCommand(m, { type: 'pass', requestId: `p${i++}`, expectedVersion: m.version, actor: { role: 'player', playerId: who } }, now);
  }
  return { median: pct(t, 0.5), p95: pct(t, 0.95), moves };
}

console.log('Eşleştirme (çekirdek, Node, medyan ms)');
for (const n of [40, 80, 120, 160, 200]) console.log(`  ${String(n).padStart(3)} oyuncu · 1. tur ${timeDraft(n, 1).toFixed(1)} · 4. tur ${timeDraft(n, 4).toFixed(1)}`);
const mt = timeMatch();
console.log(`Hamle komutu: medyan ${mt.median.toFixed(3)} ms, p95 ${mt.p95.toFixed(3)} ms (${mt.moves} hamle)`);

// Kaba trafik hesabı: maç başına ~80 hamle + ~15 diğer komut, 3 sohbet iletisi.
const PER_MATCH_HTTP = 80 + 15 + 3, VIEWERS = 3;
console.log('\nTur başına tahmini trafik (maç başına ~98 HTTP komutu, 2 oyuncu + 3 izleyici bağlantısı)');
for (const n of [40, 80, 120, 160, 200]) {
  const matches = Math.floor(n / 2);
  const http = matches * PER_MATCH_HTTP + n * 6; // + kart, giriş, görünüm yüklemeleri
  const wsOut = matches * PER_MATCH_HTTP * (2 + VIEWERS);
  console.log(`  ${String(n).padStart(3)} oyuncu · ${matches} masa · ~${http.toLocaleString('tr-TR')} istek · ~${wsOut.toLocaleString('tr-TR')} giden WS iletisi`);
}
