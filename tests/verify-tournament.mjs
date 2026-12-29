/**
 * tests/verify-tournament.mjs
 * npm run test-tournament-browser
 *
 * Okul turnuvası sayfası gerçek tarayıcıda, gerçek yerel sunucuya karşı.
 * Deneme kendi Wrangler sunucusunu geçici bir durum klasörüyle açar, işi
 * bitince kapatır ve klasörü siler. Üretime, ağa ya da gerçek veriye dokunmaz;
 * tüm öğrenciler kurgusaldır.
 *
 * Önce: `cd server && npm install && npm run secrets` (bir kez).
 *
 * Akış (telefon boyutu 375×812):
 *   öğretmen parola + TOTP girişi ve ad şifreleme anahtarı → kayıt sihirbazı
 *   (şifre uyuşmazlığı dahil; ad şifreli gider) → öğretmen adları kendi
 *   tarayıcısında çözer → eşleşme ve yayın → rakibin tekrar girişi → saat randevuda kendiliğinden
 *   başlar → hamleler iki ekrana da düşer → hazır sohbet ve okunmamış rozeti →
 *   girişsiz izleyici ad görmez → öğretmen gerçek adı görür → iki pas, sayım,
 *   iki onay → sonuç karta düşer → öğretmen yeniden girip anahtarı parolayla
 *   açar. Hiçbir sayfada konsol hatası olmamalı.
 */
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server');
const PORT = Number(process.env.TOURNAMENT_PORT || 8788);
const API = `http://127.0.0.1:${PORT}`;
const SITE_PORT = PORT + 1;
const SITE = `http://127.0.0.1:${SITE_PORT}`;    // sunucuya --var ile izinli kaynak olarak verilir
const PAGE = `${SITE}/turnuva.html?api=${encodeURIComponent(API)}`;
const PHONE = { width: 375, height: 812 };

let passed = 0, failed = 0, aborted = false;
const openPages = new Map();
const assert = (value, message) => { if (!value) throw new Error(message); };
async function test(name, fn) {
  if (aborted) { console.log('  -', name, '(atlandı)'); return; }
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (error) {
    console.error('  ✗', name, '-', error.message.split('\n')[0]); failed++; aborted = true;
    // Hata anındaki ekranlar: neyin görünmediğini anlamak için.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-hata-'));
    for (const [label, page] of openPages) await page.screenshot({ path: path.join(dir, `${label}.png`), fullPage: true }).catch(() => {});
    console.error('    ekran görüntüleri:', dir);
    if (problems.length) console.error('    konsol:', problems.slice(0, 5).join(' | '));
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ── Yerel sunucu ── */

const varsFile = path.join(SERVER, '.dev.vars');
if (!fs.existsSync(path.join(SERVER, 'node_modules', 'wrangler'))) {
  console.error('server/node_modules yok: önce `cd server && npm install`.');
  process.exit(1);
}
if (!fs.existsSync(varsFile)) spawnSync(process.execPath, [path.join(SERVER, 'scripts', 'make-dev-vars.mjs')], { stdio: 'inherit' });
const vars = Object.fromEntries(fs.readFileSync(varsFile, 'utf8').split(/\r?\n/).filter(l => l.includes('=') && !l.startsWith('#'))
  .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
globalThis.crypto ??= (await import('node:crypto')).webcrypto;
const { totpAt } = await import('../server/src/crypto.js');
const { seal } = await import('../core/tournament/seal.js');

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-tarayici-'));
const wranglerBin = path.join(SERVER, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
/* Sayfa dosyalarını gerçek bir yerel sunucu verir: tarayıcı yerel ağ izinlerini gerçek koşulda uygular. */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const site = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(new URL(req.url, SITE).pathname));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', r));

const wrangler = spawn(process.execPath, [wranglerBin, 'dev', '--local', '--port', String(PORT), '--inspector-port', String(PORT + 1000), '--persist-to', stateDir, '--var', `ALLOWED_ORIGINS:${SITE}`],
  { cwd: SERVER, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
let serverLog = '';
wrangler.stdout.on('data', d => { serverLog += d; });
wrangler.stderr.on('data', d => { serverLog += d; });

function stopServer() {
  site.close();
  if (wrangler.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(wrangler.pid), '/T', '/F'], { stdio: 'ignore' });
    else wrangler.kill('SIGTERM');
  }
  try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch { /* kilitliyse shutdown yeniden dener */ }
}
process.on('exit', stopServer);

/** Sunucuyu kapatır, süreç gerçekten çıkana dek bekler, sonra geçici durumu siler (Windows dosya kilidi). */
async function shutdown() {
  const exited = wrangler.exitCode !== null ? Promise.resolve() : new Promise(r => wrangler.once('exit', r));
  stopServer();
  await Promise.race([exited, sleep(5000)]);
  for (let i = 0; i < 40 && fs.existsSync(stateDir); i++) {
    try { fs.rmSync(stateDir, { recursive: true, force: true }); } catch { await sleep(250); }
  }
  if (fs.existsSync(stateDir)) console.error('Geçici durum klasörü silinemedi:', stateDir);
}

async function call(method, p, { token, body } = {}) {
  const headers = { 'content-type': 'application/json', Origin: SITE };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 200)}`);
  return data;
}

for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${API}/api/info`, { headers: { Origin: SITE } })).ok) break; } catch { /* henüz açılmadı */ }
  if (wrangler.exitCode !== null) break;
  await sleep(1000);
}
try { await call('GET', '/api/info'); }
catch { console.error('Yerel sunucu açılmadı.\n', serverLog.slice(-2000)); stopServer(); process.exit(1); }

/* ── Tarayıcı ── */

const browser = await chromium.launch({ headless: true });
const problems = [];

async function open(label, { viewport = PHONE, hash = '' } = {}) {
  const ctx = await browser.newContext({ viewport, locale: 'tr-TR', timezoneId: 'Europe/Istanbul' });
  const page = await ctx.newPage();
  openPages.set(label, page);
  page.on('pageerror', e => problems.push(`${label}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource: the server responded with a status of 40[134]/.test(m.text())) problems.push(`${label}: ${m.text()}`); });
  await page.goto(`${PAGE}${hash ? `#${hash}` : ''}`, { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}
/** TOURNAMENT_SHOTS=<klasör> verilirse ara ekranlar görsel kontrol için kaydedilir. */
const SHOTS = process.env.TOURNAMENT_SHOTS;
const shot = async (page, label) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${label}.png`), fullPage: true }); } };
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stones = (page, cls) => page.locator(`.tn-boardhost:not(.tn-small-board) g.tb-stone.${cls}`);
const point = (page, coord) => page.locator(`rect.tb-hit[aria-label="${coord}"]`);

/* ── Kurgusal veri ── */

const CAN = { name: 'Can Demir', schoolNo: '0104', section: '8-A', pin: '4321' };
const OTHERS = [
  { name: 'Ayşe Kaya', schoolNo: '0101', section: '5-A', pin: '1357' },
  { name: 'Mert Yılmaz', schoolNo: '0102', section: '6-B', pin: '2468' },
  { name: 'Zeynep Tunç', schoolNo: '0103', section: '7-A', pin: '9753' },
];
const ALL = [CAN, ...OTHERS];
const START_IN_MS = 50_000;
const KEY_PASSPHRASE = 'deneme anahtar parolası 2027';

console.log(`\nTurnuva sayfası · tarayıcı · ${API}`);

const loginCounter = Math.floor(Date.now() / 30000);
const teacherToken = (await call('POST', '/api/teacher/login', { body: { password: vars.TEACHER_DEV_PASSWORD, code: await totpAt(vars.TEACHER_TOTP_SECRET, loginCounter) } })).token;
const startsAt = Date.now() + START_IN_MS;
await call('POST', '/api/teacher/slots', { token: teacherToken, body: { round: 1, startsAt: [startsAt, startsAt + 3600_000, startsAt + 2 * 3600_000, startsAt + 3 * 3600_000] } });
await call('POST', '/api/teacher/slots', { token: teacherToken, body: { round: 2, startsAt: [startsAt + 3 * 3600_000] } });

const teacher = await open('Öğretmen', { viewport: { width: 1280, height: 900 }, hash: 'ogretmen' });

await test('öğretmen ilk girişte ad şifreleme anahtarını oluşturur; kayıt ancak o zaman açılır', async () => {
  assert((await call('GET', '/api/info')).registrationOpen === false, 'anahtar yokken kayıt kapalı olmalı');
  const { page } = teacher;
  await page.locator('#tn-tpw').fill(vars.TEACHER_DEV_PASSWORD);
  await page.locator('#tn-tcode').fill(await totpAt(vars.TEACHER_TOTP_SECRET, loginCounter + 1));   // kod tekrarı reddedilir: bir sonraki adım
  await button(page, 'Gir').click();
  await page.getByRole('heading', { name: 'Ad şifreleme anahtarı' }).waitFor();
  await shot(page, '1-anahtar-olustur');
  await page.locator('#tn-kp1').fill(KEY_PASSPHRASE);
  await page.locator('#tn-kp2').fill(KEY_PASSPHRASE + 'x');
  await button(page, 'Anahtarı oluştur').click();
  await page.getByText('Parolalar aynı değil.').waitFor();
  await page.locator('#tn-kp2').fill(KEY_PASSPHRASE);
  await button(page, 'Anahtarı oluştur').click();
  await page.getByRole('heading', { name: 'Öğretmen', exact: true }).waitFor({ timeout: 20_000 });
  const info = await call('GET', '/api/info');
  assert(info.registrationOpen === false && info.teacherKey?.kty === 'EC', 'anahtar var ama liste yokken kayıt kapalı olmalı');
  const key = await call('GET', '/api/teacher/key', { token: teacherToken });
  assert(key.wrapped && !JSON.stringify(key).includes('"d"'), 'sunucuda yalnız sarılmış gizli anahtar olmalı');
});

await test('öğretmen öğrenci listesini yapıştırır; kayıt yalnız listeyle açılır, liste şifreli saklanır', async () => {
  const { page } = teacher;
  await page.getByText('Öğrenci listesi yüklenmedi; kayıt kapalı.').waitFor();
  await page.getByRole('link', { name: 'Öğrenci listesi', exact: true }).click();
  await page.getByText('Henüz liste yok. Liste yüklenmeden kayıt açılmaz.').waitFor();
  const lines = ['Ad Soyad\tOkul No', ...ALL.map(st => `${st.name}\t${st.schoolNo}`), 'Eksik\t7777'];
  await page.locator('#tn-roster').fill(lines.join('\n'));
  await button(page, 'Önizle').click();
  await page.getByText(`${ALL.length} öğrenci okundu.`).waitFor();
  await page.getByText('1 satır alınmayacak').waitFor();
  await shot(page, '1-ogrenci-listesi');
  await button(page, 'Listeyi kaydet').click();
  await page.getByText(`Liste kaydedildi: toplam ${ALL.length} öğrenci. Kayıt açık.`).waitFor({ timeout: 20_000 });
  await page.getByText(`Listede ${ALL.length} öğrenci · 0 tanesi kayıt oldu`).waitFor();
  await page.getByText(`✓ Ad kontrolü hazır: ${ALL.length} / ${ALL.length}`).waitFor();
  await page.locator('table.tn-table', { hasText: CAN.name }).waitFor();
  const raw = await call('GET', '/api/teacher/allowlist', { token: teacherToken });
  assert(raw.total === ALL.length && !JSON.stringify(raw).includes(CAN.name) && !JSON.stringify(raw).includes(`"${CAN.schoolNo}"`), 'sunucu listesi şifreli');
  assert((await call('GET', '/api/info')).registrationOpen === true, 'listeden sonra kayıt açık');
});

const can = await open('Can');

await test('kayıt sihirbazı: ad, numara, şube, saat; şifre uyuşmazlığı uyarılır; kart açılır', async () => {
  const { page } = can;
  await page.getByRole('heading', { name: 'Kayıtlar açık' }).waitFor();
  await button(page, 'Turnuvaya kayıt ol').click();
  await page.locator('#tn-name').fill('Can Doğanay');   // listedeki ad: Can Demir
  await page.locator('#tn-no').fill(CAN.schoolNo);
  await shot(page, '2-kayit-1');
  await button(page, CAN.section).click();
  await button(page, 'Devam').click();
  await page.getByRole('heading', { name: 'Ne zaman oynayabilirsin?' }).waitFor();
  // Yalnız 1. turun saatleri önceden seçilir; 2. turdan sonra saat eşleşmeden sonra rakiple belirlenir.
  assert(await page.locator('section.tn-slotcard').count() === 1, 'kayıtta yalnız 1. turun saati seçilir');
  const r1 = page.locator('section.tn-slotcard').nth(0);
  await r1.getByText('Oynayabileceğin 3 saati sırayla seç: ilk dokunduğun 1. tercihin olur.').waitFor();
  await r1.locator('button.tn-time').nth(0).click();
  await button(page, 'Devam').click();
  await page.getByText(/1\. tur için 3 saat işaretle \(şu an 1\)/).waitFor();
  for (const k of [1, 2, 3]) await r1.locator('button.tn-time').nth(k).click();
  await r1.getByText('En çok 3 saat seçebilirsin. Önce birini kaldır.').waitFor();
  assert(await r1.locator('button.tn-time[aria-checked="true"]').count() === 3, 'en çok 3 saat');
  assert(await r1.locator('button.tn-time').nth(2).locator('.tn-time-check').innerText() === '3', 'üçüncü dokunulan 3. tercih');
  assert((await r1.locator('ol.tn-prefs li').allInnerTexts()).map(t => t.split(' ')[0]).join(',') === '1.,2.,3.', 'tercih listesi');
  await r1.locator('button.tn-time').nth(0).click();                       // 1. tercihi kaldır: diğerleri yukarı kayar
  assert(await r1.locator('button.tn-time').nth(1).locator('.tn-time-check').innerText() === '1', 'sıra kaydı');
  await r1.locator('button.tn-time').nth(0).click();                       // yeniden ekle: artık 3. tercih
  assert(await r1.locator('button.tn-time').nth(0).locator('.tn-time-check').innerText() === '3', 'yeniden eklenen sona gider');
  await r1.getByText(/3 tercihin hazır/).waitFor();
  await shot(page, '2-kayit-saat');
  await button(page, 'Devam').click();
  await page.locator('#tn-pin').fill(CAN.pin);
  await page.locator('#tn-pin2').fill('4322');
  await button(page, 'Kartımı oluştur').click();
  await page.getByText('Avatarını seç: bir hayvana dokun.').waitFor();
  await page.getByRole('radio', { name: /Tilki/ }).click();
  assert(await page.locator('.tn-animal[aria-checked="true"]').count() === 1, 'tek hayvan seçili');
  await shot(page, '2-kayit-avatar');
  await button(page, 'Kartımı oluştur').click();
  await page.getByText('Şifreler aynı değil').waitFor();
  await page.locator('#tn-pin2').fill(CAN.pin);
  await button(page, 'Kartımı oluştur').click();
  await page.getByText('Yazdığın ad ve soyad bu okul numarasıyla listede uyuşmuyor.', { exact: false }).waitFor();
  await shot(page, '2-kayit-ad-uyusmuyor');
  await button(page, 'Adımı düzelt').click();
  await page.locator('#tn-name').fill('Can Demr');      // 1 harf eksik: kabul
  await button(page, 'Devam').click();
  await page.getByRole('heading', { name: 'Ne zaman oynayabilirsin?' }).waitFor();
  await button(page, 'Devam').click();
  await page.locator('#tn-pin').fill(CAN.pin);
  await page.locator('#tn-pin2').fill(CAN.pin);
  await button(page, 'Kartımı oluştur').click();
  await page.getByRole('heading', { name: 'Can Demr' }).waitFor();
  CAN.listName = CAN.name; CAN.name = 'Can Demr';      // sonraki adımlar öğrencinin yazdığı adı görür
  assert(await page.getByText(`${CAN.section} · turnuva adın:`).count() === 1, 'kartta şube ve takma ad yok');
  assert(/ Tilki$/.test((await page.locator('.tn-cardhead .tn-note').first().innerText()).split('turnuva adın: ')[1]), 'seçilen hayvan takma adda');
  await button(page, 'Avatarımı değiştir').click();
  await page.getByRole('heading', { name: 'Avatarını değiştir' }).waitFor();
  await page.getByRole('radio', { name: /Penguen/ }).click();
  await button(page, 'Kaydet').click();
  await page.getByText(/turnuva adın: \S+ Penguen/).waitFor();
  await shot(page, '2-kart-avatar');
  assert(!(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).includes(CAN.pin), 'şifre tarayıcıda saklanmamalı');
});

const info = await call('GET', '/api/info');
for (const st of OTHERS) {
  await call('POST', '/api/register', { body: {
    name: await seal(st.name, info.teacherKey), nameCheck: st.name, schoolNo: st.schoolNo, schoolNoSealed: await seal(st.schoolNo, info.teacherKey),
    section: st.section, pin: st.pin, pinRepeat: st.pin,
    availability: { 1: { slots: [info.slots[1][0].id] } },
  } });
}

await test('öğretmen kayıt listesinde adları ve numaraları kendi tarayıcısında çözülmüş görür; sunucu yanıtı şifreli', async () => {
  const { page } = teacher;
  await page.getByRole('link', { name: 'Kayıtlar' }).click();
  for (const st of ALL) {
    const row = page.locator('table.tn-table tbody tr', { hasText: st.name });
    await row.waitFor();
    assert(await row.getByRole('cell', { name: st.schoolNo, exact: true }).count() === 1, `${st.name}: numara çözülmedi`);
  }
  assert(!(await page.locator('body').innerText()).includes('agt1.'), 'ekranda ham jeton olmamalı');
  await page.getByText(`⚠ listede: ${CAN.listName}`).waitFor();
  await page.getByText('Listedeki adla uyuşmayan kayıt: 1').waitFor();
  await shot(page, '3-kayitlar');
  const raw = JSON.stringify(await call('GET', '/api/teacher/entries', { token: teacherToken }));
  for (const st of ALL) assert(!raw.includes(st.name) && !raw.includes(`"${st.schoolNo}"`), `sunucu yanıtında düz veri: ${st.name}`);
});

await test('öğretmen Kayıtlar listesinden öğrenciye mesaj yazar', async () => {
  const { page } = teacher;
  const st = ALL[0];
  const row = page.locator('table.tn-table tbody tr', { hasText: st.name });
  await row.getByRole('button', { name: `${st.name} adlı öğrenciye mesaj yaz` }).click();
  const dlg = page.locator('dialog.tn-msgdialog');
  await dlg.getByText(`${st.name} adlı öğrenciye mesaj`).waitFor();
  await dlg.getByRole('textbox', { name: 'Mesaj' }).fill('Kayıt listesinden deneme mesajı');
  await dlg.getByRole('button', { name: 'Gönder' }).click();
  await page.getByText(`Mesaj ${st.name} adlı öğrenciye gitti.`).waitFor();
  await shot(page, '3b-kayitlar-mesaj');
  const m = await call('GET', '/api/teacher/messages', { token: teacherToken });
  assert(m.threads.some(t => t.items.some(x => x.from === 'teacher' && x.text === 'Kayıt listesinden deneme mesajı')), 'mesaj öğrencinin konuşmasına düşmedi');
});

await test('öğretmen eşleşmeyi gerçek adlarla görür ve yayınlar', async () => {
  const { page } = teacher;
  await page.getByRole('link', { name: 'Tur yönetimi' }).click();
  // Saat açma: dokunarak tur, gün ve saat; kayıt sonrası açık saatlerde görünür (3. tur eşleşmeyi etkilemez).
  await button(page, '3. tur').click();
  await page.locator('button.tn-date').nth(2).click();
  assert(await page.locator('.tn-slotmaker .tn-chips button', { hasText: /^\d\d\.30$/ }).count() === 0, 'yalnız tam saatler');
  assert(await page.locator('.tn-slotmaker .tn-chips button', { hasText: /^21\.00$/ }).count() === 1, '21.00 hazır saatlerde');
  await button(page, '19.00').click();
  await page.getByText(/3\. tura 1 yeni saat eklenecek/).waitFor();
  await shot(page, '3-ogretmen-saat');
  await button(page, '1 saati kaydet').click();
  await page.getByText('3. turda açık saatler').waitFor();
  assert(await page.locator('.tn-existing button.tn-chip-x').count() === 1, 'yeni saat listede');
  await button(page, 'Eşleşme oluştur').click();
  await page.locator('table.tn-table tbody tr').nth(1).waitFor();
  assert(await page.locator('table.tn-table tbody tr').count() === 2, 'iki masa beklenirdi');
  await page.locator('table.tn-table', { hasText: `${CAN.name} (${CAN.section})` }).waitFor();
  await button(page, '1. turu yayınla').click();
  await page.getByText('1. tur · yayında').waitFor();
  assert(await page.locator('.tn-stats .tn-stat').count() === 5, 'beş sayaç kartı');
  // Okul panosu çıktısı: yazdırma görünümünde yalnız eşleşme tablosu kalır.
  await page.evaluate(() => { window.print = () => {}; });
  await button(page, '🖨 Panoya yazdır (adlarla)').click();
  await page.emulateMedia({ media: 'print' });
  await page.locator('.tn-print table').getByText(CAN.name, { exact: false }).waitFor();
  assert(!(await page.locator('#tn-app').isVisible()), 'çıktıda uygulama gizli');
  await shot(page, '4-pano-ciktisi');
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  assert(await page.locator('.tn-print').count() === 0, 'çıktı sonrası temizlenir');
  assert(await page.locator('a.tn-tablecard').count() === 2, 'canlı listede iki masa olmalı');
  await page.locator('a.tn-tablecard', { hasText: CAN.name }).waitFor();
  assert(await page.locator('a.tn-tablecard .tn-stbadge', { hasText: 'Bekliyor' }).count() === 2, 'iki masa da Bekliyor rozetli');
  await page.locator('a.tn-tablecard .tn-presence').first().waitFor();
  // Tur yayındayken Tur yönetimi yeni eşleşme önermez.
  await page.getByRole('link', { name: 'Tur yönetimi' }).click();
  await page.getByRole('heading', { name: '1. tur yayında' }).waitFor();
  assert(await button(page, 'Eşleşme oluştur').count() === 0, 'yayındaki turda eşleşme düğmesi olmamalı');
  await shot(page, '4b-tur-yayinda');
  await page.getByRole('link', { name: 'Canlı masalar', exact: true }).click();
  await page.getByText('1. tur · yayında').waitFor();
});

let table, canColor, rival, rivalPlayer;
await test('rakip "Oyuncu girişi" ile döner; kart masa, renk, rakibin takma adını ve adını gösterir', async () => {
  // Kimin kiminle eşleştiğini öğrencilerin kendi kartlarından çıkar (sunucu adları bilmez).
  const cards = new Map();
  for (const st of ALL) {
    const { token } = await call('POST', '/api/login', { body: { schoolNo: st.schoolNo, pin: st.pin } });
    cards.set(st, await call('GET', '/api/me', { token }));
  }
  const canCard = cards.get(CAN);
  assert(canCard.next, 'Can için masa yok');
  canColor = canCard.next.color;
  rivalPlayer = OTHERS.find(st => cards.get(st).next?.matchId === canCard.next.matchId);
  const rivalCard = cards.get(rivalPlayer);
  const [bl, wh] = canColor === 'black' ? [[CAN, canCard], [rivalPlayer, rivalCard]] : [[rivalPlayer, rivalCard], [CAN, canCard]];
  table = { table: canCard.next.table, black: bl[0].name, white: wh[0].name, blackNick: bl[1].nickname, whiteNick: wh[1].nickname };
  rival = await open('Rakip');
  const { page } = rival;
  await button(page, 'Oyuncu girişi').click();
  await button(page, 'Giriş yap').click();
  await page.getByText('Okul numaranı yazmalısın.').waitFor();
  await page.locator('#tn-lno').fill(rivalPlayer.schoolNo);
  await page.locator('#tn-lpin').fill('12');
  await button(page, 'Giriş yap').click();
  await page.getByText('Şifren 4 rakamdan oluşmalı.').waitFor();
  assert(await page.locator('#tn-npin').count() === 0, 'ilk girişte şifre yenileme alanı görünmemeli');
  await page.locator('#tn-lpin').fill(rivalPlayer.pin);
  await button(page, 'Giriş yap').click();
  // Başka cihazdan girişte ad bilinmez: kart takma adı gösterir.
  await page.getByRole('heading', { name: rivalCard.nickname }).waitFor();
  assert(!(await page.locator('body').innerText()).includes(rivalPlayer.name), 'sunucu öğrenciye adını döndürmemeli');
  await page.getByText(`${canColor === 'black' ? 'Beyaz' : 'Siyah'} oynuyorsun`).waitFor();
  await page.getByText(`Masa ${table.table}`).first().waitFor();
  // Öğretmen paneli yayından önce adları açıp gönderdi: rakibin kartında listedeki ad (öğrencinin yazdığı değil) ve şube görünür.
  await page.locator('.tn-oppname', { hasText: `${CAN.listName} · ${CAN.section}` }).waitFor();
  await can.page.reload();
  await can.page.getByRole('heading', { name: CAN.name }).waitFor();
  await can.page.getByText(`${canColor === 'black' ? 'Siyah' : 'Beyaz'} oynuyorsun`).waitFor();
  await can.page.getByText(`Rakibin: ${canColor === 'black' ? table.whiteNick : table.blackNick}`).waitFor();
});

let black, white;
await test('kimse "Hazırım" demeden saat randevu saatinde kendiliğinden başlar', async () => {
  for (const p of [can.page, rival.page]) await button(p, 'Maçıma gir').click();
  [black, white] = canColor === 'black' ? [can.page, rival.page] : [rival.page, can.page];
  await black.getByText(/Başlangıç:/).waitFor();
  assert(await button(black, 'Hazırım').count() === 1, 'bekleme ekranında Hazırım düğmesi olmalı');
  await black.getByText(/randevu saatinde kendiliğinden başlar/).waitFor();
  await black.getByText('Sıra sende (Siyah).').waitFor({ timeout: START_IN_MS + 30_000 });
  await white.getByText("Sıra Siyah'ta.").waitFor();
  assert(Date.now() >= startsAt, 'saat randevudan önce başladı');
});

await test('hamleler iki ekrana da düşer; sırası olmayan oynayamaz', async () => {
  await point(black, 'E5').click();
  await stones(white, 'tb-b').first().waitFor();
  await white.getByText('Son hamle: Siyah E5').waitFor();
  assert(await point(black, 'D4').count() === 0, 'sırası geçen oyuncunun tahtası dokunmaya kapalı olmalı');
  await point(white, 'C3').click();
  await stones(black, 'tb-w').first().waitFor();
  await black.getByText('Sıra sende (Siyah).').waitFor();
  assert(await stones(black, 'tb-b').count() === 1 && await stones(black, 'tb-w').count() === 1, 'tahtada bir siyah bir beyaz taş olmalı');
});

await test('hazır sohbet: ileti rakibe gider; kapalı sohbette okunmamış rozeti çıkar', async () => {
  await black.locator('button.tn-chattoggle').click();
  await button(black, 'Merhaba!').click();
  await black.locator('.tn-msgs li.tn-mine').filter({ hasText: 'Merhaba!' }).waitFor();
  await white.locator('button.tn-chattoggle', { hasText: '1 yeni' }).waitFor();
  await white.locator('button.tn-chattoggle').click();
  await white.locator('.tn-msgs li.tn-theirs').filter({ hasText: 'Merhaba!' }).waitFor();
  assert(await white.locator('button.tn-chattoggle', { hasText: 'yeni' }).count() === 0, 'açılınca rozet kalkmalı');
});

await test('girişsiz izleyici masayı canlı izler; ad, takma ad ve sohbet görmez', async () => {
  const spectator = await open('İzleyici', { hash: 'izle' });
  const { page } = spectator;
  await page.locator('a.tn-tablecard', { hasText: `Masa ${table.table}` }).click();
  await page.getByRole('heading', { name: `Masa ${table.table} · Siyah – Beyaz` }).waitFor();
  await stones(page, 'tb-w').first().waitFor();
  const text = await page.locator('body').innerText();
  for (const secret of [...ALL.map(s => s.name), table.blackNick, table.whiteNick, 'Merhaba!']) assert(!text.includes(secret), `izleyici görmemeli: ${secret}`);
  await spectator.ctx.close();
});

await test('öğretmenin maç ekranında gerçek ad ve şube görünür', async () => {
  const { page } = teacher;
  // Canlı liste: oynanan masa rozetli, iki oyuncu "geldi", saat işler; diğer masada kimse yok.
  const live = page.locator('a.tn-tablecard', { hasText: `Masa ${table.table}` });
  await live.locator('.tn-stbadge-live').waitFor();
  assert(await live.locator('.tn-presence.tn-here').count() === 2, 'iki oyuncu da geldi görünmeli');
  await live.locator('.tn-clocksm.tn-run').waitFor();
  await shot(page, '4c-canli-oynaniyor');
  await live.click();
  await page.getByRole('heading', { name: 'Hamle inceleme' }).waitFor();
  const blackEntry = ALL.find(s => s.name === table.black);
  await page.getByText(`${blackEntry.name} · ${blackEntry.section} (${table.blackNick})`).waitFor();
  // Öğretmen masa sohbetine katılır; oyuncu kartından öğrenciye mesaj başlatabilir.
  const tchat = page.locator('.tn-chat:not([hidden])');
  await tchat.waitFor();
  if (!(await tchat.locator('input.tn-input').count())) await tchat.locator('.tn-chattoggle').click();
  await tchat.locator('input.tn-input').fill('Sizi izliyorum, iyi oyunlar.');
  await tchat.getByRole('button', { name: 'Gönder', exact: true }).click();
  await tchat.getByText('Sizi izliyorum, iyi oyunlar.').waitFor();
  assert(await page.locator('.tn-pcard .tn-pmsg').count() === 2, 'iki oyuncu kartında "Mesaj yaz"');
  await shot(page, '4d-ogretmen-sohbet');
  if (!(await black.locator('.tn-chat .tn-msgs').count())) await black.locator('.tn-chattoggle').click();
  await black.locator('.tn-chat li.tn-teacher', { hasText: 'Sizi izliyorum, iyi oyunlar.' }).waitFor();
});

await test('oyuncu hakem çağırınca sorunu seçip yazar; öğretmen panelinde kırmızı şerit çıkar; bildirim ayar kartı görünür', async () => {
  const { page } = teacher;
  assert(!(await page.locator('.tn-alertbar').isVisible()), 'çağrı yokken şerit görünmez');
  await button(black, 'Hakem çağır').first().click();
  const dlg = black.locator('dialog.tn-msgdialog');
  await dlg.getByRole('heading', { name: 'Hakeme yaz' }).waitFor();
  await dlg.getByRole('button', { name: 'Gönder' }).click();
  await dlg.getByText('Sorunun türünü seç.').waitFor();
  await dlg.getByRole('radio', { name: 'Kural sorusu' }).click();
  await dlg.getByRole('textbox', { name: 'Kısa not' }).fill('Ko kuralını tam anlamadım');
  await shot(black, '5-hakeme-yaz');
  await dlg.getByRole('button', { name: 'Gönder' }).click();
  await black.getByRole('button', { name: 'Hakeme yeniden yaz' }).first().waitFor();
  await black.getByText('Mesajın hakeme gitti.').waitFor();
  const bar = page.locator('.tn-alertbar:not([hidden])');
  await bar.waitFor({ timeout: 15_000 });
  await bar.getByText(`Hakem çağrısı: ${table.table}. masa`).waitFor();
  await bar.getByRole('link', { name: /Siyah oyuncu hakem çağırdı/ }).waitFor();
  await bar.getByRole('link', { name: '✉️ 1 okunmamış mesaj →' }).waitFor();
  await shot(page, '5-hakem-seridi');
  await bar.getByRole('button', { name: 'Tamam' }).click();
  assert(!(await page.locator('.tn-alertbar').isVisible()), 'Tamam şeridi kapatır');
  const al = await call('GET', '/api/teacher/alerts', { token: teacherToken });
  assert(al.alerts.length === 1 && al.alerts[0].reason === 'HELP_BLACK', 'tek uyarı');
  await page.waitForTimeout(11_000);
  assert(!(await page.locator('.tn-alertbar').isVisible()), 'yeni çağrı yokken şerit geri gelmez');
  const back = page.url();
  await page.goto(back.replace(/#.*$/, '#ogretmen/canli'));
  await page.getByRole('heading', { name: '🔔 Hakem çağrısı bildirimleri' }).waitFor();
  // Başsız test tarayıcısında bildirim izni hep kapalıdır: abonelik akışı sunucu uçtan uca testinde denenir.
  await page.getByText(/Bu cihaza bildirim aç|Bildirim izni kapalı/).first().waitFor();
  await shot(page, '5-bildirim-karti');
  assert(!(await page.locator('.tn-alertbar').isVisible()), 'sekme değişince şerit geri gelmez');
  await page.getByRole('link', { name: /^Mesajlar/ }).click();
  const blackEntry = ALL.find(s => s.name === table.black);
  const th = page.locator('section.tn-card', { hasText: blackEntry.name });
  await th.getByText('Kural sorusu: Ko kuralını tam anlamadım').waitFor();
  await th.getByRole('link', { name: `${table.table}. masaya git →` }).waitFor();
  await shot(page, '5-mesajlar');
  await th.getByRole('button', { name: 'Oyuna devam edin.' }).click();
  await th.getByText('Oyuna devam edin.', { exact: true }).last().waitFor();
  const reply = black.locator('.tn-replies');
  await reply.getByText('Oyuna devam edin.').waitFor({ timeout: 20_000 });
  await shot(black, '5-hakem-yaniti');
  await page.goto(back);
});

const dialogYes = (page, name) => page.locator('dialog.tn-dialog').getByRole('button', { name, exact: true });
const passBoth = async () => {
  await button(black, 'Pas').click();
  await dialogYes(black, 'Pas ver').click();
  await white.getByText('Son hamle: Siyah pas').waitFor();
  await white.locator('.tn-endhint').getByText('Rakibin pas verdi: oyunun bittiğini düşünüyor.').waitFor();
  await black.locator('.tn-endhint').getByText('Pas verdin. Sıra rakibinde.').waitFor();
  await shot(white, 'pas-ipucu');
  await button(white, 'Pas').click();
  await white.locator('dialog.tn-dialog').getByText(/Rakibin pas verdi/).waitFor();
  await dialogYes(white, 'Pas ver').click();
  for (const p of [black, white]) await p.getByText(/Sayım: ölü taşlara dokunarak/).waitFor();
  await black.locator('.tn-actions').getByText('Sayım başladı.', { exact: true }).waitFor();
};

await test('oyuncu kartları avatarlı, sohbet tahtanın altında', async () => {
  for (const p of [black, white]) {
    assert(await p.locator('.tn-arena .tn-pcard .tn-avatar').count() === 2, 'iki oyuncu kartında avatar');
    const imgs = p.locator('.tn-arena .tn-pcard .tn-avatar img');
    assert(await imgs.count() === 2, 'avatarlar görselli');
    assert(await imgs.evaluateAll(l => l.every(i => i.complete && i.naturalWidth === 256)), 'avatar görselleri yüklendi');
    const board = await p.locator('.tn-boardhost').boundingBox();
    const chat = await p.locator('.tn-chat').boundingBox();
    assert(chat.y > board.y + board.height - 1, 'sohbet tahtanın altında olmalı');
  }
  await shot(black, 'mac-oyuncu-kartlari');
  const phone = black.viewportSize();
  await black.setViewportSize({ width: 1280, height: 900 });
  const [l, bd, r] = await Promise.all(['.tn-pcard-black', '.tn-boardhost', '.tn-pcard-white'].map(q => black.locator(q).boundingBox()));
  assert(l.x + l.width <= bd.x && bd.x + bd.width <= r.x, 'masaüstünde kartlar tahtanın iki yanında');
  await shot(black, 'mac-masaustu');
  await black.setViewportSize(phone);
});

await test('iki pas → sayım; ipucu kutusu; "oyuna devam et" oyunu geri açar', async () => {
  await passBoth();
  await shot(black, 'sayim-ipucu');
  if (await black.locator('.tn-hints').count()) await black.getByText('Alanlar sayım için henüz tamamlanmadı.').waitFor();
  await button(black, 'Oyuna devam et').click();
  await dialogYes(black, 'Oyuna devam et').click();
  for (const p of [black, white]) await p.getByText(/Sayım kabul edilmedi/).first().waitFor();
  await black.getByText(/Sıra sende/).waitFor();   // beyaz son pas verdi, sıra siyahta
  await button(black, 'Pas').click();
  await dialogYes(black, 'Pas ver').click();
  await white.getByText('Son hamle: Siyah pas').waitFor();
  await button(white, 'Pas').click();
  await dialogYes(white, 'Pas ver').click();
  for (const p of [black, white]) await p.getByText(/Sayım: ölü taşlara dokunarak/).waitFor();
});

await test('iki taraf onaylayınca sonuç karta ve öğretmene düşer', async () => {
  await button(black, 'Sayımı onayla').click();
  await white.getByText('Onay: Siyah ✓ · Beyaz —').waitFor();
  await button(white, 'Sayımı onayla').click();
  for (const p of [black, white]) await p.getByText(/(Kazandın! |Bu oyunu kaybettin )\((Siyah|Beyaz) oynadın · sayımla\)/).waitFor();
  await teacher.page.getByText(/kazandı \(sayımla\)/).first().waitFor();
  await button(can.page, 'Oyuncu kartıma dön').click();
  await can.page.getByText(/1\. tur: (Siyah|Beyaz), rakip .+ — (kazandın|kaybettin) \(sayımla\)/).waitFor();
  await can.page.getByText(/^(1 galibiyet · 0 yenilgi|0 galibiyet · 1 yenilgi)$/).waitFor();
  await can.page.getByText(/^1\. tur: (🎉 Kazandın!|bu oyunu kaybettin)/).waitFor();
  await can.page.getByText('Puan nasıl hesaplanır?', { exact: false }).waitFor();
  await shot(can.page, '9b-kart-sonuc');
  assert(await can.page.locator('.tn-chat').count() === 0, 'kartta sohbet kalmamalı');
  // Kart: maç dışı mesaj; maça özgü seçenekler görünmez.
  await button(can.page, '✉️ Öğretmenine yaz').click();
  const dlg = can.page.locator('dialog.tn-msgdialog');
  await dlg.getByRole('heading', { name: 'Öğretmenine yaz' }).waitFor();
  assert(await dlg.getByRole('radio', { name: 'Rakibim gelmedi' }).count() === 0, 'maç dışında "Rakibim gelmedi" yok');
  await dlg.getByRole('radio', { name: 'Maç saatimle ilgili' }).click();
  await dlg.getByRole('button', { name: 'Gönder' }).click();
  await can.page.locator('.tn-thread').getByText('Maç saatimle ilgili', { exact: true }).waitFor();
  await shot(can.page, '6-kart-mesaj');
});

await test('öğretmen biten oyunun SGF\'sini maç ekranından ve Sonuçlar sekmesinden, öğrenci kartından indirir', async () => {
  const { page } = teacher;
  const back = page.url();
  const read = async d => fs.readFileSync(await d.path(), 'utf8');
  const [d1] = await Promise.all([page.waitForEvent('download'), button(page, "Bu oyunun SGF'sini indir").click()]);
  assert(/^tur1-masa\d+-.+\.sgf$/.test(d1.suggestedFilename()), `dosya adı: ${d1.suggestedFilename()}`);
  const one = await read(d1);
  assert(one.startsWith('(;GM[1]FF[4]') && /RE\[[BW]\+\d/.test(one), 'SGF başlığı ve sayım sonucu');
  assert(one.includes(`PB[${table.black === CAN.name ? CAN.listName : table.black}]`) || one.includes(`PW[${table.white === CAN.name ? CAN.listName : table.white}]`), 'listedeki ad');
  await page.goto(`${PAGE}#ogretmen/sonuclar`);
  const box = page.locator('#tn-sgf');
  await box.getByText(/1\. tur · 1 oyun/).waitFor();   // hamlesiz masa listelenmez
  await box.locator('li', { hasText: /kazandı \(sayımla\)/ }).waitFor();
  await shot(page, '7-sonuclar-sgf');
  const [d2] = await Promise.all([page.waitForEvent('download'), button(page, '1. turun tümünü indir').click()]);
  assert(d2.suggestedFilename() === 'turnuva-tur1-tum-oyunlar.sgf');
  assert(((await read(d2)).match(/\(;GM\[1\]/g) || []).length === 1, 'tur dosyasında oynanan tek oyun');
  // Öğrenci listesi: tur sürerken yeni kayıt açılamaz, kutu nedenini söyler.
  await page.goto(`${PAGE}#ogretmen/liste`);
  await page.getByRole('heading', { name: 'Sonraki tur için yeni kayıt' }).waitFor();
  await page.getByText('Yeni kayıt yalnız bir tur kapandıktan sonra').waitFor();
  await page.goto(back);
  await page.getByRole('button', { name: 'Canlı masalara dön' }).waitFor();
  // Öğrenci kartı: biten oyunun SGF'si, öğretmeninkiyle aynı içerik.
  await can.page.locator('.tn-history .tn-sgfbtn').waitFor();
  await shot(can.page, '8-kart-sgf');
  const [d3] = await Promise.all([can.page.waitForEvent('download'), can.page.locator('.tn-history .tn-sgfbtn').click()]);
  assert(d3.suggestedFilename() === d1.suggestedFilename(), 'aynı dosya adı');
  assert((await read(d3)) === one, 'öğrenci ve öğretmen SGF\'si aynı');
});

await test('öğretmen çıkıp yeniden girince anahtarı parolayla açar; yanlış parola açmaz', async () => {
  const { page } = teacher;
  await page.getByRole('link', { name: 'Canlı masalara dön' }).or(page.getByRole('button', { name: 'Canlı masalara dön' })).click();
  await button(page, 'Çıkış').click();
  await button(page, 'Maçları izle').or(button(page, 'Maçları izle (canlı)')).first().waitFor();
  assert(await page.evaluate(() => new Promise(r => { const q = indexedDB.open('antalyago-turnuva', 1); q.onsuccess = () => { const tx = q.result.transaction('anahtar', 'readonly'); const g = tx.objectStore('anahtar').get('ogretmen'); g.onsuccess = () => r(g.result === undefined); }; q.onerror = () => r(true); })), 'çıkışta anahtar silinmeli');
  await page.goto(`${PAGE}#ogretmen`);
  let counter = Math.floor(Date.now() / 30000) + 1;
  if (counter <= loginCounter + 1) { await sleep(30_000); counter = Math.floor(Date.now() / 30000) + 1; }
  await page.locator('#tn-tpw').fill(vars.TEACHER_DEV_PASSWORD);
  await page.locator('#tn-tcode').fill(await totpAt(vars.TEACHER_TOTP_SECRET, counter));
  await button(page, 'Gir').click();
  await page.getByRole('heading', { name: 'Anahtarı açın' }).waitFor();
  await shot(page, '4-anahtar-ac');
  assert(await page.getByRole('button', { name: /yeni anahtar oluştur/ }).count() === 0, 'kayıt varken yeni anahtar önerilmemeli');
  await page.locator('#tn-kp').fill('yanlış parola deneme');
  await button(page, 'Anahtarı aç').click();
  await page.getByText('Parola yanlış.').waitFor({ timeout: 20_000 });
  await page.locator('#tn-kp').fill(KEY_PASSPHRASE);
  await button(page, 'Anahtarı aç').click();
  await page.getByRole('heading', { name: 'Öğretmen', exact: true }).waitFor({ timeout: 20_000 });
  await page.getByRole('link', { name: 'Kayıtlar' }).click();
  await page.locator('table.tn-table tbody tr', { hasText: CAN.name }).waitFor();
});

await test('hiçbir sayfada konsol ya da sayfa hatası yok', async () => {
  assert(problems.length === 0, problems.slice(0, 3).join(' | '));
});

await browser.close();
await shutdown();
console.log(`\nToplam: ${passed + failed}  ✓ ${passed}  ✗ ${failed}`);
if (failed) { console.error('\nSunucu günlüğünün sonu:\n', serverLog.slice(-1500)); process.exit(1); }
