/**
 * core/tournament/config.js
 *
 * Okul turnuvasının tek ayar kaynağı. Kayıt formu, öğretmen filtreleri,
 * raporlar, sunucu ve testler şube listesini ve kuralları buradan okur.
 * Saf modül: DOM, ağ ve saat bilmez; tarayıcıda ve Worker'da aynen çalışır.
 */

export const SECTIONS = Object.freeze(['5-A', '5-B', '5-C', '6-A', '6-B', '7-A', '7-B', '8-A']);

export const DEFAULT_RULES = Object.freeze({
  boardSize: 9,            // bu turnuvada sabit; başka boyut reddedilir
  rounds: 5,
  komi: 3.5,
  handicap: 0,
  scoring: 'area',         // Çin tipi alan sayımı
  koRule: 'simple',        // basit ko; daha uzun döngü hakeme gider
  clock: Object.freeze({ initialMs: 20 * 60 * 1000, incrementMs: 10 * 1000 }),
  slotMinutes: 75,         // randevu planlama aralığı; maç bitirme sınırı değildir
  noShowWaitMinutes: 10,   // randevudan sonra gelmeyen öğretmene bildirilir; saati zaten işler
  slotRounds: 1,           // yalnız 1. turda öğrenciler önceden saat seçer; 2. turdan sonra eşleşen rakipler
                           // saati kendileri belirler (timeDeal). Turun 2 gününü öğretmen her turdan sonra açar.
  slotPicks: 3,            // öğrenci her tur için tam 3 uygun saat işaretler
  slotWindow: Object.freeze({ from: '18.00', to: '22.15' }), // oyun saatleri; son başlangıç = bitiş − slotMinutes (21.00)
  timezone: 'Europe/Istanbul',
});

/** Etkinlik ayarı: varsayılanların üstüne yalnız izin verilen alanlar yazılır. */
export function createTournamentConfig({ id, title, sections = SECTIONS, rules = {} } = {}) {
  if (!id || typeof id !== 'string') throw new Error('TOURNAMENT_ID_REQUIRED');
  const merged = { ...DEFAULT_RULES, ...rules, clock: Object.freeze({ ...DEFAULT_RULES.clock, ...(rules.clock || {}) }) };
  if (merged.boardSize !== 9) throw new Error('BOARD_SIZE_FIXED_9');
  if (!Number.isInteger(merged.rounds) || merged.rounds < 1) throw new Error('INVALID_ROUNDS');
  if (!Array.isArray(sections) || !sections.length || new Set(sections).size !== sections.length) {
    throw new Error('INVALID_SECTIONS');
  }
  return Object.freeze({
    id,
    title: title || 'Okul Go Turnuvası',
    sections: Object.freeze([...sections]),
    rules: Object.freeze(merged),
  });
}

export const isValidSection = (config, section) => config.sections.includes(section);
