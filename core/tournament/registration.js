/**
 * core/tournament/registration.js
 *
 * Kayıt doğrulama ve okul numarası benzersizliği. Şifre burada yalnız biçim
 * olarak denetlenir; özetleme ve saklama sunucunundur (server/), şifre hiçbir
 * kayıtta düz metin durmaz.
 *
 * Ad ve okul numarası öğrencinin tarayıcısında öğretmen anahtarıyla
 * şifrelenir (`seal.js`): `validateIdentity` tarayıcıda düz metni,
 * `validateRegistration` sunucuda şifreli jetonları denetler. Sunucu okul
 * numarasını yalnız sırlı bir özet (`lookupKey`) olarak arar. Sunucudaki turnuva nesnesi tek iş parçacıklı
 * olduğu için `registerEntry` orada atomiktir: aynı numarayla eşzamanlı iki
 * başvurudan yalnız biri kart oluşturur, ikincisi mevcut kaydı değiştirmez.
 */
import { isValidSection } from './config.js?v=2026-12-20.1';
import { isSealed } from './seal.js?v=2026-12-20.1';
import { seededRandom } from './pairing.js?v=2026-12-20.1';

export const MESSAGES = Object.freeze({
  NAME_REQUIRED: 'Adını ve soyadını yaz.',
  SCHOOL_NO_INVALID: 'Okul numaran yalnız rakamlardan oluşmalı.',
  SECTION_INVALID: 'Şubeni listeden seç.',
  PIN_INVALID: 'Dört rakam seç.',
  PIN_MISMATCH: 'Şifreler aynı değil. Bir daha deneyelim.',
  ALREADY_REGISTERED: 'Bu bilgilerle kayıt oluşturulamadı. Turnuva öğretmenine danış.',
});

/** Tarayıcıda, şifrelemeden önce: ad ve okul numarasının düz metin denetimi. */
export function validateIdentity(input) {
  const errors = [];
  const name = String(input?.name ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 3 || name.length > 60 || !/\p{L}.*\s.*\p{L}/u.test(name)) errors.push('NAME_REQUIRED');
  const schoolNo = String(input?.schoolNo ?? '').trim();          // metin: baştaki sıfır korunur
  if (!/^\d{1,8}$/.test(schoolNo)) errors.push('SCHOOL_NO_INVALID');
  return errors.length ? { ok: false, errors } : { ok: true, value: { name, schoolNo } };
}

/**
 * Sunucuda: `name` ve `schoolNoSealed` şifreli jeton olmalı. Düz okul numarası
 * (`schoolNo`) yalnız arama özeti için gelir, saklanmaz.
 */
export function validateRegistration(input, config) {
  const errors = [];
  const name = String(input?.name ?? '');
  if (!isSealed(name)) errors.push('NAME_REQUIRED');
  const schoolNo = String(input?.schoolNo ?? '').trim();
  const schoolNoSealed = String(input?.schoolNoSealed ?? '');
  if (!/^\d{1,8}$/.test(schoolNo) || !isSealed(schoolNoSealed)) errors.push('SCHOOL_NO_INVALID');
  const section = String(input?.section ?? '');
  if (!isValidSection(config, section)) errors.push('SECTION_INVALID');
  const pin = String(input?.pin ?? '');
  if (!/^\d{4}$/.test(pin)) errors.push('PIN_INVALID');
  else if (input?.pinRepeat !== undefined && String(input.pinRepeat) !== pin) errors.push('PIN_MISMATCH');
  return errors.length ? { ok: false, errors } : { ok: true, value: { name, schoolNo, schoolNoSealed, section, pin } };
}

export function createRegistry() {
  return { bySchoolNo: new Map(), byId: new Map(), nicknames: new Set() };
}

/**
 * Kaydı ekler. Numara zaten varsa hiçbir şey değişmez ve hata, hesabın var
 * olup olmadığını söylemeyen genel bir metindir.
 * @param {{name, schoolNo, section, lookupKey?}} value  saklanacak ad ve numara
 *   (sunucuda şifreli jetonlar) ve benzersizlik anahtarı (varsayılan: schoolNo)
 */
export function registerEntry(registry, value, { id, nickname, now }) {
  const lookupKey = value.lookupKey ?? value.schoolNo;
  if (registry.bySchoolNo.has(lookupKey)) return { ok: false, reason: 'ALREADY_REGISTERED' };
  if (registry.byId.has(id)) throw new Error('DUPLICATE_ID');
  if (registry.nicknames.has(nickname)) throw new Error('DUPLICATE_NICKNAME');
  const entry = { id, name: value.name, schoolNo: value.schoolNo, lookupKey, section: value.section, nickname, createdAt: now, verified: false, active: true };
  registry.bySchoolNo.set(lookupKey, entry);
  registry.byId.set(id, entry);
  registry.nicknames.add(nickname);
  return { ok: true, entry };
}

const COLORS = ['Kızıl', 'Mavi', 'Yeşil', 'Sarı', 'Mor', 'Turuncu', 'Gümüş', 'Altın', 'Lacivert', 'Pembe', 'Beyaz', 'Kara', 'Gri', 'Turkuaz', 'Bordo', 'Bronz'];
const ANIMALS = ['Kartal', 'Turna', 'Tilki', 'Kaplan', 'Yunus', 'Baykuş', 'Ceylan', 'Panda', 'Şahin', 'Kunduz', 'Atmaca', 'Sincap', 'Leylek', 'Vaşak', 'Ahtapot', 'Martı'];

/** Sunucunun atadığı benzersiz "renk + hayvan" takma adı (256 seçenek, sonra sayı eklenir). */
export function assignNickname(used, seed) {
  const rnd = seededRandom(seed);
  for (let tries = 0; tries < 512; tries++) {
    const name = `${COLORS[Math.floor(rnd() * COLORS.length)]} ${ANIMALS[Math.floor(rnd() * ANIMALS.length)]}`;
    if (!used.has(name)) return name;
  }
  for (let k = 2; ; k++) {
    for (const c of COLORS) for (const a of ANIMALS) if (!used.has(`${c} ${a} ${k}`)) return `${c} ${a} ${k}`;
  }
}

/** Kayıt sayfasında gösterilecek kural özeti (yönetici kayıt açmadan önce görür). */
export function rulesSummary(config) {
  const r = config.rules;
  return [
    `${r.rounds} tur, her tur bir oyun. Tahta ${r.boardSize}×${r.boardSize}.`,
    'Handikap yok. Çin tipi alan sayımı: canlı taşlar ve çevrelediğin boş noktalar sayılır.',
    `Beyaza ${String(r.komi).replace('.', ',')} puan komi verilir.`,
    `Her oyuncuya ${r.clock.initialMs / 60000} dakika, her hamlede ${r.clock.incrementMs / 1000} saniye eklenir. Her oyun için 1 saat 15 dakika ayır.`,
    'Bay geçtiğinde 1 puan alırsın. Bu tur eşitlik hesabına rakip puanı eklemez.',
    'Eşitlikte sıra: toplam puan, sonra SOS, sonra SODOS.',
  ];
}
