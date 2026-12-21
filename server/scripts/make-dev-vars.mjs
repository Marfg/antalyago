/**
 * server/scripts/make-dev-vars.mjs
 *
 * Yerel geliştirme için server/.dev.vars üretir (git'e girmez):
 *   PIN_PEPPER             öğrenci şifre özetinin sunucu sırrı
 *   TEACHER_PASSWORD_HASH  öğretmen parolasının "tuz:özet" hâli
 *   TEACHER_TOTP_SECRET    doğrulama uygulaması için base32 sır
 *   TEACHER_DEV_PASSWORD   yalnız yerel denemeler için düz parola
 *   VAPID_JWK              telefon bildirimi (Web Push) imza anahtarı
 * Gerçek dağıtımda bu değerler `wrangler secret` ile ayrıca verilir;
 * TEACHER_DEV_PASSWORD orada hiç bulunmaz.
 *
 *   node scripts/make-dev-vars.mjs          (dosya varsa dokunmaz)
 *   node scripts/make-dev-vars.mjs --force
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto as crypto } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, '..', '.dev.vars');
globalThis.crypto ??= crypto;
const { generateVapidJwk } = await import('../src/webpush.js');
if (fs.existsSync(target) && !process.argv.includes('--force')) {
  const cur = fs.readFileSync(target, 'utf8');
  if (!/^VAPID_JWK=/m.test(cur)) {
    fs.writeFileSync(target, cur.replace(/\n?$/, '\n') + `VAPID_JWK=${JSON.stringify(await generateVapidJwk())}\n`);
    console.log('.dev.vars: VAPID_JWK eklendi.');
  } else console.log('.dev.vars zaten var; yeniden üretmek için --force');
  process.exit(0);
}
const { randomHex, hashTeacherPassword } = await import('../src/crypto.js');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const totp = [...crypto.getRandomValues(new Uint8Array(20))].map(b => B32[b % 32]).join('');
const password = randomHex(12);
const lines = [
  '# Yerel geliştirme sırları. Git\'e girmez. Üretim için kullanma.',
  `PIN_PEPPER=${randomHex(32)}`,
  `TEACHER_PASSWORD_HASH=${await hashTeacherPassword(password)}`,
  `TEACHER_TOTP_SECRET=${totp}`,
  `TEACHER_DEV_PASSWORD=${password}`,
  `VAPID_JWK=${JSON.stringify(await generateVapidJwk())}`,
  '',
];
fs.writeFileSync(target, lines.join('\n'));
console.log('server/.dev.vars yazıldı. Öğretmen parolası ve TOTP sırrı dosyanın içinde.');
