/**
 * server/test/push-receiver.mjs
 *
 * Denemeler için sahte bildirim alıcısı: bir tarayıcı aboneliği gibi anahtar
 * üretir, gelen Web Push isteğinin VAPID imzasını doğrular ve RFC 8291
 * şifreli içeriği çözer. Gerçek Apple/Google sunucusuna gidilmez.
 */
import http from 'node:http';
import { b64u, unb64u } from '../src/webpush.js';

const enc = new TextEncoder();
const concat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

/** Tarayıcı tarafı: abonelik anahtarları ve çözücü. */
export async function makeSubscriber(endpoint) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    subscription: { endpoint, keys: { p256dh: b64u(uaPublic), auth: b64u(auth) } },
    async decrypt(body) {
      body = new Uint8Array(body);
      const salt = body.slice(0, 16), idlen = body[20], asPublic = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
      const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, kp.privateKey, 256));
      const ikm = await hkdf(auth, ecdh, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
      const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
      const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
      const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
      let pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
      let end = pt.length - 1;
      while (end >= 0 && pt[end] === 0) end--;
      if (pt[end] !== 2) throw new Error('kayıt sınırlayıcısı yok');
      return JSON.parse(new TextDecoder().decode(pt.slice(0, end)));
    },
  };
}

/** `vapid t=…, k=…` başlığını doğrular; {aud, exp, sub} döner. */
export async function verifyVapid(header) {
  const m = /^vapid t=([^,]+),\s*k=(.+)$/.exec(String(header));
  if (!m) throw new Error('VAPID başlığı yok');
  const [head, claims, sig] = m[1].split('.');
  const raw = unb64u(m[2]);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(sig), enc.encode(`${head}.${claims}`));
  if (!ok) throw new Error('VAPID imzası geçersiz');
  return { ...JSON.parse(new TextDecoder().decode(unb64u(claims))), key: m[2] };
}

/** Yerel HTTP alıcısı: gelen istekleri kaydeder. */
export function startReceiver(port) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => { received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ received, close: () => new Promise(r => server.close(r)) })));
}
