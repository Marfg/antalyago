/**
 * core/tournament/messages.js
 *
 * Öğrenci → hakem/yönetici mesajları: hazır sorun seçenekleri, kısa not ve
 * öğretmenin kısa yanıtı. Sunucu ve sayfa aynı listeyi kullanır.
 */

/** `match: true` olanlar yalnız maç ekranında gösterilir. */
export const MSG_KINDS = [
  { id: 'no-show', text: 'Rakibim gelmedi', match: true },
  { id: 'connection', text: 'Bağlantım koptu ya da ekran dondu' },
  { id: 'misclick', text: 'Yanlış yere tıkladım', match: true },
  { id: 'clock', text: 'Saat ya da süre sorunu', match: true },
  { id: 'rules', text: 'Kural sorusu' },
  { id: 'schedule', text: 'Maç saatimle ilgili' },
  { id: 'account', text: 'Giriş, şifre ya da avatar' },
  { id: 'other', text: 'Başka bir sorun' },
];

/** Öğretmenin tek dokunuşla gönderebileceği yanıtlar. */
export const REPLY_PRESETS = [
  'Geliyorum, bekle.',
  'Saati durdurdum, bekleyin.',
  'Oyuna devam edin.',
  'Hallettim, sayfayı yenile.',
  'Maçtan sonra konuşalım.',
];

export const NOTE_MAX = 200;

/** Notu temizler: denetim karakterleri atılır, boşluklar toplanır, uzunluk kısılır. */
export function cleanNote(text, max = NOTE_MAX) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

export const kindOf = id => MSG_KINDS.find(k => k.id === id) || null;

/**
 * Öğrenci mesajını doğrular. "Başka bir sorun" seçildiyse not zorunludur.
 * @returns {{ok:true, kind:object, note:string} | {ok:false, code:string, message:string}}
 */
export function validateMessage({ kind, note } = {}) {
  const k = kindOf(kind);
  if (!k) return { ok: false, code: 'BAD_KIND', message: 'Sorunun türünü seç.' };
  const n = cleanNote(note);
  if (k.id === 'other' && !n) return { ok: false, code: 'NOTE_REQUIRED', message: 'Sorunu kısaca yaz.' };
  return { ok: true, kind: k, note: n };
}
