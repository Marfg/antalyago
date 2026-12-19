/**
 * server/src/serialize.js
 *
 * Saf çekirdeğin durum nesnelerini (Set, Map, Int8Array içerir) kalıcı kayda
 * çevirir. Durable Object her uyanışta durumu buradan yeniden kurar; böylece
 * yeniden başlatmada kalan süre ve roller kalıcı kayıttan gelir.
 */

const REQUEST_MEMORY = 300; // tekrar kimliklerinin saklanan son kısmı

export function matchToJSON(m) {
  const requests = [...m.requests.entries()].slice(-REQUEST_MEMORY);
  return {
    ...m,
    board: { size: m.board.size, grid: Array.from(m.board.grid), ko: m.board.ko, history: [...m.board.history] },
    requests,
    counting: m.counting ? { ...m.counting, dead: [...m.counting.dead] } : null,
  };
}

export function matchFromJSON(j) {
  return {
    ...j,
    board: { size: j.board.size, grid: Int8Array.from(j.board.grid), ko: j.board.ko, history: new Set(j.board.history) },
    requests: new Map(j.requests),
    counting: j.counting ? { ...j.counting, dead: new Set(j.counting.dead) } : null,
  };
}

export function chatToJSON(c) {
  return { ...c, seenIds: [...c.seenIds].slice(-200), lastSentAt: { 1: finite(c.lastSentAt[1]), 2: finite(c.lastSentAt[2]) } };
}
export function chatFromJSON(j) {
  return { ...j, seenIds: new Set(j.seenIds), lastSentAt: { 1: j.lastSentAt[1] ?? -Infinity, 2: j.lastSentAt[2] ?? -Infinity } };
}
const finite = v => (Number.isFinite(v) ? v : null);

export function tournamentToJSON(t) {
  return { status: t.status, rulesLocked: t.rulesLocked, rounds: t.rounds, results: [...t.results.entries()], audit: t.audit, finalStandings: t.finalStandings || null };
}

export function tournamentFromJSON(j, config) {
  return { config, status: j.status, rulesLocked: j.rulesLocked, rounds: j.rounds, results: new Map(j.results), audit: j.audit, ...(j.finalStandings ? { finalStandings: j.finalStandings } : {}) };
}

export function registryToJSON(r) {
  return { entries: [...r.byId.values()] };
}
export function registryFromJSON(j) {
  const r = { bySchoolNo: new Map(), byId: new Map(), nicknames: new Set() };
  for (const e of j?.entries || []) { r.bySchoolNo.set(e.lookupKey ?? e.schoolNo, e); r.byId.set(e.id, e); r.nicknames.add(e.nickname); }
  return r;
}
