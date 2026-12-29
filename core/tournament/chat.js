/**
 * core/tournament/chat.js
 *
 * Maç içi hazır mesaj sohbeti (pilot). Serbest yazı yok: istemci yalnız ifade
 * kimliği gönderir, metni sunucu bu tablodan üretir. Sohbetin kendi sıra
 * numarası vardır; hamle sürümünü ve saati etkilemez.
 *
 * Masadaki iki oyuncu hazır ifadelerle yazar; öğretmen (hakem) kısa serbest
 * yazıyla katılır ve bütün iletileri görür. Yalnız masadaki iki oyuncu ve öğretmen okur. Oyun ve sayımda açıktır;
 * beklemede, duraklamada (sistem bildirimleri hariç) ve bitmiş maçta kapalıdır.
 * Maç bitince olağan geçmiş silinir; bildirilen iletiler okulun saklama
 * planına göre ayrı tutulur. Yayın, SGF, CSV ve günlüklere sohbet girmez.
 */

export const PHRASES = Object.freeze({
  hello: { text: 'Merhaba!', phases: ['playing', 'counting'] },
  goodGame: { text: 'İyi oyunlar!', phases: ['playing', 'counting'] },
  connection: { text: 'Bağlantımda sorun var.', phases: ['playing', 'counting'] },
  thanks: { text: 'Teşekkür ederim.', phases: ['playing', 'counting'] },
  countTogether: { text: 'Sayımı birlikte kontrol edelim mi?', phases: ['counting'] },
  groupAlive: { text: 'Bence bu grup canlı.', phases: ['counting'] },
  gameOver: { text: 'Bence oyun bitti, pas veriyorum.', phases: ['playing'] },
  notOver: { text: 'Bence oyun bitmedi, devam edelim.', phases: ['playing', 'counting'] },
  borderOpen: { text: 'Sınırda açık nokta var, önce onu kapatalım.', phases: ['playing', 'counting'] },
  deadStone: { text: 'Bu taşlar bence ölü.', phases: ['counting'] },
});

export const SYSTEM_MESSAGES = Object.freeze({
  started: 'Maç başladı.',
  paused: 'Öğretmen maçı duraklattı.',
  resumed: 'Maç devam ediyor.',
  counting: 'İki pas verildi. Sayım başladı.',
  backToPlay: 'Sayım kabul edilmedi. Oyun kaldığı yerden sürüyor.',
  refereeCalled: 'Hakem çağrıldı.',
  chatDisabled: 'Öğretmen bu masanın sohbetini kapattı.',
});

export const CHAT_RATE_MS = 3000;
export const TEACHER_TEXT_MAX = 200;
export const CHAT_HISTORY = 20;

/** Maç evresini sohbet evresine çevirir: itiraz incelemesi sayım sayılır. */
const chatPhase = phase => (phase === 'review' ? 'counting' : phase);

export function createChat() {
  return { seq: 0, messages: [], seenIds: new Set(), lastSentAt: { 1: -Infinity, 2: -Infinity }, muted: { 1: false, 2: false }, disabled: false, reports: [] };
}

export function sendChat(chat, { matchPhase, paused, color, messageId, phraseId, now }) {
  if (!color) return { ok: false, reason: 'FORBIDDEN' };
  if (chat.seenIds.has(messageId)) return { ok: true, duplicate: true };
  if (chat.disabled) return { ok: false, reason: 'CHAT_DISABLED' };
  const phase = chatPhase(matchPhase);
  if (phase !== 'playing' && phase !== 'counting') return { ok: false, reason: 'CHAT_CLOSED' };
  if (paused) return { ok: false, reason: 'PAUSED' };
  const phrase = PHRASES[phraseId];
  if (!phrase || !phrase.phases.includes(phase)) return { ok: false, reason: 'INVALID_PHRASE' };
  if (now - chat.lastSentAt[color] < CHAT_RATE_MS) return { ok: false, reason: 'RATE_LIMITED' };
  chat.seenIds.add(messageId);
  chat.lastSentAt[color] = now;
  const message = { seq: ++chat.seq, color, phraseId, at: now };
  chat.messages.push(message);
  return { ok: true, message };
}

/**
 * Öğretmenin masaya yazdığı ileti: susturulamaz, duraklamada ve sohbet
 * kapalıyken de yazılır. Bitmiş maçta kapalıdır.
 */
export function teacherChat(chat, { matchPhase, text, now }) {
  if (matchPhase === 'finished') return { ok: false, reason: 'CHAT_CLOSED' };
  const clean = String(text ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, TEACHER_TEXT_MAX);
  if (!clean) return { ok: false, reason: 'EMPTY' };
  const message = { seq: ++chat.seq, color: 0, teacher: true, text: clean, at: now };
  chat.messages.push(message);
  return { ok: true, message };
}

/** Sistem duyurusu: susturulamaz, duraklamada da yazılır. */
export function systemMessage(chat, code, now) {
  if (!SYSTEM_MESSAGES[code]) throw new Error('UNKNOWN_SYSTEM_MESSAGE');
  const message = { seq: ++chat.seq, color: 0, system: code, at: now };
  chat.messages.push(message);
  return message;
}

const textOf = m => (m.system ? SYSTEM_MESSAGES[m.system] : m.teacher ? m.text : PHRASES[m.phraseId].text);

/**
 * Yetkili okuyucuya son iletiler (yeniden bağlanınca). Oyuncu susturduysa
 * rakibin iletileri gizlenir. viewer 'teacher' ise bütün iletiler döner.
 */
export function chatHistory(chat, viewer, limit = CHAT_HISTORY) {
  if (!viewer) return [];
  if (viewer === 'teacher') return chat.messages.slice(-limit).map(m => ({ ...m, text: textOf(m), mine: Boolean(m.teacher) }));
  return chat.messages
    .filter(m => m.color === 0 || m.color === viewer || !chat.muted[viewer])
    .slice(-limit)
    .map(m => ({ ...m, text: textOf(m), mine: m.color === viewer }));
}

export function muteChat(chat, color, on = true) {
  if (!color) return { ok: false, reason: 'FORBIDDEN' };
  chat.muted[color] = Boolean(on);
  return { ok: true };
}

/** Rakibin iletisini bildirir. Bildirim rakibe hiçbir görünümde gösterilmez. */
export function reportChat(chat, { color, seq, reason = '', now, matchId, players }) {
  const message = chat.messages.find(m => m.seq === seq);
  if (!message || message.color === 0 || message.color === color) return { ok: false, reason: 'INVALID_REPORT' };
  if (chat.reports.some(r => r.seq === seq && r.reporterColor === color)) return { ok: true, duplicate: true };
  chat.reports.push({ matchId, seq, phraseId: message.phraseId, sentAt: message.at, reporterId: players[color], authorId: players[message.color], reporterColor: color, reason: String(reason).slice(0, 200), at: now });
  return { ok: true };
}

export function disableChat(chat) { chat.disabled = true; }

/** Maç bitince: olağan geçmiş silinir, bildirim kayıtları kalır. */
export function clearChatOnFinish(chat) {
  chat.messages = [];
  chat.seenIds = new Set();
}
