/**
 * core/tournament/match.js
 *
 * Tek masanın durum makinesi. Saf: zaman (`now`) ve kimlik (`actor`) dışarıdan
 * gelir; sunucudaki maç nesnesi her komutu buradan geçirir. Aynı kod testlerde
 * sabit zamanla çalışır.
 *
 *   scheduled ──(randevu saati)──▶ playing        (randevulu masa; gelmeyenin saati işler)
 *   scheduled ──(iki oyuncu hazır)──▶ playing     (randevusuz masa)
 *   playing ──(iki pas)──▶ counting ──(iki taraf aynı sayımı onaylar)──▶ finished
 *   counting ──(itiraz)──▶ review ──(hakem kararı)──▶ finished
 *   counting ──(oyuncu "oyuna devam")──▶ playing
 *   counting | review ──(öğretmen "oyuna devam ettir")──▶ playing
 *   playing ──(terk / süre)──▶ finished
 *
 * Randevulu masada saat randevu saatinde kendiliğinden başlar: gelmeyen
 * oyuncunun süresi işler, süresi biterse süreden kaybeder. İki taraf da hiç
 * gelmemişse süre sonucu verilmez; saat durur ve öğretmen çağrılır. Gelmeyen
 * oyuncu ayrıca öğretmene bildirilir. Kopan bağlantı ve itirazın kararını
 * `resolve` verir.
 */
import { BLACK, WHITE, opponent, colorName, createBoard, tryMove, commitMove, commitPass,
  groupOf, pointOf, xyOf, areaScore, decideByScore } from './rules.js?v=2026-12-21.17';
import { createClock, startClock, chargeTurn, isFlagged, stopClock, pauseClock, resumeClock,
  remainingAt, deadline, adjustClock } from './clock.js?v=2026-12-21.17';
import { ownershipOf, suggestDead, endgameHints } from './countAssist.js?v=2026-12-21.17';

export const PHASES = Object.freeze(['scheduled', 'playing', 'counting', 'review', 'finished']);
export const RESULT_REASONS = Object.freeze(['score', 'resign', 'timeout', 'forfeit', 'referee']);

export function createMatch({ id, round, table, blackId, whiteId, scheduledAt, rules, autoStart = true }) {
  if (rules.boardSize !== 9) throw new Error('BOARD_SIZE_FIXED_9');
  return {
    id, round, table, scheduledAt, rules,
    autoStart: autoStart !== false,   // false: randevusuz masa, iki oyuncu hazır olunca başlar
    players: { [BLACK]: blackId, [WHITE]: whiteId },
    phase: 'scheduled',
    ready: { [BLACK]: false, [WHITE]: false },
    board: createBoard(rules.boardSize),
    toPlay: BLACK,
    passes: 0,
    moves: [],
    clock: createClock(rules.clock),
    paused: false,
    version: 0,
    requests: new Map(),
    counting: null,
    referee: { requested: false, reasons: [] },
    noShowNotified: false,
    startedAt: null,
    result: null,
  };
}

const ok = (extra = {}) => ({ ok: true, ...extra });
const no = reason => ({ ok: false, reason });

/** Oyuncunun bu maçtaki rengi; oyuncu değilse 0. */
export const colorOf = (match, playerId) =>
  match.players[BLACK] === playerId ? BLACK : match.players[WHITE] === playerId ? WHITE : 0;

function bump(match) { match.version += 1; }

function finish(match, now, result) {
  stopClock(match.clock, now);
  match.phase = 'finished';
  match.result = { ...result, at: now };
  bump(match);
  return match.result;
}

function maybeStart(match, now) {
  if (match.phase !== 'scheduled' || now < match.scheduledAt) return false;
  if (match.autoStart === false && (!match.ready[BLACK] || !match.ready[WHITE])) return false;
  match.phase = 'playing';
  match.startedAt = now;
  startClock(match.clock, BLACK, now);
  bump(match);
  return true;
}

/** Süre dolmuşsa maçı bitirir. Hamle anında ve alarmda çağrılır. */
function settleFlag(match, now) {
  if (match.phase !== 'playing' || !isFlagged(match.clock, now)) return false;
  const loser = match.clock.running;
  if (!match.ready[BLACK] && !match.ready[WHITE]) {
    // İki taraf da hiç gelmedi: süreden kazanan yok; saat durur, öğretmen karar verir.
    if (!match.paused) { pauseClock(match.clock, now); match.paused = true; }
    if (!match.referee.reasons.includes('NO_SHOW_BOTH')) requestReferee(match, 'NO_SHOW_BOTH');
    bump(match);
    return false;
  }
  finish(match, now, { winner: opponent(loser), reason: 'timeout' });
  return true;
}

/**
 * Sayımdan oyuna dönüş: işaretler ve onaylar silinir, pas sayacı sıfırlanır.
 * Sıra son pas verenin rakibindedir (pas zaten sırayı çevirdi); saat onun
 * için yeniden işler. Hakem çağrısı varsa kapanır.
 */
function backToPlay(match, now, why, note) {
  match.phase = 'playing';
  match.counting = null;
  match.passes = 0;
  match.endHint = null;
  match.paused = false;
  match.referee.requested = false;
  match.resumes = [...(match.resumes || []), { at: now, why, note: note || null, move: match.moves.length }];
  startClock(match.clock, match.toPlay, now);
  bump(match);
}

function requestReferee(match, reason) {
  match.referee.requested = true;
  match.referee.reasons.push(reason);
}

/* ── Komutlar ─────────────────────────────────────────────────────────── */

const handlers = {
  ready(match, { color }, now) {
    if (match.phase === 'playing' && !match.ready[color]) { match.ready[color] = true; bump(match); return ok({ started: false }); }
    if (match.phase !== 'scheduled') return no('NOT_SCHEDULED');
    if (match.ready[color]) return ok({ started: maybeStart(match, now) });
    match.ready[color] = true;
    bump(match);
    return ok({ started: maybeStart(match, now) });
  },

  play(match, { color, x, y, expectedVersion }, now) {
    if (match.phase !== 'playing') return no('NOT_PLAYING');
    if (match.paused) return no('PAUSED');
    if (expectedVersion !== match.version) return no('STALE_VERSION');
    if (color !== match.toPlay) return no('NOT_YOUR_TURN');
    if (settleFlag(match, now)) return no('TIMEOUT');
    const move = tryMove(match.board, color, x, y);
    if (!move.ok) return no(move.reason);
    const charged = chargeTurn(match.clock, color, now);
    if (!charged.ok) {
      if (charged.reason === 'TIMEOUT') finish(match, now, { winner: opponent(color), reason: 'timeout' });
      return no(charged.reason);
    }
    commitMove(match.board, move);
    match.moves.push({ n: match.moves.length + 1, color, x, y, at: now });
    match.toPlay = opponent(color);
    match.passes = 0;
    match.endHint = null;
    if (move.repeated) requestReferee(match, 'REPETITION');
    bump(match);
    return ok({ captured: move.captured.map(p => xyOf(match.board.size, p)), repeated: move.repeated });
  },

  pass(match, { color, expectedVersion }, now) {
    if (match.phase !== 'playing') return no('NOT_PLAYING');
    if (match.paused) return no('PAUSED');
    if (expectedVersion !== match.version) return no('STALE_VERSION');
    if (color !== match.toPlay) return no('NOT_YOUR_TURN');
    if (settleFlag(match, now)) return no('TIMEOUT');
    const charged = chargeTurn(match.clock, color, now);
    if (!charged.ok) {
      if (charged.reason === 'TIMEOUT') finish(match, now, { winner: opponent(color), reason: 'timeout' });
      return no(charged.reason);
    }
    commitPass(match.board);
    match.moves.push({ n: match.moves.length + 1, color, pass: true, at: now });
    match.toPlay = opponent(color);
    match.passes += 1;
    const { grid, size } = match.board;
    const ownership = ownershipOf(grid, size, match.toPlay);
    if (match.passes >= 2) {
      stopClock(match.clock, now);
      match.phase = 'counting';
      // Motor ölü taşları önerir; oyuncular dokunarak değiştirir, karar yine iki onaydır.
      const dead = suggestDead(grid, size, ownership);
      match.counting = { dead, deadVersion: 0, confirmed: { [BLACK]: -1, [WHITE]: -1 }, suggested: dead.size, ownership };
      match.endHint = null;
    } else {
      // İlk pas: iki oyuncuya oyun sonu ipucu (açık sınırlar, tek nefesli gruplar).
      match.endHint = { by: color, ...endgameHints(grid, size, ownership) };
    }
    bump(match);
    return ok({ counting: match.phase === 'counting' });
  },

  resign(match, { color }, now) {
    if (!['playing', 'counting', 'review'].includes(match.phase)) return no('NOT_ACTIVE');
    finish(match, now, { winner: opponent(color), reason: 'resign' });
    return ok();
  },

  markDead(match, { color, x, y }, now) {
    if (match.phase !== 'counting') return no('NOT_COUNTING');
    if (!color) return no('FORBIDDEN');
    const { size, grid } = match.board;
    const p = pointOf(size, x, y);
    if (!grid[p]) return no('NO_STONE');
    const { stones } = groupOf(grid, size, p);
    const dead = match.counting.dead;
    const wasDead = dead.has(p);
    stones.forEach(s => (wasDead ? dead.delete(s) : dead.add(s)));
    match.counting.deadVersion += 1;
    match.counting.confirmed = { [BLACK]: -1, [WHITE]: -1 };
    bump(match);
    return ok({ deadVersion: match.counting.deadVersion });
  },

  confirmScore(match, { color, deadVersion }, now) {
    if (match.phase !== 'counting') return no('NOT_COUNTING');
    if (deadVersion !== match.counting.deadVersion) return no('STALE_COUNT');
    match.counting.confirmed[color] = deadVersion;
    const c = match.counting.confirmed;
    if (c[BLACK] === deadVersion && c[WHITE] === deadVersion) {
      const s = scoreOf(match);
      finish(match, now, { winner: s.winner, reason: 'score', score: { black: s.black, white: s.white, margin: s.margin } });
      return ok({ finished: true });
    }
    bump(match);
    return ok({ finished: false });
  },

  /** Oyunculardan biri sayımı kabul etmezse oyun kaldığı yerden sürer (Çin kuralı). */
  resumePlay(match, { color }, now) {
    if (match.phase !== 'counting') return no('NOT_COUNTING');
    backToPlay(match, now, `RESUMED_${colorName(color).toUpperCase()}`);
    return ok();
  },

  disputeScore(match, { color }) {
    if (match.phase !== 'counting') return no('NOT_COUNTING');
    match.phase = 'review';
    requestReferee(match, `DISPUTE_${colorName(color).toUpperCase()}`);
    bump(match);
    return ok();
  },

  callReferee(match, { color, reason = 'HELP' }) {
    if (match.phase === 'finished') return no('FINISHED');
    requestReferee(match, `${reason}_${colorName(color).toUpperCase()}`);
    bump(match);
    return ok();
  },

  /** Sunucu alarmı. Eski ya da yinelenen alarm, gerçekten süre dolmadıysa etkisizdir. */
  timeout(match, _cmd, now) {
    const before = match.version;
    if (settleFlag(match, now)) return ok();
    return match.version !== before ? ok({ paused: true }) : no('STALE_ALARM');
  },

  /* Öğretmen komutları */
  pause(match, _cmd, now) {
    if (match.phase !== 'playing' || match.paused) return no('NOT_PAUSABLE');
    pauseClock(match.clock, now);
    match.paused = true;
    bump(match);
    return ok();
  },
  resume(match, _cmd, now) {
    if (!match.paused) return no('NOT_PAUSED');
    resumeClock(match.clock, now);
    match.paused = false;
    bump(match);
    return ok();
  },
  adjustTime(match, { color, deltaMs, note }, now) {
    if (match.phase === 'finished') return no('FINISHED');
    if (!note) return no('NOTE_REQUIRED');
    adjustClock(match.clock, color, deltaMs, now);
    bump(match);
    return ok();
  },
  /** Öğretmen sayımdaki ya da hakem incelemesindeki masayı oyuna döndürür. */
  resumeGame(match, { note }, now) {
    if (!['counting', 'review'].includes(match.phase)) return no('NOT_COUNTING');
    backToPlay(match, now, 'RESUMED_TEACHER', note);
    return ok();
  },
  resolve(match, { winner, reason, note, deadPoints }, now) {
    if (match.phase === 'finished') return no('FINISHED');
    if (!['referee', 'forfeit', 'score'].includes(reason)) return no('INVALID_REASON');
    if (!note) return no('NOTE_REQUIRED');
    if (reason === 'score') {
      if (!['counting', 'review'].includes(match.phase)) return no('NOT_COUNTING');
      if (deadPoints) match.counting.dead = new Set(deadPoints.map(({ x, y }) => pointOf(match.board.size, x, y)));
      const s = scoreOf(match);
      finish(match, now, { winner: s.winner, reason: 'referee', score: { black: s.black, white: s.white, margin: s.margin }, note });
      return ok();
    }
    // İki oyuncu da gelmediyse öğretmen "ikisi de kaybetti" diyebilir: kazanan yok, yalnız hükmen.
    if (winner === 0 && reason === 'forfeit') { finish(match, now, { winner: 0, reason, note }); return ok(); }
    if (winner !== BLACK && winner !== WHITE) return no('INVALID_WINNER');
    finish(match, now, { winner, reason, note });
    return ok();
  },
};

/**
 * Kesinleşmiş sonucun öğretmen düzeltmesi (turnuva nesnesinden gelir, oyuncu komutu değildir).
 * winner: BLACK, WHITE ya da 0 (ikisi de kaybetti; yalnız hükmen). Tahta ve hamleler değişmez.
 */
export function correctResult(match, { winner, reason, note }, now) {
  if (match.phase !== 'finished') return no('NOT_FINISHED');
  if (!note) return no('NOTE_REQUIRED');
  if (![BLACK, WHITE, 0].includes(winner)) return no('INVALID_WINNER');
  if (!['referee', 'forfeit'].includes(reason)) return no('INVALID_REASON');
  if (winner === 0 && reason !== 'forfeit') return no('INVALID_REASON');
  const before = { winner: match.result?.winner, reason: match.result?.reason };
  const keepScore = before.winner === winner && match.result?.score;
  match.result = { winner, reason, note, corrected: true, before, at: now, ...(keepScore ? { score: match.result.score } : {}) };
  bump(match);
  return ok();
}

/** Ekrana giden sonuç: kazanan renk adı, "ikisi de kaybetti"de null. */
export const resultView = r => (r ? { winner: r.winner ? colorName(r.winner) : null, reason: r.reason, score: r.score || null, corrected: Boolean(r.corrected) } : null);

const PLAYER_COMMANDS = new Set(['ready', 'play', 'pass', 'resign', 'markDead', 'confirmScore', 'resumePlay', 'disputeScore', 'callReferee']);
const TEACHER_COMMANDS = new Set(['pause', 'resume', 'adjustTime', 'resolve', 'resumeGame']);
const SYSTEM_COMMANDS = new Set(['timeout']);

/**
 * Tek giriş noktası. `actor`: {role:'player', playerId} | {role:'teacher'} | {role:'system'}.
 * Kimlik ve renk oturumdan gelir; istemcinin söylediği renk kullanılmaz.
 * `requestId` aynı isteği ikinci kez işlemeyi engeller.
 */
export function applyCommand(match, { type, requestId, actor, ...args }, now) {
  if (requestId && match.requests.has(requestId)) return { ...match.requests.get(requestId), duplicate: true };
  const handler = handlers[type];
  let response;
  if (!handler) response = no('UNKNOWN_COMMAND');
  else if (PLAYER_COMMANDS.has(type)) {
    const color = actor?.role === 'player' ? colorOf(match, actor.playerId) : 0;
    response = color ? handler(match, { ...args, color }, now) : no('FORBIDDEN');
    // Hamle yapan, pas veren ya da terk eden oyuncu gelmiş sayılır.
    if (color && response.ok && type !== 'ready') match.ready[color] = true;
  } else if (TEACHER_COMMANDS.has(type)) {
    response = actor?.role === 'teacher' ? handler(match, args, now) : no('FORBIDDEN');
  } else if (SYSTEM_COMMANDS.has(type)) {
    response = actor?.role === 'system' ? handler(match, args, now) : no('FORBIDDEN');
  }
  response = { ...response, version: match.version };
  if (requestId) match.requests.set(requestId, response);
  return response;
}

/** Randevuda saati başlatır; gelmeyen oyuncuyu bir kez öğretmene bildirilecek olay olarak döndürür. */
export function tick(match, now) {
  const started = maybeStart(match, now);
  const waitMs = match.rules.noShowWaitMinutes * 60 * 1000;
  if (['scheduled', 'playing'].includes(match.phase) && !match.noShowNotified && now >= match.scheduledAt + waitMs) {
    match.noShowNotified = true;
    const missing = [BLACK, WHITE].filter(c => !match.ready[c]).map(colorName);
    return { started, noShow: missing.length ? missing : null };
  }
  return { started, noShow: null };
}

/** Bildirim bekleyen gelmeyen oyuncu kontrolünün anı (ms) ya da null. */
export const noShowAt = match =>
  ['scheduled', 'playing'].includes(match.phase) && !match.noShowNotified
    ? match.scheduledAt + match.rules.noShowWaitMinutes * 60 * 1000 : null;

export function scoreOf(match) {
  const { grid, size } = match.board;
  const area = areaScore(grid, size, match.counting?.dead || new Set());
  return { ...decideByScore(area.black, area.white, match.rules.komi), area };
}

/** Sunucu alarmının kurulacağı an (ms) ya da null. */
export const nextAlarm = match => (match.phase === 'playing' ? deadline(match.clock) : null);

/** Hamle geçmişinden tahtayı yeniden kurar (kayıp durum, denetim, SGF). */
export function rebuildBoard(moves, size = 9) {
  const board = createBoard(size);
  for (const m of moves) {
    if (m.pass) { commitPass(board); continue; }
    const r = tryMove(board, m.color, m.x, m.y);
    if (!r.ok) throw new Error(`REPLAY_ILLEGAL_${m.n}_${r.reason}`);
    commitMove(board, r);
  }
  return board;
}

/** Turnuvaya aktarılan kesin sonuç: benzersiz maç + sürüm kimliğiyle. */
export function resultRecord(match) {
  if (match.phase !== 'finished') return null;
  const r = match.result;
  return {
    matchId: match.id,
    round: match.round,
    version: match.version,
    blackId: match.players[BLACK],
    whiteId: match.players[WHITE],
    winnerId: r.winner ? match.players[r.winner] : null,
    reason: r.reason,
    played: r.reason !== 'forfeit',
  };
}

/**
 * Girişsiz izleyiciye giden görünüm. Yalnız izinli alanlar: öğrenci kimliği,
 * takma ad, şube ve randevu yoktur. Masa numarası ve yayın kimliği vardır.
 */
export function publicView(match, publicId, now) {
  const last = match.moves[match.moves.length - 1] || null;
  const strip = m => (m.pass ? { n: m.n, color: colorName(m.color), pass: true } : { n: m.n, color: colorName(m.color), x: m.x, y: m.y });
  return {
    publicId,
    table: match.table,
    size: match.board.size,
    phase: match.phase === 'review' ? 'counting' : match.phase,
    toPlay: colorName(match.toPlay),
    grid: Array.from(match.board.grid).join(''),
    moves: match.moves.map(strip),
    lastMove: last ? strip(last) : null,
    clock: {
      black: remainingAt(match.clock, BLACK, now),
      white: remainingAt(match.clock, WHITE, now),
      running: match.clock.running ? colorName(match.clock.running) : null,
    },
    result: resultView(match.result),
  };
}
