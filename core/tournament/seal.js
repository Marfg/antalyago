/**
 * core/tournament/seal.js
 *
 * Öğrenci adı ve okul numarası için öğretmen anahtarıyla şifreleme.
 *
 *   Öğrencinin tarayıcısı  seal(metin, öğretmenAçıkAnahtarı) → "agt1.…" jetonu
 *   Sunucu                 jetonu okuyamaz; yalnız biçimini denetler, saklar
 *   Öğretmenin tarayıcısı  open(jeton, öğretmenGizliAnahtarı) → metin
 *
 * Yöntem: ECDH P-256 (her jeton için tek kullanımlık anahtar) → HKDF-SHA256 →
 * AES-256-GCM. Öğretmenin gizli anahtarı sunucuda yalnız öğretmen parolasından
 * (PBKDF2-SHA256) türetilen bir anahtarla sarılmış olarak durur; parola
 * sunucuya hiç gitmez. Parola kaybolursa adlar kurtarılamaz.
 *
 * Saf modül: yalnız Web Crypto (`globalThis.crypto.subtle`). Tarayıcıda,
 * Node'da ve Worker'da aynı kod çalışır; sunucu yalnız `isSealed` kullanır.
 */
const PREFIX = 'agt1';
const INFO = new TextEncoder().encode('antalyago-turnuva/agt1');
export const KEY_ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 12;

/* Jeton: agt1.<tek kullanımlık açık anahtar 65 B>.<iv 12 B>.<şifreli metin + etiket> (base64url) */
const TOKEN = '(?:agt1\\.[A-Za-z0-9_-]{87}\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22,400})';
const TOKEN_ONE = new RegExp(`^${TOKEN}$`);
export const TOKEN_ANY = new RegExp(TOKEN, 'g');

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WEB_CRYPTO_UNAVAILABLE');
  return s;
};
const rand = n => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function b64u(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

/** Biçimce geçerli bir şifreli jeton mu? Sunucunun yaptığı tek denetim. */
export const isSealed = v => typeof v === 'string' && TOKEN_ONE.test(v);

/** Sunucuya giden öğretmen açık anahtarı geçerli bir P-256 JWK mı? */
export function isPublicJwk(jwk) {
  return Boolean(jwk) && jwk.kty === 'EC' && jwk.crv === 'P-256'
    && /^[A-Za-z0-9_-]{43}$/.test(jwk.x || '') && /^[A-Za-z0-9_-]{43}$/.test(jwk.y || '') && jwk.d === undefined;
}

/** Sarılmış gizli anahtarın biçimi (içeriği sunucu çözemez). */
export function isWrappedKey(w) {
  return Boolean(w) && w.v === 1 && Number.isInteger(w.iterations) && w.iterations >= 100_000 && w.iterations <= 5_000_000
    && /^[A-Za-z0-9_-]{22}$/.test(w.salt || '') && /^[A-Za-z0-9_-]{16}$/.test(w.iv || '') && /^[A-Za-z0-9_-]{100,400}$/.test(w.ct || '');
}

async function aesKey(shared, salt) {
  const base = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Öğretmen için yeni anahtar çifti. Gizli anahtar yalnız sarmak için dışa aktarılabilir. */
export async function generateTeacherKeys() {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const { kty, crv, x, y } = await subtle().exportKey('jwk', pair.publicKey);
  return { publicJwk: { kty, crv, x, y }, privateKey: pair.privateKey };
}

async function passKey(passphrase, salt, iterations) {
  const base = await subtle().importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Gizli anahtarı öğretmen parolasıyla sarar; sonuç sunucuda saklanabilir. */
export async function wrapPrivateKey(privateKey, passphrase, iterations = KEY_ITERATIONS) {
  if (String(passphrase).length < MIN_PASSPHRASE) throw new Error('PASSPHRASE_TOO_SHORT');
  const salt = rand(16), iv = rand(12);
  const pkcs8 = await subtle().exportKey('pkcs8', privateKey);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, await passKey(passphrase, salt, iterations), pkcs8);
  return { v: 1, iterations, salt: b64u(salt), iv: b64u(iv), ct: b64u(ct) };
}

/** Parola yanlışsa `WRONG_PASSPHRASE`. Dönen anahtar dışa aktarılamaz. */
export async function unwrapPrivateKey(wrapped, passphrase) {
  if (!isWrappedKey(wrapped)) throw new Error('BAD_WRAPPED_KEY');
  let pkcs8;
  try {
    pkcs8 = await subtle().decrypt({ name: 'AES-GCM', iv: unb64u(wrapped.iv) }, await passKey(passphrase, unb64u(wrapped.salt), wrapped.iterations), unb64u(wrapped.ct));
  } catch { throw new Error('WRONG_PASSPHRASE'); }
  return subtle().importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}

/** Metni öğretmenin açık anahtarıyla şifreler. Aynı metin her seferinde farklı jeton verir. */
export async function seal(text, publicJwk) {
  if (!isPublicJwk(publicJwk)) throw new Error('BAD_PUBLIC_KEY');
  const teacher = await subtle().importKey('jwk', { ...publicJwk, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epk = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const shared = await subtle().deriveBits({ name: 'ECDH', public: teacher }, eph.privateKey, 256);
  const iv = rand(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, await aesKey(shared, epk), new TextEncoder().encode(String(text)));
  return `${PREFIX}.${b64u(epk)}.${b64u(iv)}.${b64u(ct)}`;
}

/** Jetonu çözer; anahtar uymuyorsa ya da jeton bozuksa `CANNOT_OPEN`. */
export async function open(token, privateKey) {
  if (!isSealed(token)) throw new Error('NOT_SEALED');
  const [, epkB, ivB, ctB] = token.split('.');
  try {
    const epk = unb64u(epkB);
    const pub = await subtle().importKey('raw', epk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await subtle().deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64u(ivB) }, await aesKey(shared, epk), unb64u(ctB));
    return new TextDecoder().decode(pt);
  } catch { throw new Error('CANNOT_OPEN'); }
}

/**
 * Metin içindeki tüm jetonları çözer (CSV, birleştirilmiş etiketler).
 * Çözülemeyen jeton yerine `fallback` yazılır; ham jeton ekrana çıkmaz.
 */
export async function revealText(text, privateKey, cache = new Map(), fallback = '(çözülemedi)') {
  const tokens = [...new Set(String(text).match(TOKEN_ANY) || [])];
  for (const t of tokens) {
    if (!cache.has(t)) cache.set(t, await open(t, privateKey).catch(() => fallback));
  }
  return tokens.length ? String(text).replace(TOKEN_ANY, t => cache.get(t)) : text;
}

/** Bir sunucu yanıtındaki her metin alanında jetonları çözer (yeni nesne döner). */
export async function revealDeep(value, privateKey, cache = new Map(), fallback) {
  if (typeof value === 'string') return revealText(value, privateKey, cache, fallback);
  if (Array.isArray(value)) return Promise.all(value.map(v => revealDeep(v, privateKey, cache, fallback)));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await revealDeep(v, privateKey, cache, fallback);
    return out;
  }
  return value;
}
