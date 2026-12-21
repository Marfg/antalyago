/**
 * server/src/webpush.js
 *
 * Web Push: dış kütüphane ve ücretli servis olmadan, yalnız WebCrypto ile.
 *   RFC 8291 — içerik şifreleme (aes128gcm): bildirim metnini yalnız öğretmenin
 *              cihazı açabilir; Apple/Google yalnız şifreli baytları taşır.
 *   RFC 8292 — VAPID: istekler bu sunucunun anahtarıyla imzalanır.
 *
 * Sunucu anahtarı `VAPID_JWK` sırrıdır (P-256 JWK, d dahil). Açık anahtar
 * tarayıcıya abonelik için verilir.
 */

const enc = new TextEncoder();

export const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** Bildirim sunucuları: yalnız bilinen tarayıcı itme servisleri (yerelde deneme adresi ayrıca açılır). */
const PUSH_HOSTS = ['push.apple.com', 'fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];
export function isPushEndpoint(endpoint, { allowLocal = false } = {}) {
  let u;
  try { u = new URL(String(endpoint)); } catch { return false; }
  if (allowLocal && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)) return true;
  return u.protocol === 'https:' && PUSH_HOSTS.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`));
}

/** Tarayıcının abonelik nesnesi: {endpoint, keys:{p256dh, auth}} — biçim denetimi. */
export function cleanSubscription(sub, opts) {
  const endpoint = String(sub?.endpoint || '');
  const p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
  if (!isPushEndpoint(endpoint, opts) || endpoint.length > 1024) return null;
  try { if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return null; } catch { return null; }
  return { endpoint, keys: { p256dh, auth } };
}

export function vapidPublicKey(jwk) {
  if (!jwk?.x || !jwk?.y) return null;
  return b64u(concat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y)));
}

export async function generateVapidJwk() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return { kty, crv, x, y, d };
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** RFC 8291: düz metni aboneliğin anahtarlarıyla şifreler (tek kayıt, aes128gcm). */
export async function encryptPayload(text, { p256dh, auth }) {
  const uaPublic = unb64u(p256dh), authSecret = unb64u(auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

/** RFC 8292: itme servisine gidecek kısa ömürlü imzalı jeton. */
export async function vapidHeader(endpoint, jwk, { subject = 'https://antalyago.net', now = Date.now() } = {}) {
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'], ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapidPublicKey(jwk)}`;
}

/**
 * Bir aboneliğe bildirim gönderir. Dönüş: {ok, status, gone}. `gone`: abonelik
 * artık yok (404/410), silinmeli.
 */
export async function sendPush(sub, message, jwk, { ttl = 3600, urgency = 'high', fetchImpl = fetch } = {}) {
  try {
    const body = await encryptPayload(JSON.stringify(message), sub.keys);
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidHeader(sub.endpoint, jwk),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: urgency,
        Topic: String(message.tag || 'hakem').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'hakem',
      },
      body,
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: String(e?.message || e) };
  }
}
