/**
 * server/src/tournamentObject.js
 *
 * Turnuva başına bir Durable Object: kayıt, oturum, uygunluk, tur taslağı ve
 * yayını, sonuçlar, sıralama ve denetim kaydı. Tek iş parçacıklı olduğu için
 * okul numarası benzersizliği burada atomiktir (denetim ile ekleme arasında
 * `await` yoktur).
 *
 * Gizlilik sınırları:
 *  - Şifre yalnız özet olarak `creds` anahtarında durur; hiçbir yanıtta dönmez.
 *  - Okul numarası kayıt anahtarı ya da URL olmaz; iç kimlik rastgeledir.
 *  - Girişsiz uçlar (/api/info, /api/live, izleme) yalnız izinli alanları üretir.
 *  - Denetim kaydında şifre ve okul numarası yoktur.
 */
import { DurableObject } from 'cloudflare:workers';
import { createTournamentConfig } from '../../core/tournament/config.js?v=2026-12-21.17';
import { validateRegistration, nameCheckForm, namesMatch, registerEntry, assignNickname, changeAnimal, rulesSummary, rulesDetail, MESSAGES, createRegistry } from '../../core/tournament/registration.js?v=2026-12-21.17';
import { createTournament, draftRound, publishRound, recordResult, closeRound, currentStandings, swapColors, applyCorrection } from '../../core/tournament/rounds.js?v=2026-12-21.17';
import { noShowPlayers } from '../../core/tournament/pairing.js?v=2026-12-21.17';
import { standingsCsv } from '../../core/tournament/standings.js?v=2026-12-21.17';
import { hashPin, verifyPin, verifyTeacherPassword, verifyTotp, randomHex, sha256Hex, schoolNoKey, sealForServer, openForServer } from './crypto.js?v=2026-12-21.17';
import { isPublicJwk, isWrappedKey, isSealed } from '../../core/tournament/seal.js?v=2026-12-21.17';
import { tournamentToJSON, tournamentFromJSON, registryToJSON, registryFromJSON } from './serialize.js?v=2026-12-21.17';
import { json, fail, readJson } from './http.js?v=2026-12-21.17';
import { cleanSubscription, vapidPublicKey, sendPush } from './webpush.js?v=2026-12-21.17';
import { MSG_KINDS, REPLY_PRESETS, validateMessage, cleanNote } from '../../core/tournament/messages.js?v=2026-12-21.17';
import { toSgf, fileSlug } from '../../core/tournament/sgf.js?v=2026-12-21.17';
import { emptyDeal, propose, respond, teacherSet, dealView, allowedDays, dealDays, dealClosesAt, istDay, istToMs, windowOf } from '../../core/tournament/timeDeal.js?v=2026-12-21.17';

/** Hakem çağrısının öğretmene gidecek metni (öğrenci adı yok). */
const ALERT_TEXT = reason => {
  const [kind, color] = String(reason).split('_');
  const who = color === 'BLACK' ? 'Siyah' : color === 'WHITE' ? 'Beyaz' : '';
  if (kind === 'DISPUTE') return `Sayımda anlaşamadılar (${who} itiraz etti)`;
  if (kind === 'REPETITION') return 'Aynı konum tekrarlandı';
  if (kind === 'NO') return 'İki oyuncu da gelmedi';
  return `${who || 'Bir'} oyuncu hakem çağırdı`;
};

const DAY = 86400000;
const STUDENT_SESSION_MS = 14 * DAY;
const TEACHER_SESSION_MS = 12 * 3600000;
const RESET_WINDOW_MS = 30 * 60000;
// Okuldaki tüm cihazlar tek IP'den çıkabilir: IP sınırı gevşek, hesap sınırı sıkı.
const IP_WINDOW_MS = 10 * 60000;
const IP_LIMIT = { login: 300, register: 200, teacher: 20, reset: 60 };
const BUSY = { message: 'Bu bağlantıdan çok fazla deneme yapıldı. 10 dakika sonra tekrar deneyin.' };
/** Bekleme süresini insan diliyle verir: "45 saniye", "3 dakika". */
const waitTr = sec => (sec < 60 ? `${sec} saniye` : `${Math.ceil(sec / 60)} dakika`);
const ACCOUNT_FREE_FAILS = 5;
// Öğrenci mesajı: 15 sn'de bir, günde en çok 20; kişi başı son 50 ileti saklanır.
const MSG_GAP_MS = 15_000, MSG_DAY = 20, MSG_KEEP = 50;

const fmt = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const slotLabel = ms => fmt.format(new Date(ms)).replace(/:/, '.');

export class TournamentObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const [core, creds, sessions, allow, notify, msgs, shown] = await Promise.all(['core', 'creds', 'sessions', 'allowlist', 'notify', 'msgs', 'shown'].map(k => ctx.storage.get(k)));
      // Rakibe gösterilen ad: öğretmen tarayıcısı açar ve gönderir; sunucu anahtarıyla şifreli saklanır, bellekte açık tutulur.
      this.shown = shown || {};
      this.shownPlain = new Map();
      for (const [id, tok] of Object.entries(this.shown)) { const n = await openForServer(tok, this.pepper()).catch(() => null); if (n) this.shownPlain.set(id, n); }
      // Öğrenci ↔ öğretmen mesajları: oyuncu → ileti dizisi; okunma zamanları.
      this.msgs = msgs || { threads: {}, readT: {}, readP: {} };
      // Hakem çağrıları ve öğretmenin bildirim aldığı cihazlar.
      this.notify = notify || { alerts: [], seen: {}, subs: [] };
      this.loadCore(core);
      this.creds = creds || {};
      this.sessions = sessions || {};
      // Öğrenci listesi: numara özeti → öğretmen anahtarıyla şifreli ad ve numara. Düz ad/numara saklanmaz.
      this.allow = allow || {};
    });
  }

  loadCore(core) {
    const id = this.env.TOURNAMENT_ID || 'pilot';
    this.cfg = createTournamentConfig({ id, title: 'Okul Go Turnuvası' });
    this.reg = core ? registryFromJSON(core.registry) : createRegistry();
    this.t = core ? tournamentFromJSON(core.tournament, this.cfg) : createTournament(this.cfg);
    this.avail = core?.avail || {};
    this.slots = core?.slots || {};
    this.matches = core?.matches || {};
    this.publicIndex = core?.publicIndex || {};
    this.settings = core?.settings || { registrationOpen: true };
    this.limits = core?.limits || { acct: {}, ip: {} };
    this.resetAllowed = core?.resetAllowed || {};
    this.reports = core?.reports || [];
    this.reschedules = core?.reschedules || [];
    this.teacherTotpLast = core?.teacherTotpLast ?? -1;
    this.teacherFails = core?.teacherFails || { fails: 0, until: 0 };
  }

  async saveCore() {
    await this.ctx.storage.put('core', {
      registry: registryToJSON(this.reg), tournament: tournamentToJSON(this.t), avail: this.avail, slots: this.slots,
      matches: this.matches, publicIndex: this.publicIndex, settings: this.settings, limits: this.limits,
      resetAllowed: this.resetAllowed, reports: this.reports, reschedules: this.reschedules,
      teacherTotpLast: this.teacherTotpLast, teacherFails: this.teacherFails,
    });
  }
  saveCreds() { return this.ctx.storage.put('creds', this.creds); }
  saveAllow() { return this.ctx.storage.put('allowlist', this.allow); }
  saveShown() { return this.ctx.storage.put('shown', this.shown); }
  saveNotify() { return this.ctx.storage.put('notify', this.notify); }
  saveMsgs() { return this.ctx.storage.put('msgs', this.msgs); }

  unreadForTeacher() {
    let n = 0;
    for (const [pid, th] of Object.entries(this.msgs.threads)) n += th.filter(x => x.from === 'player' && x.at > (this.msgs.readT[pid] || 0)).length;
    return n;
  }
  unreadForPlayer(pid) { return (this.msgs.threads[pid] || []).filter(x => x.from === 'teacher' && x.at > (this.msgs.readP[pid] || 0)).length; }

  playerMessages(pid) {
    return { kinds: MSG_KINDS, thread: (this.msgs.threads[pid] || []).slice(-30).map(({ id, at, from, kindText, note, text, table, round }) => ({ id, at, from, kindText, note, text, table, round })), unread: this.unreadForPlayer(pid) };
  }

  /** Öğrenci hakeme yazar. Maç içinden yazılırsa masa ve tur eklenir. */
  async sendMessage(pid, body, now) {
    const v = validateMessage(body);
    if (!v.ok) return fail(400, v.code, { message: v.message });
    let where = {};
    if (body?.matchId) {
      const m = this.matches[body.matchId];
      if (!m || (m.blackId !== pid && m.whiteId !== pid)) return fail(403, 'NOT_YOUR_MATCH');
      where = { matchId: body.matchId, table: m.table, round: m.round };
    }
    const th = this.msgs.threads[pid] || [];
    const mine = th.filter(x => x.from === 'player');
    if (mine.length && now - mine.at(-1).at < MSG_GAP_MS) return fail(429, 'TOO_FAST', { message: 'Mesajın gitti. Yeni bir mesaj için birkaç saniye bekle.' });
    if (mine.filter(x => now - x.at < 86_400_000).length >= MSG_DAY) return fail(429, 'TOO_MANY', { message: 'Bugün çok mesaj gönderdin. Öğretmenin yanıtlayınca yeniden yazabilirsin.' });
    const item = { id: randomHex(6), at: now, from: 'player', kind: v.kind.id, kindText: v.kind.text, note: v.note, ...where };
    this.msgs.threads[pid] = [...th, item].slice(-MSG_KEEP);
    await this.saveMsgs();
    // Bildirimde ad ve not yok: yalnız masa ve sorun türü. Not panelde okunur.
    const head = where.table ? `${where.table}. masa · ${where.round}. tur` : 'Maç dışı';
    if (where.matchId) this.notify.msgAt = { ...(this.notify.msgAt || {}), [where.matchId]: now };
    this.ctx.waitUntil(this.pushAll({ title: `✉️ Mesaj · ${head}`, body: `${v.kind.text}${v.note ? ' (not var)' : ''}`, url: '/turnuva.html#ogretmen/mesajlar', tag: `mesaj-${pid}` }));
    return json({ ok: true, message: { id: item.id, at: item.at } });
  }

  vapid() {
    try { const j = JSON.parse(this.env.VAPID_JWK || 'null'); return j?.d && j?.x && j?.y ? j : null; } catch { return null; }
  }
  pushOpts() { return { allowLocal: this.env.PUSH_ALLOW_LOCAL === '1' }; }

  /** Yeni hakem nedenlerini uyarı yapar; telefona bildirim gönderir (yanıtı bekletmez). */
  async raiseAlerts(summary, now) {
    const reasons = summary.referee?.reasons || [];
    const seen = this.notify.seen[summary.matchId] || 0;
    if (reasons.length < seen) this.notify.seen[summary.matchId] = reasons.length;   // öğretmen kapattı, sayım sıfırlandı
    if (reasons.length <= seen) return;
    const fresh = reasons.slice(seen).map(reason => ({
      id: randomHex(6), at: now, matchId: summary.matchId, round: summary.round, table: summary.table, reason, text: ALERT_TEXT(reason),
    }));
    this.notify.seen[summary.matchId] = reasons.length;
    this.notify.alerts = [...this.notify.alerts, ...fresh].slice(-100);
    await this.saveNotify();
    const last = fresh.at(-1);
    // Öğrenci aynı masadan az önce mesaj yazdıysa (mesaj hakemi de çağırır) ikinci bildirim gönderilmez.
    if (last.reason.startsWith('HELP_') && now - (this.notify.msgAt?.[last.matchId] || 0) < 60_000) return;
    this.ctx.waitUntil(this.pushAll({
      title: `🔔 ${last.table}. masa · ${last.round}. tur`, body: last.text,
      url: `/turnuva.html#mac-${last.matchId}`, tag: `masa-${last.table}`,
    }));
  }

  async pushAll(message) {
    const jwk = this.vapid();
    if (!jwk || !this.notify.subs.length) return [];
    const results = await Promise.all(this.notify.subs.map(s => sendPush(s, message, jwk)));
    const gone = new Set(this.notify.subs.filter((_, i) => results[i].gone).map(s => s.endpoint));
    if (gone.size) { this.notify.subs = this.notify.subs.filter(s => !gone.has(s.endpoint)); await this.saveNotify(); }
    return results;
  }
  /** Kayıt ancak anahtar oluşturulmuş ve öğrenci listesi yüklenmişse açıktır. */
  regOpen() { return Boolean(this.settings.teacherKey && Object.keys(this.allow).length && ((this.settings.registrationOpen && !this.t.rulesLocked) || this.lateRound())); }
  /**
   * Geç kayıt: öğretmen turlar arasında, listedeki ama kaydolmamış öğrencilere
   * sonraki tur için kayıt açabilir. O tur yayınlanınca kendiliğinden kapanır.
   * Açıksa tur numarasını, değilse null döndürür.
   */
  lateRound() {
    const r = this.settings.lateRound;
    if (!r || this.t.status === 'final' || r > this.cfg.rules.rounds) return null;
    return this.t.rounds.some(x => x.no >= r && x.status !== 'draft') ? null : r;
  }
  /** Geç kaydın açılabileceği tur: son yayınlanan tur kapanmış ve sonraki tur henüz yayınlanmamışsa. */
  lateCandidate() {
    if (this.t.status === 'final' || !this.t.rulesLocked) return null;
    const last = this.t.rounds.filter(r => r.status !== 'draft').at(-1);
    if (!last || last.status !== 'closed' || last.no >= this.cfg.rules.rounds) return null;
    return last.no + 1;
  }
  saveSessions() { return this.ctx.storage.put('sessions', this.sessions); }

  /* ── Yönlendirme ── */

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    const m = request.method;
    const now = Date.now();
    const ip = request.headers.get('x-client-ip') || 'local';
    try {
      // Worker'ın iç çağrıları (dışarıdan erişilemez: Worker /internal yolunu iletmez).
      if (p === '/internal/auth') return json({ actor: await this.actorOf(request.headers.get('x-token'), now) });
      if (p.startsWith('/internal/public/')) return this.resolvePublic(decodeURIComponent(p.slice(17)));
      if (p === '/internal/match-update' && m === 'POST') return this.matchUpdate(await request.json());
      if (p === '/internal/chat-report' && m === 'POST') { this.reports.push(await request.json()); await this.saveCore(); return json({ ok: true }); }

      if (p === '/api/info') return json(this.info());
      if (p === '/api/live') return json(this.liveTables(now));
      if (p === '/api/register' && m === 'POST') return this.register(await readJson(request), ip, now);
      if (p === '/api/login' && m === 'POST') return this.login(await readJson(request), ip, now);
      if (p === '/api/reset-pin' && m === 'POST') return this.resetPin(await readJson(request), ip, now);
      if (p === '/api/teacher/login' && m === 'POST') return this.teacherLogin(await readJson(request), ip, now);

      const token = bearer(request);
      const actor = await this.actorOf(token, now);
      if (!actor) return fail(401, 'AUTH_REQUIRED');
      if (p === '/api/logout' && m === 'POST') { delete this.sessions[await sha256Hex(token)]; await this.saveSessions(); return json({ ok: true }); }

      if (actor.role === 'player') {
        if (p === '/api/me') return json(this.card(actor.playerId, now));
        if (p === '/api/availability' && m === 'POST') return this.saveAvailability(actor.playerId, await readJson(request), now);
        if (p === '/api/avatar' && m === 'POST') return this.changeAvatar(actor.playerId, await readJson(request), now);
        if (p === '/api/messages' && m === 'GET') return json(this.playerMessages(actor.playerId));
        if (p === '/api/messages' && m === 'POST') return this.sendMessage(actor.playerId, await readJson(request), now);
        if (p === '/api/messages/read' && m === 'POST') { this.msgs.readP[actor.playerId] = now; await this.saveMsgs(); return json({ ok: true }); }
        if (p === '/api/reschedule' && m === 'POST') return this.requestReschedule(actor.playerId, await readJson(request), now);
        if (p === '/api/confirm-time' && m === 'POST') return this.confirmTime(actor.playerId, await readJson(request));
        if (p === '/api/sgf' && m === 'POST') return this.playerSgf(actor.playerId, await readJson(request));
        if (p === '/api/time-proposal' && m === 'POST') return this.timeProposal(actor.playerId, await readJson(request), now);
        if (p === '/api/time-response' && m === 'POST') return this.timeResponse(actor.playerId, await readJson(request), now);
        return fail(p.startsWith('/api/teacher/') ? 403 : 404, p.startsWith('/api/teacher/') ? 'FORBIDDEN' : 'NOT_FOUND');
      }
      if (actor.role === 'teacher' && p.startsWith('/api/teacher/')) return this.teacher(p.slice(13), m, request, now);
      return fail(403, 'FORBIDDEN');
    } catch (e) {
      if (e instanceof SyntaxError || e.message === 'BODY_TOO_LARGE') return fail(400, 'BAD_REQUEST');
      throw e;
    }
  }

  /* ── Oturum ── */

  async newSession(role, playerId, now) {
    const token = randomHex(32);
    this.sessions[await sha256Hex(token)] = { role, playerId: playerId || null, created: now, exp: now + (role === 'teacher' ? TEACHER_SESSION_MS : STUDENT_SESSION_MS) };
    for (const [k, s] of Object.entries(this.sessions)) if (s.exp < now) delete this.sessions[k];
    await this.saveSessions();
    return token;
  }

  async actorOf(token, now) {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const s = this.sessions[await sha256Hex(token)];
    if (!s || s.exp < now) return null;
    if (s.role === 'player') {
      const e = this.reg.byId.get(s.playerId);
      if (!e || !e.active) return null;
      return { role: 'player', playerId: s.playerId };
    }
    return { role: s.role };
  }

  revokeSessions(playerId) {
    for (const [k, s] of Object.entries(this.sessions)) if (s.playerId === playerId) delete this.sessions[k];
  }

  /* ── Deneme sınırları ── */

  ipAllowed(kind, ip, now) {
    const key = `${kind}:${ip}`;
    const w = this.limits.ip[key];
    if (!w || now - w.start > IP_WINDOW_MS) { this.limits.ip[key] = { start: now, count: 1 }; return true; }
    w.count += 1;
    return w.count <= IP_LIMIT[kind];
  }

  /** Hesap başına artan bekleme. Var olmayan numara için de tutulur: hesap varlığı sızmaz. */
  accountLock(schoolNo, now) {
    const a = this.limits.acct[schoolNo];
    return a && a.until > now ? Math.ceil((a.until - now) / 1000) : 0;
  }
  accountFail(schoolNo, now) {
    const a = this.limits.acct[schoolNo] || (this.limits.acct[schoolNo] = { fails: 0, until: 0 });
    a.fails += 1;
    if (a.fails >= ACCOUNT_FREE_FAILS) a.until = now + Math.min(3600000, 30000 * 2 ** (a.fails - ACCOUNT_FREE_FAILS));
  }

  /* ── Girişsiz uçlar ── */

  info() {
    return {
      title: this.cfg.title,
      sections: this.cfg.sections,
      rules: this.cfg.rules,
      rulesSummary: rulesSummary(this.cfg),
      rulesDetail: rulesDetail(this.cfg),
      // Kayıt, öğretmen ad şifreleme anahtarını oluşturana dek kapalıdır.
      registrationOpen: this.regOpen(),
      lateRound: this.lateRound(),
      teacherKey: this.settings.teacherKey?.publicJwk || null,
      slotRounds: this.cfg.rules.slotRounds,
      slots: Object.fromEntries(Object.entries(this.slots).filter(([r]) => Number(r) <= this.cfg.rules.slotRounds)),
      status: this.t.status,
      stage: this.stage(),
    };
  }

  /**
   * Öğrencinin ana ekranda göreceği turnuva aşaması (kişisel bilgi yok).
   * kind: preparing | registration | pairing | roundLive | betweenRounds | final
   */
  stage() {
    const last = this.t.rounds.filter(r => r.status !== 'draft').at(-1);
    const regOpen = this.regOpen();
    const now = Date.now();
    const nextSlot = Object.values(this.slots).flat().map(s => s.startsAt).filter(ms => ms > now).sort((a, b) => a - b)[0] ?? null;
    const players = [...this.reg.byId.values()].filter(e => e.active).length;
    const base = { players, rounds: this.cfg.rules.rounds, nextSlot };
    if (this.t.status === 'final') return { ...base, kind: 'final', round: this.cfg.rules.rounds };
    if (last?.status === 'published') {
      const ms = Object.values(this.matches).filter(m => m.round === last.no).map(m => m.scheduledAt).filter(Boolean).sort((a, b) => a - b);
      return { ...base, kind: 'roundLive', round: last.no, firstGame: ms[0] ?? null, lastGame: ms.at(-1) ?? null };
    }
    if (last?.status === 'closed') return { ...base, kind: 'betweenRounds', round: last.no, nextRound: last.no + 1, nextRoundOpen: Boolean((this.slots[last.no + 1] || []).length), lateRegistration: this.lateRound() === last.no + 1 };
    if (regOpen) return { ...base, kind: 'registration', round: 0 };
    return { ...base, kind: this.settings.teacherKey ? 'pairing' : 'preparing', round: 0 };
  }

  /** Yalnız başlamış masalar; öğrenci kimliği, takma ad ve randevu yok. */
  liveTables(now) {
    const out = [];
    for (const [matchId, m] of Object.entries(this.matches)) {
      const s = m.summary;
      if (!s || s.phase === 'scheduled') continue;
      const age = s.clock.running && !s.paused ? now - s.updatedAt : 0;
      const clock = { ...s.clock, [s.clock.running]: s.clock.running ? Math.max(0, s.clock[s.clock.running] - age) : undefined };
      out.push({ publicId: m.publicId, round: m.round, table: m.table, phase: s.phase === 'review' ? 'counting' : s.phase, toPlay: s.toPlay, moves: s.moves, lastMove: s.lastMove, clock: { black: clock.black, white: clock.white, running: s.clock.running }, result: s.result });
      void matchId;
    }
    out.sort((a, b) => b.round - a.round || a.table - b.table);
    return { serverNow: now, tables: out };
  }

  resolvePublic(publicId) {
    const matchId = this.publicIndex[publicId];
    const m = matchId && this.matches[matchId];
    if (!m || !m.summary || m.summary.phase === 'scheduled') return fail(404, 'NOT_FOUND');
    return json({ matchId });
  }

  /* ── Kayıt ve giriş ── */

  cleanAvailability(input) {
    const out = {};
    for (let r = 1; r <= this.cfg.rules.slotRounds; r++) {
      const allowed = new Set((this.slots[r] || []).map(s => s.id));
      const a = input?.[r] || {};
      // Dizi sırası tercih sırasıdır (ilk = 1. tercih). `ranked`: öğrenci sırayı bilerek seçti.
      out[r] = { slots: [...new Set((Array.isArray(a.slots) ? a.slots : []).filter(s => allowed.has(s)))].slice(0, this.cfg.rules.slotPicks || Infinity), noneFit: Boolean(a.noneFit), ranked: Boolean(a.ranked) };
    }
    return out;
  }

  async register(body, ip, now) {
    if (!this.regOpen()) return fail(403, 'REGISTRATION_CLOSED');
    if (!this.ipAllowed('register', ip, now)) return fail(429, 'TOO_MANY_REQUESTS', BUSY);
    const v = validateRegistration(body, this.cfg);
    if (!v.ok) return fail(400, 'INVALID', { errors: v.errors, messages: v.errors.map(e => MESSAGES[e]) });
    const lookupKey = await schoolNoKey(v.value.schoolNo, this.pepper());
    const listed = this.allow[lookupKey];
    if (!listed) return fail(403, 'NOT_ON_LIST', { message: 'Bu okul numarası turnuva listesinde yok. Numaranı kontrol et; doğruysa turnuva öğretmenine danış.' });
    // Ad kontrolü: düz ad yalnız bu karşılaştırma için gelir, saklanmaz. En çok 2 harf farkı.
    if (listed.check) {
      const listedName = await openForServer(listed.check, this.pepper());
      if (listedName !== null && !namesMatch(String(body?.nameCheck ?? ''), listedName)) {
        return fail(403, 'NAME_MISMATCH', { message: 'Yazdığın ad ve soyad bu okul numarasıyla listede uyuşmuyor. Adını ve soyadını okul kaydındaki gibi yaz; sorun sürerse turnuva öğretmenine danış.' });
      }
    }
    // Denetim ve ekleme arasında await yok: eşzamanlı ikinci başvuru burada durur.
    // Ad ve numara öğretmen anahtarıyla şifreli jeton olarak saklanır; düz numara saklanmaz.
    const id = randomHex(8);
    const nickname = assignNickname(this.reg.nicknames, randomHex(8), body?.animal);
    const added = registerEntry(this.reg, { name: v.value.name, schoolNo: v.value.schoolNoSealed, lookupKey, section: v.value.section }, { id, nickname, now });
    if (!added.ok) return fail(409, 'ALREADY_REGISTERED', { message: MESSAGES.ALREADY_REGISTERED });
    // Geç kayıtta geçmiş turların saatleri alınmaz.
    const late = this.settings.registrationOpen && !this.t.rulesLocked ? null : this.lateRound();
    this.avail[id] = Object.fromEntries(Object.entries(this.cleanAvailability(body.availability)).filter(([r]) => !late || Number(r) >= late).map(([r, a]) => [r, { ...a, updatedAt: now }]));
    if (late) { added.entry.lateRound = late; this.audit('lateRegister', { entryId: id, round: late }, now); }
    this.creds[id] = await hashPin(v.value.pin, this.pepper());
    await this.saveCreds();
    const token = await this.newSession('player', id, now);
    await this.saveCore();
    return json({ ok: true, token, card: this.card(id, now) });
  }

  pepper() {
    if (!this.env.PIN_PEPPER || this.env.PIN_PEPPER.length < 32) throw new Error('PIN_PEPPER eksik (server/.dev.vars)');
    return this.env.PIN_PEPPER;
  }

  async login(body, ip, now) {
    if (!this.ipAllowed('login', ip, now)) return fail(429, 'TOO_MANY_REQUESTS', BUSY);
    const schoolNo = String(body?.schoolNo ?? '').trim();
    const pin = String(body?.pin ?? '');
    if (!/^\d{1,8}$/.test(schoolNo) || !/^\d{4}$/.test(pin)) return fail(401, 'LOGIN_FAILED', { message: 'Okul numarası ya da şifre hatalı.' });
    const key = await schoolNoKey(schoolNo, this.pepper());   // kilit kaydı da düz numara tutmaz
    const wait = this.accountLock(key, now);
    if (wait) return fail(429, 'LOCKED', { retryAfter: wait, message: `Çok fazla deneme. ${waitTr(wait)} sonra tekrar dene.` });
    const entry = this.reg.bySchoolNo.get(key);
    const ok = await verifyPin(pin, this.pepper(), entry && entry.active ? this.creds[entry.id] : null);
    if (!ok) {
      this.accountFail(key, now);
      await this.saveCore();
      return fail(401, 'LOGIN_FAILED', { message: 'Okul numarası ya da şifre hatalı.' });
    }
    delete this.limits.acct[key];
    const token = await this.newSession('player', entry.id, now);
    await this.saveCore();
    return json({ ok: true, token });
  }

  /** Öğretmen okulda kimliği doğrulayıp sıfırlamayı başlattıysa öğrenci yeni şifre seçer. */
  async resetPin(body, ip, now) {
    if (!this.ipAllowed('reset', ip, now)) return fail(429, 'TOO_MANY_REQUESTS', BUSY);
    const no = String(body?.schoolNo ?? '').trim();
    const entry = /^\d{1,8}$/.test(no) ? this.reg.bySchoolNo.get(await schoolNoKey(no, this.pepper())) : null;
    const until = entry && this.resetAllowed[entry.id];
    if (!entry || !until || until < now) return fail(403, 'RESET_NOT_ALLOWED', { message: 'Şifre sıfırlamayı turnuva öğretmenin başlatmalı.' });
    const pin = String(body?.pin ?? '');
    if (!/^\d{4}$/.test(pin)) return fail(400, 'INVALID', { messages: [MESSAGES.PIN_INVALID] });
    if (String(body?.pinRepeat ?? '') !== pin) return fail(400, 'INVALID', { messages: [MESSAGES.PIN_MISMATCH] });
    delete this.resetAllowed[entry.id];
    this.creds[entry.id] = await hashPin(pin, this.pepper());
    this.revokeSessions(entry.id);
    await this.saveCreds();
    const token = await this.newSession('player', entry.id, now);
    await this.saveCore();
    return json({ ok: true, token });
  }

  async teacherLogin(body, ip, now) {
    if (!this.ipAllowed('teacher', ip, now)) return fail(429, 'TOO_MANY_REQUESTS', BUSY);
    if (this.teacherFails.until > now) {
      const wait = Math.ceil((this.teacherFails.until - now) / 1000);
      return fail(429, 'LOCKED', { retryAfter: wait, message: `Çok fazla hatalı deneme yapıldı; öğretmen girişi ${waitTr(wait)} kilitli. Bu sürede deneme yapmayın, sonra yeni bir kodla girin.` });
    }
    const passOk = await verifyTeacherPassword(String(body?.password ?? ''), this.env.TEACHER_PASSWORD_HASH);
    const counter = passOk && this.env.TEACHER_TOTP_SECRET ? await verifyTotp(this.env.TEACHER_TOTP_SECRET, body?.code, now, this.teacherTotpLast) : -1;
    if (!passOk || counter < 0) {
      this.teacherFails.fails += 1;
      if (this.teacherFails.fails >= 3) this.teacherFails.until = now + Math.min(3600000, 60000 * 2 ** (this.teacherFails.fails - 3));
      await this.saveCore();
      const left = 3 - this.teacherFails.fails;
      const lock = this.teacherFails.until > now ? ` Giriş ${waitTr(Math.ceil((this.teacherFails.until - now) / 1000))} kilitlendi.` : left > 0 ? ` Kilitlenmeden önce ${left} deneme hakkı kaldı.` : '';
      return fail(401, 'LOGIN_FAILED', { message: `Parola ya da doğrulama kodu hatalı. Aynı kod iki kez kullanılamaz: başka cihazda kullandıysanız uygulamada yeni kodun çıkmasını bekleyin.${lock}` });
    }
    this.teacherFails = { fails: 0, until: 0 };
    this.teacherTotpLast = counter;
    this.t.audit.push({ action: 'teacherLogin', at: now });
    const token = await this.newSession('teacher', null, now);
    await this.saveCore();
    return json({ ok: true, token });
  }

  /* ── Öğrenci kartı ── */

  points(now) {
    return Object.fromEntries(currentStandings(this.t, [...this.reg.byId.keys()]).map(r => [r.id, r]));
  }

  card(playerId, now) {
    const e = this.reg.byId.get(playerId);
    const st = this.points(now)[playerId];
    const rounds = this.t.rounds.filter(r => r.status !== 'draft');
    const history = [];
    let next = null;
    for (const r of rounds) {
      if (r.bye === playerId) { history.push({ round: r.no, bye: true, points: 1 }); continue; }
      if ((r.unpaired || []).includes(playerId)) { history.push({ round: r.no, unpaired: true }); continue; }
      const mt = r.matches.find(x => x.blackId === playerId || x.whiteId === playerId);
      if (!mt) continue;
      const info = this.matches[mt.id];
      const color = mt.blackId === playerId ? 'black' : 'white';
      const oppId = color === 'black' ? mt.whiteId : mt.blackId;
      const res = this.t.results.get(mt.id);
      const item = {
        round: r.no, matchId: mt.id, table: mt.table, color,
        opponent: this.reg.byId.get(oppId)?.nickname || '',
        opponentName: this.shownPlain.get(oppId) || null,
        opponentSection: this.reg.byId.get(oppId)?.section || '',
        startsAt: info?.scheduledAt ?? null, slotLabel: info?.scheduledAt ? slotLabel(info.scheduledAt) : null,
        confirmed: Boolean(info?.confirmed?.[color]),
        phase: info?.summary?.phase || 'scheduled',
        timeDeal: info && !res ? this.dealFor(info, color, now) : null,
        result: res ? { won: res.winnerId === playerId, bothLost: res.winnerId == null, reason: res.reason, noShow: Boolean(info?.summary?.noShow?.missing?.includes(color === 'black' ? 'white' : 'black')) } : null,
      };
      history.push(item);
      if (!res) next = item;
    }
    const roundNo = Math.min(this.cfg.rules.rounds, Math.max(1, rounds.length));
    const avail = this.avail[playerId] || {};
    const canEdit = r => !this.t.rounds.some(x => x.no === r && x.status !== 'draft');
    return {
      // Ad sunucuda şifreli; öğrencinin kendi adı yalnız kendi tarayıcısında durur.
      section: e.section, nickname: e.nickname, avatarEditable: !this.t.rulesLocked, unreadMessages: this.unreadForPlayer(playerId),
      round: { current: rounds.length ? roundNo : 0, total: this.cfg.rules.rounds },
      points: st?.points ?? 0,
      record: { wins: st?.wins ?? 0, losses: st?.losses ?? 0, byes: st?.byes ?? 0 },
      // Saati açılmış her tur listelenir; öğrenci yeni turun saatlerini kartından seçer.
      availability: Object.fromEntries([...new Set([...Object.keys(avail), ...Object.keys(this.slots).filter(r => (this.slots[r] || []).length)])]
        .map(Number).filter(r => r >= 1 && r <= this.cfg.rules.slotRounds).sort((a, b) => a - b)
        .map(r => {
          const a = avail[r] || { slots: [], noneFit: false };
          // Tercih sırası olmadan kaydedilmiş seçim ya da son seçimden sonra açılan saat: öğrenciye duyurulur.
          const newSlots = a.ranked ? (this.slots[r] || []).filter(s => (s.addedAt || 0) > (a.updatedAt || 0)).map(s => s.label) : [];
          const touched = a.slots.length || a.noneFit;
          return [r, { slots: a.slots.map(id => ({ id, label: this.slotLabelOf(r, id) })), noneFit: a.noneFit, editable: canEdit(r),
            ranked: Boolean(a.ranked), needsUpdate: canEdit(r) && Boolean(touched) && (!a.ranked || newSlots.length > 0), newSlots }];
        })),
      next, history,
      status: this.t.status,
      final: this.t.status === 'final' ? { rank: this.t.finalStandings.find(x => x.id === playerId)?.rank ?? null } : null,
    };
  }

  slotLabelOf(round, id) {
    return (this.slots[round] || []).find(s => s.id === id)?.label || id;
  }

  /** Öğrenci avatar hayvanını ilk tur yayımlanana dek değiştirebilir; renk yeniden atanır. */
  async changeAvatar(playerId, body, now) {
    if (this.t.rulesLocked) return fail(409, 'LOCKED', { message: 'Turnuva başladı; avatar artık değiştirilemez.' });
    const r = changeAnimal(this.reg, playerId, String(body?.animal ?? ''), randomHex(8));
    if (!r.ok) return fail(400, 'INVALID_ANIMAL', { message: 'Listeden bir hayvan seç.' });
    await this.saveCore();
    return json({ ok: true, card: this.card(playerId, now) });
  }

  async saveAvailability(playerId, body, now) {
    const r = Number(body?.round);
    if (!(r >= 1 && r <= this.cfg.rules.slotRounds)) return fail(400, 'INVALID_ROUND');
    if (this.t.rounds.some(x => x.no === r && x.status !== 'draft')) return fail(409, 'USE_RESCHEDULE');
    const clean = this.cleanAvailability({ [r]: body })[r];
    this.avail[playerId] = { ...(this.avail[playerId] || {}), [r]: { ...clean, updatedAt: now } };
    await this.saveCore();
    return json({ ok: true, card: this.card(playerId, now) });
  }

  async requestReschedule(playerId, body, now) {
    const note = String(body?.note ?? '').slice(0, 200);
    this.reschedules.push({ playerId, matchId: body?.matchId || null, round: Number(body?.round) || null, note, at: now, open: true });
    await this.saveCore();
    return json({ ok: true });
  }

  /* ── Ortak maç saati teklifi ── */

  /** Teklif kuralları için bağlam: turun günleri, oyun aralığı, maçın hâlâ açık olup olmadığı. */
  dealCtx(m, now) {
    // Eşleşmeden sonra saat belirlenen turlarda: yayının ertesi gününden turun son gününe kadar.
    const publishedAt = this.t.rounds.find(x => x.no === m.round)?.publishedAt;
    const days = m.round > this.cfg.rules.slotRounds ? dealDays(this.slots[m.round], publishedAt) : allowedDays(this.slots[m.round]);
    return {
      days: days.length ? days : [istDay(m.scheduledAt)],
      rules: this.cfg.rules,
      now,
      // Teklif ve yanıt maç saatinden 30 dakika öncesine kadar.
      open: (!m.summary || m.summary.phase === 'scheduled') && now < dealClosesAt(m.scheduledAt),
    };
  }

  dealFor(m, color, now) {
    const ctx = this.dealCtx(m, now);
    const w = windowOf(this.cfg.rules);
    return { ...dealView(m.deal || emptyDeal(), color, ctx), days: ctx.days, window: { from: w.fromLabel, last: w.lastLabel } };
  }

  playerMatch(playerId, matchId) {
    const m = this.matches[matchId];
    if (!m) return { error: fail(404, 'NO_MATCH') };
    const color = m.blackId === playerId ? 'black' : m.whiteId === playerId ? 'white' : null;
    if (!color) return { error: fail(403, 'FORBIDDEN') };
    if (this.t.results.has(matchId)) return { error: fail(409, 'FINISHED', { message: 'Bu maç bitti.' }) };
    return { m, color };
  }

  /** Kesinleşen saati maç masasına yazar; masa başlamışsa saat değişmez. */
  /**
   * Kesinleşmiş sonucu düzeltir (kapanmış turda da). winner: black | white | none (ikisi de kaybetti).
   * Önce maç nesnesi güncellenir; puan tablosu onun yeni kaydından yeniden hesaplanır.
   */
  async correctResult(body, now) {
    const mt = this.matches[body?.matchId];
    if (!mt) return fail(404, 'NO_MATCH');
    if (!this.t.results.has(body.matchId)) return fail(409, 'NOT_FINISHED', { message: 'Bu maç henüz bitmedi; karar maç ekranından verilir.' });
    const winner = { black: 1, white: 2, none: 0 }[body.winner];
    if (winner === undefined) return fail(400, 'INVALID_WINNER');
    const note = String(body.note || '').trim().slice(0, 200);
    if (!note) return fail(400, 'NOTE_REQUIRED', { message: 'Düzeltmenin nedenini kısaca yazın.' });
    const reason = winner === 0 ? 'forfeit' : body.reason === 'forfeit' ? 'forfeit' : 'referee';
    const res = await this.env.MATCH.get(this.env.MATCH.idFromName(body.matchId)).fetch('https://do/correct', { method: 'POST', body: JSON.stringify({ winner, reason, note }) }).catch(() => null);
    if (!res?.ok) return fail(409, 'CORRECT_FAILED', { message: 'Sonuç düzeltilemedi. Bir daha deneyin.' });
    const { record } = await res.json();
    const r = applyCorrection(this.t, record, { note, now });
    if (!r.ok) return fail(409, r.reason, { message: r.reason === 'TOURNAMENT_FINAL' ? 'Turnuva bitti; sonuç artık değişmez.' : 'Sonuç düzeltilemedi.' });
    if (mt.summary) mt.summary = { ...mt.summary, result: { winner: winner ? (winner === 1 ? 'black' : 'white') : null, reason, score: null, corrected: true } };
    await this.saveCore();
    return json({ ok: true });
  }

  async applyTime(matchId, startsAt, now) {
    const m = this.matches[matchId];
    const stub = this.env.MATCH.get(this.env.MATCH.idFromName(matchId));
    const res = await stub.fetch('https://do/reschedule', { method: 'POST', body: JSON.stringify({ scheduledAt: startsAt, slotLabel: slotLabel(startsAt) }) });
    if (!res.ok) return false;
    m.scheduledAt = startsAt;
    m.confirmed = { black: true, white: true };
    return true;
  }

  async timeProposal(playerId, body, now) {
    const { m, color, error } = this.playerMatch(playerId, body?.matchId);
    if (error) return error;
    const startsAt = body?.startsAt !== undefined ? Number(body.startsAt) : istToMs(body?.day, body?.time);
    const deal = structuredClone(m.deal || emptyDeal());
    const r = propose(deal, color, startsAt ?? NaN, this.dealCtx(m, now));
    if (!r.ok) return fail(409, r.code, { message: r.message });
    m.deal = deal;
    this.audit('timeProposal', { matchId: body.matchId, by: color, startsAt }, now);
    await this.saveCore();
    return json({ ok: true, card: this.card(playerId, now) });
  }

  async timeResponse(playerId, body, now) {
    const { m, color, error } = this.playerMatch(playerId, body?.matchId);
    if (error) return error;
    const deal = structuredClone(m.deal || emptyDeal());
    const r = respond(deal, color, Boolean(body?.accept), this.dealCtx(m, now));
    if (!r.ok) return fail(409, r.code, { message: r.message });
    if (r.accepted && !await this.applyTime(body.matchId, r.startsAt, now)) return fail(409, 'CLOSED', { message: 'Maç başladı; saat artık değiştirilemez.' });
    m.deal = deal;
    this.audit('timeResponse', { matchId: body.matchId, by: color, accepted: r.accepted, startsAt: r.startsAt }, now);
    await this.saveCore();
    return json({ ok: true, accepted: r.accepted, card: this.card(playerId, now) });
  }

  async confirmTime(playerId, body) {
    const m = this.matches[body?.matchId];
    if (!m) return fail(404, 'NO_MATCH');
    const color = m.blackId === playerId ? 'black' : m.whiteId === playerId ? 'white' : null;
    if (!color) return fail(403, 'FORBIDDEN');
    m.confirmed = { ...(m.confirmed || {}), [color]: true };
    await this.saveCore();
    return json({ ok: true });
  }

  /* ── Maçtan gelen bildirim ── */

  async matchUpdate({ summary, result }) {
    const m = this.matches[summary.matchId];
    if (!m) return fail(404, 'NO_MATCH');
    m.summary = summary;
    await this.raiseAlerts(summary, Date.now());
    let recorded = null;
    if (result) recorded = recordResult(this.t, result);
    await this.saveCore();
    return json({ ok: true, recorded });
  }

  /* ── Öğretmen ── */

  async teacher(route, method, request, now) {
    const body = method === 'POST' ? await readJson(request, route.startsWith('allowlist') ? 1_500_000 : 32768) : null;
    const nameOf = id => { const e = this.reg.byId.get(id); return e ? { name: e.name, section: e.section, nickname: e.nickname } : { name: '?', section: '', nickname: '' }; };
    switch (`${method} ${route}`) {
      case 'GET key': return json({ publicKey: this.settings.teacherKey?.publicJwk || null, wrapped: this.settings.teacherKey?.wrapped || null, locked: this.reg.byId.size > 0 });
      case 'POST key': {
        // Sunucu yalnız açık anahtarı ve parolayla sarılmış gizli anahtarı görür; ikisini de çözemez.
        if (!isPublicJwk(body?.publicKey) || !isWrappedKey(body?.wrapped)) return fail(400, 'BAD_KEY');
        if (this.settings.teacherKey && this.reg.byId.size > 0) return fail(409, 'KEY_LOCKED', { message: 'Kayıt başladıktan sonra anahtar değiştirilemez: eski kayıtların adları okunamaz olur.' });
        const { kty, crv, x, y } = body.publicKey;
        const { v, iterations, salt, iv, ct } = body.wrapped;
        this.settings.teacherKey = { publicJwk: { kty, crv, x, y }, wrapped: { v, iterations, salt, iv, ct }, setAt: now };
        this.audit('teacherKey', {}, now);
        await this.saveCore();
        return json({ ok: true });
      }
      case 'GET entries': return json(this.entriesView());
      case 'GET allowlist': return json(this.allowlistView());
      case 'GET alerts': {
        const open = Object.values(this.matches).filter(x => x.summary?.referee?.requested && x.summary.phase !== 'finished')
          .map(x => ({ matchId: x.summary.matchId, round: x.summary.round, table: x.summary.table }));
        return json({ alerts: this.notify.alerts.slice(-30), open, devices: this.notify.subs.length, push: Boolean(this.vapid()), unreadMessages: this.unreadForTeacher() });
      }
      case 'GET messages': {
        const threads = Object.entries(this.msgs.threads).map(([pid, th]) => ({
          playerId: pid, ...nameOf(pid), last: th.at(-1)?.at || 0,
          unread: th.filter(x => x.from === 'player' && x.at > (this.msgs.readT[pid] || 0)).length,
          items: th.slice(-30),
        })).sort((a, b) => b.last - a.last);
        return json({ threads, presets: REPLY_PRESETS });
      }
      case 'POST messages-reply': {
        const pid = String(body?.playerId || '');
        if (!this.reg.byId.has(pid)) return fail(404, 'NO_PLAYER');
        const text = cleanNote(body?.text);
        if (!text) return fail(400, 'EMPTY', { message: 'Yanıt boş olamaz.' });
        const item = { id: randomHex(6), at: now, from: 'teacher', text };
        this.msgs.threads[pid] = [...(this.msgs.threads[pid] || []), item].slice(-MSG_KEEP);
        this.msgs.readT[pid] = now;
        await this.saveMsgs();
        return json({ ok: true });
      }
      case 'POST messages-read': {
        const pid = String(body?.playerId || '');
        if (!this.msgs.threads[pid]) return fail(404, 'NO_THREAD');
        this.msgs.readT[pid] = now;
        await this.saveMsgs();
        return json({ ok: true, unreadMessages: this.unreadForTeacher() });
      }
      case 'GET push-key': return json({ publicKey: vapidPublicKey(this.vapid()) });
      case 'POST push-subscribe': {
        if (!this.vapid()) return fail(409, 'NO_PUSH_KEY', { message: 'Telefon bildirimi için sunucu anahtarı kurulmamış.' });
        const sub = cleanSubscription(body?.subscription, this.pushOpts());
        if (!sub) return fail(400, 'BAD_SUBSCRIPTION', { message: 'Bu tarayıcının bildirim aboneliği tanınmadı.' });
        const label = String(body?.label || '').slice(0, 40);
        this.notify.subs = [...this.notify.subs.filter(s => s.endpoint !== sub.endpoint), { ...sub, label, at: now }].slice(-10);
        this.audit('pushSubscribe', { devices: this.notify.subs.length }, now);
        await Promise.all([this.saveNotify(), this.saveCore()]);
        return json({ ok: true, devices: this.notify.subs.length });
      }
      case 'POST push-unsubscribe': {
        this.notify.subs = this.notify.subs.filter(s => s.endpoint !== String(body?.endpoint || ''));
        await this.saveNotify();
        return json({ ok: true, devices: this.notify.subs.length });
      }
      case 'POST push-test': {
        const r = await this.pushAll({ title: '🔔 Deneme bildirimi', body: 'Hakem çağrıları bu cihaza böyle gelecek.', url: '/turnuva.html#ogretmen/canli', tag: 'deneme' });
        return json({ ok: r.some(x => x.ok), sent: r.filter(x => x.ok).length, devices: this.notify.subs.length, statuses: r.map(x => x.status) });
      }
      case 'POST allowlist': return this.saveAllowlist(body, now);
      case 'POST allowlist-checks': return this.addNameChecks(body, now);
      case 'POST shown-names': return this.saveShownNames(body, now);
      case 'POST registration': this.settings.registrationOpen = Boolean(body.open); this.audit('registration', { open: this.settings.registrationOpen }, now); await this.saveCore(); return json({ ok: true });
      case 'POST late-registration': {
        if (!body.open) { this.settings.lateRound = null; this.audit('lateRegistration', { open: false }, now); await this.saveCore(); return json({ ok: true, lateRound: null }); }
        const r = this.lateCandidate();
        if (!r) return fail(409, 'LATE_NOT_ALLOWED', { message: 'Geç kayıt yalnız bir tur kapandıktan sonra, sonraki tur yayınlanmadan açılabilir.' });
        this.settings.lateRound = r;
        this.audit('lateRegistration', { open: true, round: r }, now);
        await this.saveCore();
        return json({ ok: true, lateRound: r });
      }
      case 'POST verify': {
        const e = this.reg.byId.get(body.entryId);
        if (!e) return fail(404, 'NO_ENTRY');
        e.verified = Boolean(body.verified);
        if (body.active !== undefined) e.active = Boolean(body.active);
        this.audit('verifyEntry', { entryId: e.id, verified: e.verified, active: e.active }, now);
        await this.saveCore();
        return json({ ok: true });
      }
      case 'POST reset-pin': {
        const e = this.reg.byId.get(body.entryId);
        if (!e) return fail(404, 'NO_ENTRY');
        this.resetAllowed[e.id] = now + RESET_WINDOW_MS;
        this.revokeSessions(e.id);
        this.audit('resetPin', { entryId: e.id }, now);
        await Promise.all([this.saveCore(), this.saveSessions()]);
        return json({ ok: true, validUntil: this.resetAllowed[e.id] });
      }
      case 'POST slots': {
        const r = Number(body.round);
        if (!(r >= 1 && r <= this.cfg.rules.rounds)) return fail(400, 'INVALID_ROUND');
        if (this.t.rounds.some(x => x.no === r && x.status !== 'draft')) return fail(409, 'ROUND_PUBLISHED');
        const starts = [...new Set((body.startsAt || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
        const before = new Map((this.slots[r] || []).map(s => [s.id, s]));
        // addedAt: sonradan eklenen saati öğrencinin kartında "yeni saat" diye duyurmak için.
        this.slots[r] = starts.map(ms => { const id = `r${r}-${ms}`; return { id, startsAt: ms, label: slotLabel(ms), addedAt: before.has(id) ? (before.get(id).addedAt || 0) : now }; });
        this.audit('slots', { round: r, count: starts.length }, now);
        await this.saveCore();
        return json({ ok: true, slots: this.slots[r] });
      }
      case 'POST draft': return this.draft(body, now, nameOf);
      case 'POST swap-colors': {
        const r = swapColors(this.t, Number(body.round), Number(body.table), { note: body.note, now });
        await this.saveCore();
        return json(r, r.ok ? 200 : 409);
      }
      case 'POST publish': return this.publish(body, now);
      case 'GET live': return json(this.teacherLive(now, nameOf));
      case 'POST result-correct': return this.correctResult(body, now);
      case 'POST match-time': {
        const mt = this.matches[body.matchId];
        if (!mt) return fail(404, 'NO_MATCH');
        const startsAt = body.startsAt !== undefined ? Number(body.startsAt) : istToMs(body.day, body.time);
        if (!Number.isFinite(startsAt) || startsAt <= now) return fail(400, 'BAD_TIME', { message: 'Gelecekte bir saat seçin.' });
        if (mt.summary && mt.summary.phase !== 'scheduled') return fail(409, 'STARTED', { message: 'Maç başladı; saat değiştirilemez.' });
        const deal = structuredClone(mt.deal || emptyDeal());
        teacherSet(deal, startsAt, now);
        if (!await this.applyTime(body.matchId, startsAt, now)) return fail(409, 'STARTED', { message: 'Maç başladı; saat değiştirilemez.' });
        mt.deal = deal;
        this.audit('matchTime', { matchId: body.matchId, startsAt }, now);
        await this.saveCore();
        return json({ ok: true, slotLabel: slotLabel(startsAt) });
      }
      case 'GET reschedules': return json(this.reschedules.map(x => ({ ...x, ...nameOf(x.playerId) })));
      case 'GET reports': return json(this.reports.map(x => ({ ...x, reporter: nameOf(x.reporterId).nickname, author: nameOf(x.authorId).nickname })));
      case 'POST close': {
        const r = closeRound(this.t, Number(body.round), { now, playerIds: [...this.reg.byId.keys()], acceptUnfinished: Boolean(body.acceptUnfinished), note: body.note || '' });
        await this.saveCore();
        return json(r, r.ok ? 200 : 409);
      }
      case 'GET standings': return json({ status: this.t.status, table: (this.t.finalStandings || currentStandings(this.t, [...this.reg.byId.keys()])).map(r => ({ ...r, ...nameOf(r.id) })) });
      case 'GET standings.csv': {
        const table = this.t.finalStandings || currentStandings(this.t, [...this.reg.byId.keys()]);
        return new Response('﻿' + standingsCsv(table, nameOf), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="turnuva-siralama.csv"', 'cache-control': 'no-store' } });
      }
      case 'GET audit': return json(this.t.audit);
      case 'GET games': return this.games(new URL(request.url).searchParams, nameOf);
      default: return fail(404, 'NOT_FOUND');
    }
  }

  audit(action, detail, now) { this.t.audit.push({ action, ...detail, at: now }); }

  /**
   * Öğretmen listeyi kendi tarayıcısında şifreler: her satırda düz numara (yalnız
   * özet için, saklanmaz), şifreli numara ve şifreli ad. mode: add | replace.
   * Kayıtlı öğrencinin satırı "replace" ile de silinmez.
   */
  async saveAllowlist(body, now) {
    if (!this.settings.teacherKey) return fail(409, 'NO_KEY', { message: 'Önce ad şifreleme anahtarını oluşturun.' });
    const rows = Array.isArray(body?.entries) ? body.entries : null;
    if (!rows || rows.length > 2000) return fail(400, 'INVALID', { message: 'Liste okunamadı ya da 2000 satırı aşıyor.' });
    const next = body.mode === 'replace' ? {} : { ...this.allow };
    if (body.mode === 'replace') for (const [k, v] of Object.entries(this.allow)) if (this.reg.bySchoolNo.has(k)) next[k] = v;
    const bad = [];
    for (const [i, r] of rows.entries()) {
      const no = String(r?.schoolNo ?? '').trim();
      const check = nameCheckForm(r?.nameCheck);
      if (!/^\d{1,8}$/.test(no) || !isSealed(r?.name) || !isSealed(r?.schoolNoSealed) || check.length < 3) { bad.push(i + 1); continue; }
      next[await schoolNoKey(no, this.pepper())] = { name: r.name, schoolNo: r.schoolNoSealed, check: await sealForServer(check, this.pepper()), addedAt: now };
    }
    if (bad.length) return fail(400, 'INVALID_ROWS', { rows: bad.slice(0, 20), message: `Okunamayan satırlar: ${bad.slice(0, 20).join(', ')}` });
    this.allow = next;
    this.audit('allowlist', { mode: body.mode === 'replace' ? 'replace' : 'add', rows: rows.length, total: Object.keys(next).length }, now);
    await Promise.all([this.saveAllow(), this.saveCore()]);
    return json({ ok: true, total: Object.keys(next).length });
  }

  allowlistView() {
    return {
      total: Object.keys(this.allow).length,
      lateRound: this.lateRound(),
      lateCandidate: this.lateCandidate(),
      rulesLocked: this.t.rulesLocked,
      entries: Object.entries(this.allow).map(([k, v]) => {
        const e = this.reg.bySchoolNo.get(k);
        return { key: k, name: v.name, schoolNo: v.schoolNo, registered: Boolean(e), entryId: e?.id || null, checked: Boolean(v.check), lateRound: e?.lateRound || null };
      }),
    };
  }

  /** Ad kontrolü eklenmeden önce yüklenmiş satırlar: öğretmen tarayıcısı adların sade biçimini gönderir. */
  async addNameChecks(body, now) {
    const rows = Array.isArray(body?.entries) ? body.entries.slice(0, 2000) : [];
    let n = 0;
    for (const r of rows) {
      const v = this.allow[r?.key], check = nameCheckForm(r?.nameCheck);
      if (!v || v.check || check.length < 3) continue;
      v.check = await sealForServer(check, this.pepper()); n++;
    }
    if (n) { this.audit('allowlistChecks', { rows: n }, now); await Promise.all([this.saveAllow(), this.saveCore()]); }
    return json({ ok: true, updated: n });
  }

  /** Oyun kayıtları (SGF). Yalnız öğretmen: listedeki gerçek adlar ve şubelerle. */
  async games(q, nameOf) {
    const only = q.get('match'), round = Number(q.get('round')) || null;
    const ids = Object.keys(this.matches).filter(id => (only ? id === only : !round || this.matches[id].round === round));
    if (only && !ids.length) return fail(404, 'NO_MATCH');
    const out = await Promise.all(ids.map(id => this.gameRecord(id)));
    return json({ games: out.filter(Boolean).sort((a, b) => a.round - b.round || a.table - b.table) });
  }

  /** Tek oyunun kaydı ve SGF metni; adlar listedeki biçimiyle (yoksa takma ad). */
  async gameRecord(id) {
    const m = this.matches[id];
    const who = pid => ({ name: this.shownPlain.get(pid) || this.reg.byId.get(pid)?.nickname || '', section: this.reg.byId.get(pid)?.section || '', nickname: this.reg.byId.get(pid)?.nickname || '' });
    const res = await this.env.MATCH.get(this.env.MATCH.idFromName(id)).fetch('https://do/record').catch(() => null);
    if (!res?.ok) return null;
    const r = await res.json();
    const black = who(m.blackId), white = who(m.whiteId);
    return {
      matchId: id, round: m.round, table: m.table, phase: r.phase, moves: r.moves.length, black, white,
      result: r.result ? { winner: r.result.winner ? (r.result.winner === 1 ? 'black' : 'white') : null, reason: r.result.reason } : null,
      file: `tur${m.round}-masa${m.table}-${fileSlug(black.name)}-${fileSlug(white.name)}.sgf`,
      sgf: toSgf({ moves: r.moves, result: r.result, black, white, rules: this.cfg.rules, round: m.round, table: m.table, date: r.startedAt || r.scheduledAt }),
    };
  }

  /** Öğrenci yalnız kendi, bitmiş oyununu indirir (oyun sürerken kayıt verilmez). */
  async playerSgf(playerId, body) {
    const m = this.matches[body?.matchId];
    if (!m || (m.blackId !== playerId && m.whiteId !== playerId)) return fail(403, 'NOT_YOUR_MATCH');
    if (!this.t.results.has(body.matchId)) return fail(409, 'NOT_FINISHED', { message: 'Oyun bitince indirebilirsin.' });
    const g = await this.gameRecord(body.matchId);
    if (!g) return fail(503, 'UNAVAILABLE', { message: 'Kayıt şu an alınamadı; biraz sonra tekrar dene.' });
    return json({ file: g.file, sgf: g.sgf });
  }

  /** Öğretmen tarayıcısının açtığı adlar: eşleşen rakibin kartında görünür. */
  async saveShownNames(body, now) {
    const rows = Array.isArray(body?.entries) ? body.entries.slice(0, 2000) : [];
    let n = 0;
    for (const r of rows) {
      const id = String(r?.id ?? ''), name = cleanNote(r?.name, 60);
      if (!this.reg.byId.has(id) || name.length < 2 || isSealed(name) || this.shownPlain.get(id) === name) continue;
      this.shown[id] = await sealForServer(name, this.pepper());
      this.shownPlain.set(id, name); n++;
    }
    if (n) { this.audit('shownNames', { rows: n }, now); await Promise.all([this.saveShown(), this.saveCore()]); }
    return json({ ok: true, updated: n });
  }

  entriesView() {
    const all = [...this.reg.byId.values()];
    return {
      sections: this.cfg.sections,
      registrationOpen: this.settings.registrationOpen,
      allowTotal: Object.keys(this.allow).length,
      rulesLocked: this.t.rulesLocked,
      slots: this.slots,
      entries: all.map(e => {
        const a = this.avail[e.id] || {};
        return {
          id: e.id, name: e.name, schoolNo: e.schoolNo, section: e.section, nickname: e.nickname, verified: e.verified, active: e.active, createdAt: e.createdAt,
          shown: this.shownPlain.has(e.id),
          listName: this.allow[e.lookupKey]?.name || null,
          availability: Object.fromEntries(Object.entries(a).map(([r, x]) => [r, { count: x.slots.length, noneFit: x.noneFit, ranked: Boolean(x.ranked) }])),
          resetPending: Boolean(this.resetAllowed[e.id]),
        };
      }),
    };
  }

  participants(roundNo) {
    const slotMode = roundNo <= this.cfg.rules.slotRounds;
    return [...this.reg.byId.values()].filter(e => e.active).map(e => ({ id: e.id, section: e.section, slots: slotMode ? (this.avail[e.id]?.[roundNo]?.slots || []) : [] }));
  }

  async draft(body, now, nameOf) {
    const last = this.t.rounds.at(-1);
    const roundNo = last && last.status === 'draft' ? last.no : (last ? last.no + 1 : 1);
    const seed = body?.seed || randomHex(6);
    const r = draftRound(this.t, { participants: this.participants(roundNo), seed, now, absent: this.absentFrom(roundNo - 1) });
    if (!r.ok) return json(r, 409);
    // Saatsiz turlar: önce puanla eşleştirilir; masalar öğretmenin açtığı saatlere sırayla, eşit dağıtılır
    // (ör. cuma 20.00 ve cumartesi 20.00: tek masalar cuma, çift masalar cumartesi). Rakipler sonra başka saatte anlaşabilir.
    if (!r.round.slotMode) {
      const list = [...(this.slots[roundNo] || [])].sort((a, b) => a.startsAt - b.startsAt);
      r.round.pairing.pairs.forEach((p, k) => {
        const s = list.length ? list[k % list.length] : null;
        p.slot = s ? s.id : null;
        p.alternatives = list.filter(x => x.id !== p.slot).map(x => x.id);
      });
    }
    this.audit('draftRound', { round: roundNo, draftVersion: r.round.draftVersion, seed }, now);
    await this.saveCore();
    return json({ ok: true, round: this.draftView(r.round, nameOf) });
  }

  /** Önceki turda maçına gelmeyenler: maç özetindeki "hazır" bilgisi ve kazanansız hükmen sonuç. */
  absentFrom(roundNo) {
    const prev = this.t.rounds.find(x => x.no === roundNo);
    if (!prev || prev.status === 'draft') return [];
    return noShowPlayers((prev.matches || []).map(mt => ({
      blackId: mt.blackId, whiteId: mt.whiteId,
      ready: this.matches[mt.id]?.summary?.ready || null,
      result: this.t.results.get(mt.id) || null,
    })));
  }

  draftView(round, nameOf) {
    const away = new Set(round.pairing.absent || []);
    return {
      no: round.no, draftVersion: round.draftVersion, seed: round.seed, slotMode: round.slotMode, feasibility: round.feasibility,
      pairs: round.pairing.pairs.map(p => ({ ...p, black: nameOf(p.blackId), white: nameOf(p.whiteId), slotLabel: p.slot ? this.slotLabelOf(round.no, p.slot) : null, blackAbsent: away.has(p.blackId), whiteAbsent: away.has(p.whiteId) })),
      absent: [...away].map(id => ({ id, ...nameOf(id) })),
      bye: round.pairing.bye ? nameOf(round.pairing.bye) : null,
      unpaired: round.pairing.unpaired.map(id => ({ id, ...nameOf(id) })),
      reasons: round.pairing.reasons,
    };
  }

  async publish(body, now) {
    const roundNo = Number(body.round);
    const round = this.t.rounds.find(x => x.no === roundNo);
    if (round?.status === 'draft' && round.pairing.pairs.some(p => !p.slot)) return fail(409, 'NO_SLOT', { message: 'Her masa için bir başlangıç saati gerekli.' });
    const slotsById = Object.fromEntries((this.slots[roundNo] || []).map(s => [s.id, s]));
    const pairSlot = new Map((round?.pairing.pairs || []).map(p => [p.table, p.slot]));
    const r = publishRound(this.t, roundNo, Number(body.draftVersion), { now });
    if (!r.ok) return json(r, 409);
    for (const mt of r.matches) {
      if (this.matches[mt.id]) continue;
      const publicId = randomHex(9);
      const slot = slotsById[pairSlot.get(mt.table) || mt.slot];
      this.matches[mt.id] = { publicId, round: mt.round, table: mt.table, blackId: mt.blackId, whiteId: mt.whiteId, slot: slot?.id || null, scheduledAt: slot?.startsAt ?? now, confirmed: {}, summary: null };
      this.publicIndex[publicId] = mt.id;
    }
    await this.saveCore();
    // Masaları aç. Tekrar yayında eksik kalanlar yeniden denenir; init tekrarı etkisizdir.
    const results = await Promise.all(r.matches.map(mt => this.initMatch(mt.id)));
    return json({ ok: true, duplicate: Boolean(r.duplicate), matches: r.matches.map(m => m.id), bye: r.bye, opened: results.filter(Boolean).length });
  }

  async initMatch(matchId) {
    const m = this.matches[matchId];
    const nick = id => this.reg.byId.get(id)?.nickname || '';
    // Gerçek ad ve şube yalnız öğretmen görünümünde kullanılır; oyuncu ve izleyici takma ad görür.
    const who = id => { const e = this.reg.byId.get(id); return { name: e?.name || '', section: e?.section || '' }; };
    const stub = this.env.MATCH.get(this.env.MATCH.idFromName(matchId));
    const res = await stub.fetch('https://do/init', {
      method: 'POST',
      body: JSON.stringify({
        meta: { matchId, tournamentId: this.cfg.id, publicId: m.publicId, nicknames: { 1: nick(m.blackId), 2: nick(m.whiteId) }, names: { 1: who(m.blackId), 2: who(m.whiteId) }, slotLabel: slotLabel(m.scheduledAt) },
        spec: { id: matchId, round: m.round, table: m.table, blackId: m.blackId, whiteId: m.whiteId, scheduledAt: m.scheduledAt, autoStart: Boolean(m.slot), rules: this.cfg.rules },
      }),
    });
    return res.ok;
  }

  teacherLive(now, nameOf) {
    const rank = s => (!s ? 5 : s.referee?.requested && s.phase !== 'finished' ? 0 : s.noShow && (s.phase === 'scheduled' || s.phase === 'playing') ? 1 : s.phase === 'counting' || s.phase === 'review' ? 2 : s.phase === 'playing' ? 3 : s.phase === 'scheduled' ? 4 : 6);
    const rows = Object.entries(this.matches).map(([matchId, m]) => ({
      matchId, round: m.round, table: m.table, scheduledAt: m.scheduledAt, slotLabel: slotLabel(m.scheduledAt),
      black: nameOf(m.blackId).name, white: nameOf(m.whiteId).name, blackNick: nameOf(m.blackId).nickname, whiteNick: nameOf(m.whiteId).nickname,
      blackSection: nameOf(m.blackId).section, whiteSection: nameOf(m.whiteId).section, confirmed: m.confirmed, summary: m.summary,
      deal: m.deal ? { agreed: m.deal.agreed?.by || null, pending: m.deal.proposals.some(p => p.status === 'pending' && p.startsAt > now), used: m.deal.proposals.length } : null,
    }));
    const current = Math.max(0, ...rows.map(r => r.round));
    const cur = rows.filter(r => r.round === current).sort((a, b) => rank(a.summary) - rank(b.summary) || a.table - b.table);
    const count = ph => cur.filter(r => (r.summary?.phase || 'scheduled') === ph).length;
    return {
      serverNow: now, round: current, status: this.t.status, roundStatus: this.t.rounds.find(x => x.no === current)?.status || null,
      draftRound: this.t.rounds.find(x => x.status === 'draft')?.no || null,
      counts: { waiting: count('scheduled'), playing: count('playing'), counting: count('counting') + count('review'), referee: cur.filter(r => r.summary?.referee?.requested && r.summary.phase !== 'finished').length, finished: count('finished') },
      tables: cur,
      unpaired: (this.t.rounds.find(x => x.no === current)?.unpaired || []).map(id => nameOf(id)),
    };
  }
}

function bearer(request) {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}
