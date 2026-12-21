/**
 * server/scripts/set-prod-secrets.mjs
 *
 * Üretim sırlarını üretip doğrudan Cloudflare'e yükler (`wrangler secret put`,
 * değer stdin'den; komut satırına, dosyaya ya da git'e hiçbir sır yazılmaz):
 *   PIN_PEPPER             öğrenci şifre özetinin ve okul no arama özetinin sırrı
 *   TEACHER_PASSWORD_HASH  öğretmen giriş parolasının "tuz:özet" hâli
 *   TEACHER_TOTP_SECRET    doğrulama uygulaması için base32 sır
 *   VAPID_JWK              hakem çağrısı telefon bildirimlerinin imza anahtarı (gösterilmez)
 * Öğretmen parolası ve doğrulama sırrı YALNIZ bu terminalde bir kez gösterilir.
 *
 * Önce `npm run deploy` ile Worker bir kez dağıtılmış olmalı. Bu betiği
 * öğretmen kendi terminalinde çalıştırır:
 *   npm run secrets:prod                       eksik sırları kurar
 *   npm run secrets:prod -- --yeni-ogretmen    öğretmen parolası + doğrulama sırrını yeniler
 *
 * PIN_PEPPER bir kez kurulunca bu betik onu asla değiştirmez: değişirse bütün
 * öğrenci şifreleri ve okul numarası aramaları geçersiz olur.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto as crypto } from 'node:crypto';

globalThis.crypto ??= crypto;
const { randomHex, hashTeacherPassword } = await import('../src/crypto.js');
const { generateVapidJwk } = await import('../src/webpush.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(here, '..');
const wranglerBin = path.join(serverDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const ENV = ['--env', 'production'];
const renew = process.argv.includes('--yeni-ogretmen');

function wrangler(args, input) {
  return spawnSync(process.execPath, [wranglerBin, ...args, ...ENV], {
    cwd: serverDir, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function existingSecrets() {
  const r = wrangler(['secret', 'list', '--format', 'json']);
  if (r.status !== 0) {
    console.error('Sır listesi okunamadı. Önce `npx wrangler login`, sonra `npm run deploy` çalıştırılmış olmalı.');
    console.error((r.stderr || r.stdout || '').trim().split('\n').slice(-5).join('\n'));
    process.exit(1);
  }
  try { return new Set(JSON.parse(r.stdout).map(s => s.name)); }
  catch { console.error('Sır listesi anlaşılamadı:\n' + r.stdout); process.exit(1); }
}

function put(name, value) {
  const r = wrangler(['secret', 'put', name], value);
  if (r.status !== 0) {
    console.error(`${name} yüklenemedi:`);
    console.error((r.stderr || r.stdout || '').trim().split('\n').slice(-5).join('\n'));
    process.exit(1);
  }
  console.log(`  ✓ ${name}`);
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const READ = 'abcdefghjkmnpqrstuvwxyz23456789';
const pick = (alphabet, n) => {
  const out = [];
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 256 - (256 % alphabet.length) && out.length < n) out.push(alphabet[b % alphabet.length]);
    }
  }
  return out.join('');
};

const have = existingSecrets();
console.log('Cloudflare\'e yükleniyor (antalyago-turnuva, production):');

if (have.has('PIN_PEPPER')) console.log('  · PIN_PEPPER zaten var, dokunulmadı');
else put('PIN_PEPPER', randomHex(32));

// Bildirim anahtarı yenilenirse cihazlardaki abonelikler geçersiz olur: yalnız eksikse kurulur.
if (have.has('VAPID_JWK')) console.log('  · VAPID_JWK zaten var, dokunulmadı');
else put('VAPID_JWK', JSON.stringify(await generateVapidJwk()));

const teacherSet = have.has('TEACHER_PASSWORD_HASH') && have.has('TEACHER_TOTP_SECRET');
if (teacherSet && !renew) {
  console.log('  · Öğretmen parolası ve doğrulama sırrı zaten var, dokunulmadı');
  console.log('    (yenilemek için: npm run secrets:prod -- --yeni-ogretmen)');
  process.exit(0);
}

const password = pick(READ, 20).match(/.{5}/g).join('-');
const totp = pick(B32, 32);
put('TEACHER_PASSWORD_HASH', await hashTeacherPassword(password));
put('TEACHER_TOTP_SECRET', totp);

const uri = `otpauth://totp/AntalyaGo:Turnuva%20ogretmen?secret=${totp}&issuer=AntalyaGo&digits=6&period=30`;
console.log(`
==================================================================
 Bunlar YALNIZ şimdi gösteriliyor. Kâğıda yazın, sonra terminali
 kapatın. Kaybolursa: npm run secrets:prod -- --yeni-ogretmen

 Öğretmen parolası :  ${password}

 Doğrulama uygulaması (Google Authenticator, Microsoft Authenticator…)
 "Kurulum anahtarı gir" → hesap: AntalyaGo turnuva, tür: zamana bağlı
 Anahtar           :  ${totp.match(/.{4}/g).join(' ')}

 (Bağlantıyla eklemek isterseniz: ${uri})
==================================================================
`);
