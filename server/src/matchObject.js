/**
 * server/src/matchObject.js
 *
 * Masa başına bir Durable Object. Hamleler, saat, sohbet ve sonuç burada,
 * SQLite tabanlı depolamada durur. Tüm kurallar core/tournament/match.js'ten
 * gelir; bu dosya yalnız kalıcılık, alarm ve canlı yayın işini yapar.
 *
 * Bu nesneye yalnız Worker ulaşır. Kim olduğu (actor) Worker'ın turnuva
 * nesnesinde doğruladığı oturumdan `x-actor` başlığıyla gelir.
 *
 * Canlı bağlantı WebSocket Hibernation ile: oyuncu ve izleyici kanalları ayrı
 * etiketlenir; izleyiciye yalnız publicView gider. İstemci her saniye istek
 * atmaz: sunucu son geçerli hamlede kalan süreyi ve kendi saatini (serverNow)
 * gönderir, geri sayım ekranda yapılır.
 */
import { DurableObject } from 'cloudflare:workers';
import { createMatch, applyCommand, tick, publicView, nextAlarm, noShowAt, resultRecord, scoreOf, colorOf, correctResult, resultView } from '../../core/tournament/match.js?v=2026-12-21.13';
import { estimate } from '../../core/tournament/countAssist.js?v=2026-12-21.13';
import { createChat, sendChat, teacherChat, chatHistory, muteChat, reportChat, disableChat, systemMessage, clearChatOnFinish, PHRASES } from '../../core/tournament/chat.js?v=2026-12-21.13';
import { BLACK, WHITE, colorName, xyOf, countingIssues } from '../../core/tournament/rules.js?v=2026-12-21.13';
import { remainingAt } from '../../core/tournament/clock.js?v=2026-12-21.13';
import { matchToJSON, matchFromJSON, chatToJSON, chatFromJSON } from './serialize.js?v=2026-12-21.13';
import { json, fail } from './http.js?v=2026-12-21.13';

const REPORT_RETRY_MS = 10000;

export class MatchObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.match = null;
    ctx.blockConcurrencyWhile(async () => {
      const s = await ctx.storage.get('state');
      if (s) this.load(s);
    });
  }

  load(s) {
    this.meta = s.meta;
    this.match = matchFromJSON(s.match);
    this.chat = chatFromJSON(s.chat);
  }

  async save() {
    await this.ctx.storage.put('state', { meta: this.meta, match: matchToJSON(this.match), chat: chatToJSON(this.chat) });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const actor = JSON.parse(request.headers.get('x-actor') || 'null');
    const now = Date.now();
    const path = url.pathname;

    if (path === '/init' && request.method === 'POST') return this.init(await request.json(), now);
    if (!this.match) return fail(404, 'NO_MATCH');
    // Yalnız turnuva nesnesinden gelir: Worker bu yolu dışarıya iletmez.
    if (path === '/reschedule' && request.method === 'POST') return this.reschedule(await request.json(), now);
    if (path === '/correct' && request.method === 'POST') return this.correct(await request.json(), now);
    if (path === '/record') { const m = this.match; return json({ phase: m.phase, moves: m.moves.map(({ color, x, y, pass }) => ({ color, x, y, pass: Boolean(pass) })), result: m.result, startedAt: m.startedAt, scheduledAt: m.scheduledAt }); }

    if (request.headers.get('Upgrade') === 'websocket') return this.upgrade(actor, request.headers.get('x-ws-protocol'));
    if (path === '/view') return json(this.viewFor(actor, now));
    if (path === '/command' && request.method === 'POST') return this.command(actor, await request.json(), now);
    if (path === '/chat' && request.method === 'POST') return this.chatSend(actor, await request.json(), now);
    if (path === '/chat/mute' && request.method === 'POST') {
      const body = await request.json();
      const r = muteChat(this.chat, this.colorFor(actor), body.on);
      await this.save();
      this.broadcast(now);
      return json(r, r.ok ? 200 : 403);
    }
    if (path === '/chat/report' && request.method === 'POST') return this.chatReport(actor, await request.json(), now);
    if (path === '/chat/disable' && request.method === 'POST') {
      if (actor?.role !== 'teacher') return fail(403, 'FORBIDDEN');
      disableChat(this.chat);
      systemMessage(this.chat, 'chatDisabled', now);
      await this.save();
      this.broadcast(now);
      return json({ ok: true });
    }
    return fail(404, 'NOT_FOUND');
  }

  async init({ meta, spec }, now) {
    if (this.match) {
      // Adlar eklenmeden önce açılmış masa: yeniden yayında yalnız öğretmen adlarını tamamla.
      if (!this.meta.names && meta?.names) { this.meta.names = meta.names; await this.save(); }
      return json({ ok: true, duplicate: true, publicId: this.meta.publicId });
    }
    this.meta = { ...meta, reportPending: true, noShow: null };
    this.match = createMatch(spec);
    this.chat = createChat();
    await this.save();
    await this.afterChange(now);
    return json({ ok: true });
  }

  /** Kesinleşen ortak saat: masa henüz başlamadıysa başlangıç ve gelmeyen bildirimi yeni saate kayar. */
  async reschedule({ scheduledAt, slotLabel }, now) {
    if (this.match.phase !== 'scheduled') return fail(409, 'NOT_SCHEDULED');
    if (!Number.isFinite(scheduledAt)) return fail(400, 'BAD_TIME');
    this.match.scheduledAt = scheduledAt;
    this.match.autoStart = true;
    this.match.noShowNotified = false;
    this.meta.slotLabel = slotLabel;
    this.meta.noShow = null;
    await this.afterChange(now);
    return json({ ok: true });
  }

  /** Öğretmenin sonuç düzeltmesi: maç ekranı ve canlı liste yeni sonucu gösterir; kayıt turnuvaya döner. */
  async correct({ winner, reason, note }, now) {
    const r = correctResult(this.match, { winner, reason, note }, now);
    if (!r.ok) return json(r, 409);
    await this.afterChange(now);
    return json({ ok: true, record: resultRecord(this.match) });
  }

  colorFor(actor) {
    return actor?.role === 'player' ? colorOf(this.match, actor.playerId) : 0;
  }

  async command(actor, body, now) {
    const before = { phase: this.match.phase, paused: this.match.paused, referee: this.match.referee.reasons.length };
    const { type, requestId, ...args } = body || {};
    const r = applyCommand(this.match, { type, requestId, actor, ...args }, now);
    if (r.ok && !r.duplicate) {
      this.announce(before, now);
      await this.afterChange(now);
    }
    return json(r, r.ok ? 200 : r.reason === 'FORBIDDEN' ? 403 : 409);
  }

  /** Evre değişimlerini susturulamayan sistem duyurusu olarak sohbete yazar. */
  announce(before, now) {
    const m = this.match;
    if (before.phase === 'scheduled' && m.phase === 'playing') systemMessage(this.chat, 'started', now);
    if (before.phase === 'playing' && m.phase === 'counting') systemMessage(this.chat, 'counting', now);
    if (['counting', 'review'].includes(before.phase) && m.phase === 'playing') systemMessage(this.chat, 'backToPlay', now);
    if (!before.paused && m.paused) systemMessage(this.chat, 'paused', now);
    if (before.paused && !m.paused) systemMessage(this.chat, 'resumed', now);
    if (m.referee.reasons.length > before.referee) systemMessage(this.chat, 'refereeCalled', now);
    if (m.phase === 'finished') clearChatOnFinish(this.chat);
  }

  async afterChange(now) {
    this.meta.reportPending = true;
    await this.save();
    this.broadcast(now);
    await this.report(now);
    await this.schedule(now);
  }

  async chatSend(actor, body, now) {
    if (actor?.role === 'teacher') {
      const t = teacherChat(this.chat, { matchPhase: this.match.phase, text: body?.text, now });
      if (t.ok) { await this.save(); this.broadcast(now, { skipPublic: true }); }
      return json(t, t.ok ? 200 : t.reason === 'EMPTY' ? 400 : 409);
    }
    const r = sendChat(this.chat, {
      matchPhase: this.match.phase, paused: this.match.paused, color: this.colorFor(actor),
      messageId: String(body?.messageId || ''), phraseId: String(body?.phraseId || ''), now,
    });
    if (r.ok && !r.duplicate) {
      await this.save();
      this.broadcast(now, { skipPublic: true });
    }
    return json(r, r.ok ? 200 : r.reason === 'FORBIDDEN' ? 403 : 409);
  }

  async chatReport(actor, body, now) {
    const color = this.colorFor(actor);
    const r = reportChat(this.chat, { color, seq: Number(body?.seq), reason: body?.reason, now, matchId: this.meta.matchId, players: this.match.players });
    if (!r.ok || r.duplicate) return json(r, r.ok ? 200 : 409);
    await this.save();
    const report = this.chat.reports.at(-1);
    await this.tournament().fetch('https://do/internal/chat-report', { method: 'POST', body: JSON.stringify(report) });
    return json({ ok: true });
  }

  /* ── Görünümler ── */

  viewFor(actor, now) {
    if (actor?.role === 'teacher') return this.teacherView(now);
    const color = this.colorFor(actor);
    if (color) return this.playerView(color, now);
    if (this.match.phase === 'scheduled') return { publicId: this.meta.publicId, phase: 'scheduled', serverNow: now };
    return { ...publicView(this.match, this.meta.publicId, now), serverNow: now };
  }

  playerView(color, now) {
    const m = this.match;
    const base = publicView(m, this.meta.publicId, now);
    const opp = color === BLACK ? WHITE : BLACK;
    return {
      ...base,
      serverNow: now,
      matchId: this.meta.matchId,
      round: m.round,
      phase: m.phase,
      myColor: colorName(color),
      opponent: this.meta.nicknames[opp],
      me: this.meta.nicknames[color],
      version: m.version,
      scheduledAt: m.scheduledAt,
      slotLabel: this.meta.slotLabel || null,
      autoStart: m.autoStart !== false,
      ready: { black: m.ready[BLACK], white: m.ready[WHITE] },
      paused: m.paused,
      refereeRequested: m.referee.requested,
      counting: m.counting ? this.countingView() : null,
      endHint: this.endHintView(),
      chat: m.phase === 'finished' ? [] : chatHistory(this.chat, color),
      chatMuted: this.chat.muted[color],
      chatDisabled: this.chat.disabled,
      phrases: Object.entries(PHRASES).map(([id, p]) => ({ id, text: p.text, phases: p.phases })),
    };
  }

  /** İlk pastan sonra, oyun sürerken: oyun sonu ipuçları. */
  endHintView() {
    const m = this.match, e = m.endHint;
    if (!e || m.phase !== 'playing') return null;
    const xy = p => xyOf(m.board.size, p);
    return {
      by: colorName(e.by),
      open: e.open.map(xy),
      atari: e.atari.map(a => ({ color: colorName(a.color), stones: a.stones.map(xy), liberty: xy(a.liberty) })),
      dead: e.dead.length,
    };
  }

  /** Öğretmene: motorun tahmini sonucu (açık sınırlar sahiplikle sayılır). Sonucu belirlemez. */
  estimateView() {
    const m = this.match;
    if (!m.counting?.ownership) return null;
    const s = estimate(m.board.grid, m.board.size, m.counting.dead, m.counting.ownership, m.rules.komi);
    return { winner: colorName(s.winner), black: s.black, white: s.white, margin: s.margin };
  }

  countingView() {
    const m = this.match;
    const s = scoreOf(m);
    const xy = p => xyOf(m.board.size, p);
    return {
      dead: [...m.counting.dead].map(xy),
      deadVersion: m.counting.deadVersion,
      suggested: m.counting.suggested || 0,
      confirmed: { black: m.counting.confirmed[BLACK] === m.counting.deadVersion, white: m.counting.confirmed[WHITE] === m.counting.deadVersion },
      preview: { black: s.black, white: s.white, winner: colorName(s.winner), margin: s.margin },
      blackArea: s.area.blackArea.map(xy),
      whiteArea: s.area.whiteArea.map(xy),
      issues: (({ complete, open, atari }) => ({
        complete,
        open: open.map(xy),
        atari: atari.map(a => ({ color: colorName(a.color), stones: a.stones.map(xy), liberty: xy(a.liberty) })),
      }))(countingIssues(m.board.grid, m.board.size, m.counting.dead)),
    };
  }

  teacherView(now) {
    const m = this.match;
    return {
      ...publicView(m, this.meta.publicId, now),
      serverNow: now,
      matchId: this.meta.matchId,
      round: m.round,
      phase: m.phase,
      black: this.meta.names?.[BLACK]?.name || this.meta.nicknames[BLACK],
      white: this.meta.names?.[WHITE]?.name || this.meta.nicknames[WHITE],
      blackSection: this.meta.names?.[BLACK]?.section || '',
      whiteSection: this.meta.names?.[WHITE]?.section || '',
      blackNick: this.meta.nicknames[BLACK],
      whiteNick: this.meta.nicknames[WHITE],
      version: m.version,
      scheduledAt: m.scheduledAt,
      ready: { black: m.ready[BLACK], white: m.ready[WHITE] },
      paused: m.paused,
      referee: m.referee,
      noShow: this.meta.noShow,
      counting: m.counting ? { ...this.countingView(), estimate: this.estimateView() } : null,
      endHint: this.endHintView(),
      blackId: m.players[BLACK],
      whiteId: m.players[WHITE],
      chat: m.phase === 'finished' ? [] : chatHistory(this.chat, 'teacher'),
      chatDisabled: this.chat.disabled,
    };
  }

  summary(now) {
    const m = this.match;
    const last = m.moves.at(-1);
    return {
      matchId: this.meta.matchId,
      round: m.round,
      table: m.table,
      phase: m.phase,
      paused: m.paused,
      scheduledAt: m.scheduledAt,
      startedAt: m.startedAt,
      toPlay: colorName(m.toPlay),
      moves: m.moves.length,
      lastMove: last ? (last.pass ? { color: colorName(last.color), pass: true } : { color: colorName(last.color), x: last.x, y: last.y }) : null,
      clock: { black: remainingAt(m.clock, BLACK, now), white: remainingAt(m.clock, WHITE, now), running: m.clock.running ? colorName(m.clock.running) : null },
      ready: { black: m.ready[BLACK], white: m.ready[WHITE] },
      referee: m.referee,
      noShow: this.meta.noShow,
      result: resultView(m.result),
      updatedAt: now,
    };
  }

  /* ── Canlı yayın ── */

  upgrade(actor, protocol) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const color = this.colorFor(actor);
    const role = color ? 'player' : actor?.role === 'teacher' ? 'teacher' : 'public';
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, color });
    const now = Date.now();
    server.send(JSON.stringify({ type: 'state', view: this.viewFor(color ? actor : role === 'teacher' ? actor : null, now) }));
    // Protokol başlığı yalnız istemci istediyse döner (girişsiz izleyici istemez).
    return new Response(null, { status: 101, webSocket: client, headers: protocol ? { 'Sec-WebSocket-Protocol': protocol } : {} });
  }

  broadcast(now, { playersOnly = false, skipPublic = playersOnly } = {}) {
    let publicMsg = null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() || {};
      try {
        if (a.role === 'player') {
          ws.send(JSON.stringify({ type: 'state', view: this.playerView(a.color, now) }));
        } else if (!playersOnly && a.role === 'teacher') {
          ws.send(JSON.stringify({ type: 'state', view: this.teacherView(now) }));
        } else if (!skipPublic && a.role === 'public') {
          publicMsg ??= JSON.stringify({ type: 'state', view: this.viewFor(null, now) });
          ws.send(publicMsg);
        }
      } catch { /* kapanmış bağlantı */ }
    }
  }

  webSocketMessage(ws, message) {
    if (message === 'ping') ws.send('pong');
  }

  webSocketClose(ws, code) {
    try { ws.close(code, 'bye'); } catch { /* zaten kapalı */ }
  }

  /* ── Turnuvaya bildirim ve alarm ── */

  tournament() {
    return this.env.TOURNAMENT.get(this.env.TOURNAMENT.idFromName(this.meta.tournamentId));
  }

  async report(now) {
    try {
      const res = await this.tournament().fetch('https://do/internal/match-update', {
        method: 'POST',
        body: JSON.stringify({ summary: this.summary(now), result: resultRecord(this.match) }),
      });
      if (res.ok) { this.meta.reportPending = false; await this.save(); }
    } catch { /* alarm yeniden dener */ }
  }

  async schedule(now) {
    const m = this.match;
    const times = [];
    if (m.phase === 'scheduled' && now < m.scheduledAt) times.push(m.scheduledAt);
    const noShow = noShowAt(m);
    if (noShow !== null) times.push(noShow);
    const flag = nextAlarm(m);
    if (flag !== null && !m.paused) times.push(flag);
    if (this.meta.reportPending) times.push(now + REPORT_RETRY_MS);
    const next = times.filter(t => Number.isFinite(t)).sort((a, b) => a - b)[0];
    if (next === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, now + 50));
  }

  /** Gecikmiş ya da yinelenen alarm zararsızdır: timeout yalnız gerçekten süre dolduysa işler. */
  async alarm() {
    if (!this.match) return;
    const now = Date.now();
    const before = { phase: this.match.phase, paused: this.match.paused, referee: this.match.referee.reasons.length };
    const t = tick(this.match, now);
    if (t.noShow) this.meta.noShow = { missing: t.noShow, at: now };
    const timeout = applyCommand(this.match, { type: 'timeout', actor: { role: 'system' } }, now);
    if (t.started || t.noShow || timeout.ok) {
      this.announce(before, now);
      await this.afterChange(now);
      return;
    }
    if (this.meta.reportPending) await this.report(now);
    await this.schedule(now);
  }
}
