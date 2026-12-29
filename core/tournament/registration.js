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
import { isValidSection } from './config.js?v=2026-12-21.17';
import { isSealed } from './seal.js?v=2026-12-21.17';
import { seededRandom } from './pairing.js?v=2026-12-21.17';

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
 * Öğretmenin yapıştırdığı ya da yüklediği öğrenci listesini okur (tarayıcıda).
 * Her satırda bir öğrenci: ad, soyad ve okul numarası; ayraç sekme (Excel'den
 * yapıştırma), noktalı virgül, virgül ya da boşluk. Numara, yalnız rakamdan
 * oluşan sütundur (baştaki sıfır korunur); kalan sütunlar ad olarak birleşir.
 * Rakam içermeyen ilk satır başlık sayılıp atlanır.
 * @returns {{rows:Array<{name, schoolNo, line}>, errors:Array<{line, text, reason}>}}
 */
export function parseRoster(text) {
  const rows = [], errors = [], seen = new Map();
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = i + 1, t = raw.trim();
    if (!t) return;
    const cells = (/[\t;]/.test(t) ? t.split(/[\t;]/) : t.includes(',') ? t.split(',') : t.split(/\s+/)).map(c => c.trim().replace(/^"(.*)"$/, '$1').trim()).filter(Boolean);
    const nums = cells.filter(c => /^\d{1,8}$/.test(c));
    if (!nums.length) { if (!rows.length && !errors.length) return; errors.push({ line, text: t, reason: 'NO_NUMBER' }); return; }
    if (nums.length > 1) { errors.push({ line, text: t, reason: 'MANY_NUMBERS' }); return; }
    const id = validateIdentity({ name: cells.filter(c => c !== nums[0]).join(' '), schoolNo: nums[0] });
    if (!id.ok) { errors.push({ line, text: t, reason: 'NO_NAME' }); return; }
    if (seen.has(id.value.schoolNo)) { errors.push({ line, text: t, reason: 'DUPLICATE', first: seen.get(id.value.schoolNo) }); return; }
    seen.set(id.value.schoolNo, line);
    rows.push({ ...id.value, line });
  });
  return { rows, errors };
}

/**
 * Ad karşılaştırma biçimi: küçük harf, Türkçe harfler sade (ç→c, ğ→g, ı→i,
 * ö→o, ş→s, ü→u), harf dışı işaretler atılır, boşluklar teke iner.
 */
export function nameCheckForm(name) {
  return String(name ?? '').toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i').replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** İki dizgi arasındaki harf farkı (ekleme, silme ya da değiştirme sayısı). */
export function editDistance(a, b) {
  a = [...a]; b = [...b];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Öğrencinin yazdığı ad listedekiyle uyuşuyor mu? En çok `tolerance` harf farkı
 * kabul edilir; ad ve soyadın yer değiştirmesi ("Kaya Ayşe") fark sayılmaz.
 */
export function namesMatch(typed, listed, tolerance = 2) {
  const a = nameCheckForm(typed), b = nameCheckForm(listed);
  if (!a || !b) return false;
  const sorted = s => s.split(' ').sort().join(' ');
  return Math.min(editDistance(a, b), editDistance(sorted(a), sorted(b))) <= tolerance;
}

/** Aynı kişi mi? Büyük/küçük harf, Türkçe İ/ı ve fazla boşluk farkı yok sayılır. */
export const sameName = (a, b) => {
  const n = s => String(s ?? '').toLocaleLowerCase('tr-TR').normalize('NFC').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
};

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
/** Öğrencinin kayıtta seçtiği avatar hayvanları (her biri görselde kolay ayrışır). */
export const ANIMALS = ['Kartal', 'Turna', 'Tilki', 'Kaplan', 'Yunus', 'Baykuş', 'Ceylan', 'Panda', 'Kirpi', 'Kunduz', 'Kaplumbağa', 'Sincap', 'Leylek', 'Vaşak', 'Ahtapot', 'Penguen'];
export const isAnimal = a => ANIMALS.includes(a);

/**
 * Benzersiz "renk + hayvan" takma adı. Öğrenci hayvanını seçtiyse renk o
 * hayvanın boştaki renklerinden rastgele verilir (hayvan başına 16 renk; hepsi
 * doluysa sonuna sayı eklenir). Seçim yoksa hayvan da rastgeledir.
 */
export function assignNickname(used, seed, animal = null) {
  const rnd = seededRandom(seed);
  const animals = isAnimal(animal) ? [animal] : ANIMALS;
  for (let tries = 0; tries < 512; tries++) {
    const name = `${COLORS[Math.floor(rnd() * COLORS.length)]} ${animals[Math.floor(rnd() * animals.length)]}`;
    if (!used.has(name)) return name;
  }
  for (const c of COLORS) for (const a of animals) if (!used.has(`${c} ${a}`)) return `${c} ${a}`;
  for (let k = 2; ; k++) {
    for (const c of COLORS) for (const a of animals) if (!used.has(`${c} ${a} ${k}`)) return `${c} ${a} ${k}`;
  }
}

/** Takma adın hayvanını değiştirir (tur yayımlanmadan önce); renk yeniden atanır. */
export function changeAnimal(registry, id, animal, seed) {
  const e = registry.byId.get(id);
  if (!e || !isAnimal(animal)) return { ok: false, reason: 'INVALID_ANIMAL' };
  if (String(e.nickname).split(' ')[1] === animal) return { ok: true, entry: e };
  registry.nicknames.delete(e.nickname);
  e.nickname = assignNickname(registry.nicknames, seed, animal);
  registry.nicknames.add(e.nickname);
  return { ok: true, entry: e };
}

/** Kayıt sayfasında gösterilecek kural özeti (yönetici kayıt açmadan önce görür). */
export function rulesSummary(config) {
  const r = config.rules;
  return [
    `Turnuva ${r.rounds} tur sürer. Her tur 2 gündür ve her turda bir maç oynarsın.`,
    `Maçlar ${r.boardSize}×${r.boardSize} tahtada oynanır. İlk hamleyi siyah yapar.`,
    `İlk hamle avantajını dengelemek için oyun sonunda beyaza ${String(r.komi).replace('.', ',')} puan komi eklenir.`,
    `Başlangıçta ${r.clock.initialMs / 60000} dakikan vardır. Her hamlenden sonra sürene ${r.clock.incrementMs / 1000} saniye eklenir.`,
    'Bir turda sana rakip çıkmazsa o turu oynamadan 1 puan alırsın. Buna "bay geçmek" denir. Bay geçtiğinde 1 puan alırsın.',
    'Bir sorun yaşarsan maç ekranındaki "Hakem çağır" düğmesine dokun ya da öğretmenine haber ver.',
  ];
}

/** Açılır "ayrıntılı kurallar" bölümü: öğretmen ve meraklı öğrenciler için. */
export function rulesDetail(config) {
  const r = config.rules;
  const win = r.slotWindow || { from: '18.00', to: '22.00' };
  return [
    ['Maç saatleri', `Her tur için öğretmen 2 gün açar. Maçlar ${win.from} ile ${win.to} arasındadır. ${r.slotRounds > 1 ? `İlk ${r.slotRounds} turda` : 'İlk turda'} ${r.slotPicks || 3} uygun saat işaretlersin; aynı saati işaretlemiş iki oyuncu eşleşir. Sonraki turlarda önce eşleşirsin, sonra rakibinle maç saatini kartından birlikte belirlersin: ikinizin de birer saat teklifi hakkı var; anlaşamazsanız eşleşmedeki saat geçerli olur. Eşleşmeler kartında görünür.`],
    ['Bir maç ne kadar sürer?', `Her oyuncunun ${r.clock.initialMs / 60000} dakikası vardır ve her hamlede ${r.clock.incrementMs / 1000} saniye eklenir; bu yüzden ${r.slotMinutes} dakika ayırman yeterli olur ama kesin bitiş saati değildir. Süren biterse oyunu kaybedersin.`],
    ['Eşleştirme', 'İlk turda rastgele, sonraki turlarda puanı yakın ve daha önce karşılaşmamış oyuncular eşleşir. Önceki turda maçına gelmeyenler önce kendi aralarında eşleşir.'],
    ['Sayım', 'Çin tipi alan sayımı: tahtadaki canlı taşların ve çevrelediğin boş noktaların sayılır. İki taraf pas verince sayım başlar; sınırlar kapanmadıysa "Oyuna devam et" ile oyuna dönebilirsiniz. Anlaşamazsanız hakem karar verir.'],
    ['Handikap', 'Handikap yoktur; herkes eşit başlar.'],
    ['Puan eşitliği', 'Toplam puan eşitse önce SOS (rakiplerinin toplam puanı), sonra SODOS (yendiğin rakiplerin toplam puanı) bakılır. Bay turu bu hesaba rakip puanı eklemez.'],
    ['Gelmeme ve bağlantı', `Saat randevu saatinde kendiliğinden başlar. Rakibin ${r.noShowWaitMinutes} dakika içinde gelmezse öğretmene haber gider. Bağlantın koparsa sayfayı yenile; tahta ve süren kaldığı yerden devam eder.`],
    ['Hakem', 'Öğretmen maçı duraklatabilir, süre ekleyebilir ve sonuca karar verebilir. Kararı kayıtlıdır.'],
  ];
}
