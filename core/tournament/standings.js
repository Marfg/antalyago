/**
 * core/tournament/standings.js
 *
 * Sıralama her zaman kesin sonuçlardan yeniden hesaplanır; saklanmaz.
 * Galibiyet 1, mağlubiyet 0, bay 1 puan.
 * SOS: oynanan rakiplerin güncel toplam puanları.
 * SODOS: yenilen rakiplerin güncel toplam puanları.
 * Bay ve oynanmayan (hükmen) maçlar rakip katkısı vermez.
 * winnerId boşsa (iki oyuncu da gelmedi) ikisi de mağlup sayılır, puan yok.
 * Puan, SOS ve SODOS eşitse derece paylaşılır.
 */

/**
 * @param {string[]} playerIds
 * @param {Array<{blackId, whiteId, winnerId, played:boolean}>} results
 * @param {Array<{playerId}>} byes
 */
export function computeStandings(playerIds, results = [], byes = []) {
  const rows = new Map(playerIds.map(id => [id, { id, points: 0, wins: 0, losses: 0, byes: 0, opponents: [], beaten: [] }]));
  const row = id => {
    if (!rows.has(id)) throw new Error(`UNKNOWN_PLAYER_${id}`);
    return rows.get(id);
  };
  for (const r of results) {
    if (r.winnerId == null) { row(r.blackId).losses += 1; row(r.whiteId).losses += 1; continue; }
    const loserId = r.winnerId === r.blackId ? r.whiteId : r.blackId;
    if (r.winnerId !== r.blackId && r.winnerId !== r.whiteId) throw new Error('INVALID_WINNER');
    const w = row(r.winnerId), l = row(loserId);
    w.points += 1; w.wins += 1; l.losses += 1;
    if (r.played !== false) {
      w.opponents.push(loserId); w.beaten.push(loserId);
      l.opponents.push(r.winnerId);
    }
  }
  for (const b of byes) { const r = row(b.playerId); r.points += 1; r.byes += 1; }
  const pts = id => rows.get(id).points;
  const table = [...rows.values()].map(r => ({
    id: r.id, points: r.points, wins: r.wins, losses: r.losses, byes: r.byes,
    sos: r.opponents.reduce((s, o) => s + pts(o), 0),
    sodos: r.beaten.reduce((s, o) => s + pts(o), 0),
  }));
  table.sort((a, b) => b.points - a.points || b.sos - a.sos || b.sodos - a.sodos || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  table.forEach((r, i) => {
    const prev = table[i - 1];
    r.rank = prev && prev.points === r.points && prev.sos === r.sos && prev.sodos === r.sodos ? prev.rank : i + 1;
    r.shared = false;
  });
  table.forEach((r, i) => { if (table.some((o, j) => j !== i && o.rank === r.rank)) r.shared = true; });
  return table;
}

/** CSV (yalnız öğretmene): sıra, ad, şube, puan, SOS, SODOS. Şifre ve numara yok. */
export function standingsCsv(table, nameOf) {
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [['Sıra', 'Ad soyad', 'Şube', 'Puan', 'SOS', 'SODOS'].map(q).join(',')];
  for (const r of table) {
    const { name, section } = nameOf(r.id);
    lines.push([r.shared ? `${r.rank}=` : r.rank, name, section, r.points, r.sos, r.sodos].map(q).join(','));
  }
  return lines.join('\r\n');
}
