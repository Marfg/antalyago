/**
 * core/tournament/rounds.js
 *
 * Turnuva düzeyindeki durum: tur taslağı, yayın, sonuç aktarımı, tur kapanışı.
 * Saf; sunucudaki turnuva nesnesi bu fonksiyonları sırayla çağırır.
 *
 *   draft ──(Yayınla)──▶ published ──(Turu kapat)──▶ closed
 *   Son tur kapanınca turnuva `final`: sıralama sabitlenir, yeni tur reddedilir.
 *
 * İlk yayında kurallar kilitlenir. Yayın aynı taslak sürümüyle tekrar gelirse
 * aynı masalar döner, kopya oluşmaz. Sonuçlar maç kimliğiyle tutulur: kesinti
 * sonrası tekrar gönderim ikinci kez puan yazmaz.
 */
import { pairRound, buildHistory, checkFeasibility } from './pairing.js?v=2026-12-21.16';
import { computeStandings } from './standings.js?v=2026-12-21.16';

const no = (reason, extra = {}) => ({ ok: false, reason, ...extra });

export function createTournament(config) {
  return { config, status: 'open', rulesLocked: false, rounds: [], results: new Map(), audit: [] };
}

const lastRound = t => t.rounds[t.rounds.length - 1] || null;
const allGames = t => t.rounds.filter(r => r.status !== 'draft').flatMap(r => r.matches.map(m => ({ round: r.no, blackId: m.blackId, whiteId: m.whiteId })));
const allByes = t => t.rounds.filter(r => r.status !== 'draft' && r.bye).map(r => ({ round: r.no, playerId: r.bye }));

export function currentStandings(t, playerIds) {
  return computeStandings(playerIds, [...t.results.values()], allByes(t));
}

/**
 * Tur taslağı. Katılımcılar ve uygunlukları bu anda dondurulur.
 * @param {Array<{id, section, slots?}>} participants  onaylı aktif katılımcılar
 */
export function draftRound(t, { participants, seed, now, absent = [] }) {
  if (t.status === 'final') return no('TOURNAMENT_FINAL');
  const last = lastRound(t);
  if (last && last.status === 'published') return no('PREVIOUS_ROUND_OPEN');
  const no_ = last && last.status === 'draft' ? last.no : (last ? last.no + 1 : 1);
  if (no_ > t.config.rules.rounds) return no('ROUND_LIMIT');
  const feasibility = checkFeasibility(participants.length, t.config.rules.rounds);
  const playerIds = participants.map(p => p.id);
  const standings = computeStandings(playerIds.concat(knownPlayers(t).filter(id => !playerIds.includes(id))), [...t.results.values()], allByes(t));
  const points = Object.fromEntries(standings.map(r => [r.id, r.points]));
  const slotMode = no_ <= t.config.rules.slotRounds;
  const pairing = pairRound({ round: no_, players: participants, points, history: buildHistory(allGames(t), allByes(t)), slotMode, seed, absent });
  const draft = {
    no: no_,
    status: 'draft',
    draftVersion: last && last.status === 'draft' ? last.draftVersion + 1 : 1,
    seed,
    slotMode,
    snapshot: participants.map(p => ({ id: p.id, section: p.section, slots: [...(p.slots || [])] })),
    pairing,
    feasibility,
    createdAt: now,
    matches: [],
    bye: pairing.bye,
  };
  if (last && last.status === 'draft') t.rounds[t.rounds.length - 1] = draft; else t.rounds.push(draft);
  return { ok: true, round: draft };
}

/** Taslakta öğretmenin renk değişimi; taslak sürümü artar. */
export function swapColors(t, roundNo, table, { note, now }) {
  const r = t.rounds.find(x => x.no === roundNo);
  if (!r || r.status !== 'draft') return no('NOT_DRAFT');
  const p = r.pairing.pairs.find(x => x.table === table);
  if (!p) return no('NO_TABLE');
  [p.blackId, p.whiteId] = [p.whiteId, p.blackId];
  r.draftVersion += 1;
  t.audit.push({ action: 'swapColors', round: roundNo, table, note: note || '', at: now });
  return { ok: true, draftVersion: r.draftVersion };
}

/**
 * Yayınla: her karşılaşma için tek masa. Aynı taslak sürümüyle tekrar çağrılırsa
 * aynı masaları döndürür.
 */
export function publishRound(t, roundNo, draftVersion, { now, matchId = (no, table) => `${t.config.id}-r${no}-m${table}` } = {}) {
  const r = t.rounds.find(x => x.no === roundNo);
  if (!r) return no('NO_ROUND');
  if (r.status !== 'draft') {
    return r.publishedVersion === draftVersion ? { ok: true, duplicate: true, matches: r.matches, bye: r.bye } : no('ALREADY_PUBLISHED');
  }
  if (r.draftVersion !== draftVersion) return no('STALE_DRAFT');
  r.matches = r.pairing.pairs.map(p => ({ id: matchId(r.no, p.table), round: r.no, table: p.table, blackId: p.blackId, whiteId: p.whiteId, slot: p.slot }));
  r.bye = r.pairing.bye;
  r.unpaired = r.pairing.unpaired;
  r.status = 'published';
  r.publishedVersion = draftVersion;
  r.publishedAt = now;
  t.rulesLocked = true;
  t.audit.push({ action: 'publishRound', round: r.no, draftVersion, at: now });
  return { ok: true, matches: r.matches, bye: r.bye };
}

/** Maç nesnesinden gelen kesin sonuç. Aynı maç ikinci kez puan yazmaz. */
export function recordResult(t, record) {
  const r = t.rounds.find(x => x.no === record.round);
  if (!r || !r.matches.some(m => m.id === record.matchId)) return no('UNKNOWN_MATCH');
  const prev = t.results.get(record.matchId);
  if (prev) return prev.version === record.version ? { ok: true, duplicate: true } : no('USE_CORRECTION');
  if (r.status === 'closed') return no('ROUND_CLOSED');
  t.results.set(record.matchId, { ...record });
  return { ok: true };
}

/** Hakem düzeltmesi: önce etkisi önizlenir; yayınlanmış eşleşmeler değişmez. */
export function previewCorrection(t, record, playerIds) {
  const before = currentStandings(t, playerIds);
  const results = new Map(t.results);
  results.set(record.matchId, { ...record });
  const after = computeStandings(playerIds, [...results.values()], allByes(t));
  const changes = after.map(a => {
    const b = before.find(x => x.id === a.id);
    return { id: a.id, from: { rank: b.rank, points: b.points, sos: b.sos }, to: { rank: a.rank, points: a.points, sos: a.sos } };
  }).filter(c => c.from.rank !== c.to.rank || c.from.points !== c.to.points || c.from.sos !== c.to.sos);
  const laterPublished = t.rounds.some(x => x.no > record.round && x.status !== 'draft');
  return { changes, laterPublished };
}

export function applyCorrection(t, record, { note, now }) {
  if (t.status === 'final') return no('TOURNAMENT_FINAL');
  if (!note) return no('NOTE_REQUIRED');
  const prev = t.results.get(record.matchId);
  if (!prev) return no('UNKNOWN_RESULT');
  t.results.set(record.matchId, { ...record });
  t.audit.push({ action: 'correctResult', matchId: record.matchId, before: { winnerId: prev.winnerId, reason: prev.reason }, after: { winnerId: record.winnerId, reason: record.reason }, note, at: now });
  return { ok: true };
}

/** Turu kapat: kesinleşmeyen masalar listelenir; öğretmen açıkça onaylamadan kapanmaz. */
export function closeRound(t, roundNo, { now, playerIds, acceptUnfinished = false, note = '' } = {}) {
  const r = t.rounds.find(x => x.no === roundNo);
  if (!r || r.status !== 'published') return no('NOT_PUBLISHED');
  const unfinished = r.matches.filter(m => !t.results.has(m.id)).map(m => m.id);
  if (unfinished.length && !acceptUnfinished) return no('UNFINISHED', { unfinished });
  if (unfinished.length && !note) return no('NOTE_REQUIRED', { unfinished });
  r.status = 'closed';
  r.closedAt = now;
  t.audit.push({ action: 'closeRound', round: roundNo, unfinished, note, at: now });
  if (roundNo === t.config.rules.rounds) {
    t.status = 'final';
    t.finalStandings = Object.freeze(currentStandings(t, playerIds || knownPlayers(t)).map(Object.freeze));
  }
  return { ok: true, final: t.status === 'final', unfinished };
}

function knownPlayers(t) {
  const ids = new Set();
  for (const r of t.rounds) for (const p of r.snapshot) ids.add(p.id);
  return [...ids];
}
