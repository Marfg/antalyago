/**
 * server/src/crypto.js
 *
 * Yalnız Web Crypto (Workers'ta yerleşik). Kütüphane yok.
 *
 * Dört haneli şifre yalnız 10.000 olasılıktır; özetleme tek başına korumaz.
 * Koruma iki katmandır:
 *  1. Veritabanı dışında tutulan sunucu sırrı (PIN_PEPPER): kayıtlar sızsa bile
 *     sır olmadan çevrimdışı deneme yapılamaz.
 *  2. Çevrimiçi deneme sınırı (tournamentObject.js): hesap başına artan bekleme.
 * PBKDF2 tur sayısı bu yüzden düşük tutulur (ücretsiz planın istek başına
 * işlemci sınırı). Öğretmen parolası uzun olduğu için daha çok tur kullanır.
 */

const enc = new TextEncoder();
export const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const fromHex = hex => new Uint8Array(hex.match(/../g).map(h => parseInt(h, 16)));

export function randomHex(bytes = 32) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmac(keyBytes, data, hash = 'SHA-256') {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

async function pbkdf2(secret, saltBytes, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations }, key, 256));
}

/**
 * Okul numarasının arama özeti: HMAC(sunucu sırrı, numara). Numara sunucuda düz
 * saklanmaz; giriş, tekrar kayıt ve deneme kilidi bu özetle çalışır. Numaralar
 * kısa olduğu için sırrı bilen biri özeti deneyerek bulabilir: tam gizlilik
 * değil, saklanan verinin tek başına okunamaması.
 */
export async function schoolNoKey(schoolNo, pepper) {
  return toHex(await hmac(enc.encode(pepper), enc.encode(`okul-no:${schoolNo}`)));
}

/**
 * Liste adının sunucu kopyası: kayıtta ad kontrolü (2 harf payı) yapılabilsin
 * diye adın sade biçimi sunucu sırrından türeyen anahtarla AES-GCM ile saklanır.
 * Öğretmen anahtarıyla şifreli asıl ad ayrıca durur.
 */
async function nameKey(pepper) {
  return crypto.subtle.importKey('raw', await hmac(enc.encode(pepper), enc.encode('liste-ad-anahtari')), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealForServer(text, pepper) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await nameKey(pepper), enc.encode(text));
  return `${toHex(iv)}.${toHex(ct)}`;
}
export async function openForServer(token, pepper) {
  const [iv, ct] = String(token || '').split('.');
  if (!iv || !ct) return null;
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(iv) }, await nameKey(pepper), fromHex(ct))); }
  catch { return null; }
}

export const PIN_ITERATIONS = 20000;
export const TEACHER_ITERATIONS = 60000;

/** Öğrenci şifresi: PBKDF2(pin, tuz) → HMAC(sunucu sırrı). */
export async function hashPin(pin, pepper, saltHex = randomHex(16)) {
  const derived = await pbkdf2(pin, fromHex(saltHex), PIN_ITERATIONS);
  const mac = await hmac(enc.encode(pepper), derived);
  return { salt: saltHex, hash: toHex(mac), v: 1 };
}

export async function verifyPin(pin, pepper, record) {
  if (!record) {
    await hashPin(pin, pepper); // olmayan hesapta da aynı süre: varlık sızmasın
    return false;
  }
  const { hash } = await hashPin(pin, pepper, record.salt);
  return timingSafeEqual(hash, record.hash);
}

/** Öğretmen parolası "tuz:özet" biçiminde ortam değişkeninde durur. */
export async function hashTeacherPassword(password, saltHex = randomHex(16)) {
  return `${saltHex}:${toHex(await pbkdf2(password, fromHex(saltHex), TEACHER_ITERATIONS))}`;
}

export async function verifyTeacherPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt] = stored.split(':');
  return timingSafeEqual(await hashTeacherPassword(password, salt), stored);
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ── TOTP (RFC 6238, SHA-1, 30 sn, 6 hane) ── */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Decode(s) {
  const clean = s.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = '';
  for (const c of clean) { const v = B32.indexOf(c); if (v < 0) throw new Error('BASE32'); bits += v.toString(2).padStart(5, '0'); }
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

export async function totpAt(secretB32, counter) {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 0xff; c = Math.floor(c / 256); }
  const h = await hmac(base32Decode(secretB32), msg, 'SHA-1');
  const o = h[h.length - 1] & 0xf;
  const code = ((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6;
  return String(code).padStart(6, '0');
}

/** Geçerliyse kullanılan sayaç (aynı kodun yeniden kullanımını engellemek için); değilse -1. */
export async function verifyTotp(secretB32, code, now, lastCounter = -1) {
  if (!/^\d{6}$/.test(String(code))) return -1;
  const base = Math.floor(now / 30000);
  for (const step of [0, -1, 1]) {
    const counter = base + step;
    if (counter <= lastCounter) continue;
    if (timingSafeEqual(await totpAt(secretB32, counter), String(code))) return counter;
  }
  return -1;
}
