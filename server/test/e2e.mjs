/**
 * server/test/e2e.mjs
 *
 * Yerel Wrangler sunucusuna karşı uçtan uca deneme (gerçek HTTP + WebSocket).
 * Önce: `npm run secrets` ve `npm run dev` (ayrı terminal). Sonra: `npm run e2e`.
 * Tüm öğrenciler kurgusaldır. Her çalıştırma yeni bir turnuva ister:
 * `.wrangler/state` silinerek ya da TOURNAMENT_ID değiştirilerek.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { totpAt } from '../src/crypto.js';
import { makeSubscriber, verifyVapid, startReceiver } from './push-receiver.mjs';
import { istToMs, istDay } from '../../core/tournament/timeDeal.js';
import { seal, generateTeacherKeys, wrapPrivateKey, unwrapPrivateKey, revealDeep, revealText, isSealed } from '../../core/tournament/seal.js';

const API = process.env.API || 'http://127.0.0.1:8787';
const ORIGIN = 'http://localhost:3000';
const here = path.dirname(fileURLToPath(import.meta.url));
const vars = Object.fromEntries(fs.readFileSync(path.join(here, '..', '.dev.vars'), 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const SECTIONS = ['5-A', '5-B', '5-C', '6-A', '6-B', '7-A', '7-B', '8-A'];

let passed = 0, failed = 0;
async function step(name, fn) {
  try { await fn(); console.log('  ✓', name); passed++; } catch (e) { console.error('  ✗', name, '-', e.message); failed++; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, p, { token, body, origin = ORIGIN } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers.Origin = origin;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
const get = (p, o) => call('GET', p, o);
const post = (p, body, o = {}) => call('POST', p, { ...o, body });

function openWs(p, token) {
  const url = API.replace(/^http/, 'ws') + p;
  const ws = token ? new WebSocket(url, ['agt.v1', token]) : new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.addEventListener('message', e => {
    if (e.data === 'pong') return;
    const m = JSON.parse(e.data);
    messages.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const opened = new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  const next = (pred, ms = 5000) => {
    const hit = messages.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => { const w = { pred, resolve }; waiters.push(w); setTimeout(() => reject(new Error('WS zaman aşımı')), ms); });
  };
  return { ws, messages, opened, next, clear: () => messages.splice(0) };
}

const teacherCode = () => totpAt(vars.TEACHER_TOTP_SECRET, Math.floor(Date.now() / 30000));

const students = Array.from({ length: 16 }, (_, i) => ({
  name: `Deneme Öğrenci ${String.fromCharCode(65 + i)}`,
  schoolNo: String(100 + i).padStart(4, '0'),
  section: SECTIONS[i % 8],
  pin: String(1000 + i * 7).slice(-4),
}));

let teacher;
const tokens = new Map();
const KEY_PASSPHRASE = 'yerel deneme anahtar parolası';
let teacherPublic, teacherPrivate;
/** Öğrencinin tarayıcısının yaptığı gibi: ad ve numara öğretmen anahtarıyla şifrelenir. */
const regBody = async (s, extra = {}) => ({
  name: await seal(s.name, teacherPublic), nameCheck: s.name, schoolNo: s.schoolNo, schoolNoSealed: await seal(s.schoolNo, teacherPublic),
  section: s.section, pin: s.pin, pinRepeat: s.pin, ...extra,
});

console.log(`\nUçtan uca deneme · ${API}`);

await step('başka kaynaktan gelen istek reddedilir (CORS)', async () => {
  const r = await get('/api/info', { origin: 'https://kotu.example' });
  assert.equal(r.status, 403);
});

await step('girişsiz bilgi: 8 şube, 9×9, komi 3,5; özel alan yok', async () => {
  const r = await get('/api/info');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.sections, SECTIONS);
  assert.equal(r.data.rules.boardSize, 9);
  assert.equal(r.data.rules.komi, 3.5);
  assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
});

await step('öğretmen: yanlış TOTP reddedilir, parola + TOTP ile giriş', async () => {
  const bad = await post('/api/teacher/login', { password: vars.TEACHER_DEV_PASSWORD, code: '000000' });
  assert.equal(bad.status, 401);
  const ok = await post('/api/teacher/login', { password: vars.TEACHER_DEV_PASSWORD, code: await teacherCode() });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  teacher = ok.data.token;
});

await step('ad anahtarı yokken kayıt kapalı; öğretmen anahtarı oluşturur, sunucu yalnız açık ve sarılmış anahtarı alır', async () => {
  assert.equal((await get('/api/info')).data.registrationOpen, false);
  assert.equal((await get('/api/info')).data.teacherKey, null);
  const keys = await generateTeacherKeys();
  const wrapped = await wrapPrivateKey(keys.privateKey, KEY_PASSPHRASE, 100_000);
  const withSecret = await post('/api/teacher/key', { publicKey: { ...keys.publicJwk, d: 'gizli' }, wrapped }, { token: teacher });
  assert.equal(withSecret.status, 400, 'gizli parça içeren anahtar reddedilmeli');
  assert.equal((await post('/api/teacher/key', { publicKey: keys.publicJwk, wrapped }, { token: teacher })).status, 200);
  const st = (await get('/api/teacher/key', { token: teacher })).data;
  assert.deepEqual(st.publicKey, keys.publicJwk);
  teacherPrivate = await unwrapPrivateKey(st.wrapped, KEY_PASSPHRASE);   // başka cihazdan açılış
  teacherPublic = (await get('/api/info')).data.teacherKey;
  assert.deepEqual(teacherPublic, keys.publicJwk);
  assert.equal((await get('/api/teacher/key')).status, 401);
});

let slotR1, slotR2;
await step('öğretmen ilk iki tur için tarihli saat açar', async () => {
  const start = Date.now() + 4000;
  const r1 = await post('/api/teacher/slots', { round: 1, startsAt: [start, start + 75 * 60000] }, { token: teacher });
  const r2 = await post('/api/teacher/slots', { round: 2, startsAt: [start + 2000] }, { token: teacher });
  assert.equal(r1.status, 200);
  slotR1 = r1.data.slots[0].id;
  slotR2 = r2.data.slots[0].id;
  assert.match(r1.data.slots[0].label, /\d{2}\.\d{2}/);
});

await step('öğrenci listesi: liste yokken kayıt kapalı; şifresiz satır reddedilir; liste şifreli saklanır', async () => {
  assert.equal((await get('/api/info')).data.registrationOpen, false, 'liste yokken kayıt kapalı');
  const listed = [...students, { name: 'Deneme Eşzamanlı', schoolNo: '0777' }];
  const plain = await post('/api/teacher/allowlist', { mode: 'replace', entries: [{ schoolNo: '0100', schoolNoSealed: '0100', name: 'Düz Ad' }] }, { token: teacher });
  assert.equal(plain.status, 400, 'şifrelenmemiş liste satırı reddedilmeli');
  const entries = [];
  for (const s of listed) entries.push({ schoolNo: s.schoolNo, schoolNoSealed: await seal(s.schoolNo, teacherPublic), name: await seal(s.name, teacherPublic), nameCheck: s.name });
  const r = await post('/api/teacher/allowlist', { mode: 'replace', entries }, { token: teacher });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.total, listed.length);
  const view = (await get('/api/teacher/allowlist', { token: teacher })).data;
  assert.ok(!JSON.stringify(view).includes('Deneme Öğrenci') && !JSON.stringify(view).includes('"0100"'), 'liste görünümünde düz ad/numara yok');
  assert.equal((await get('/api/teacher/allowlist')).status, 401, 'liste yalnız öğretmene');
  assert.equal((await get('/api/info')).data.registrationOpen, true);
});

await step('ad kontrolü: listedeki numaraya 3 harf farklı ad reddedilir', async () => {
  const s = students[0];   // "Deneme Öğrenci A"
  const far = await post('/api/register', await regBody({ ...s, name: 'Deneme Ögrenxy B', section: s.section }));
  assert.equal(far.status, 403, JSON.stringify(far.data));
  assert.equal(far.data.reason, 'NAME_MISMATCH');
  assert.ok(!JSON.stringify(far.data).includes('Deneme Öğrenci'), 'hata listedeki adı açık etmez');
  const none = await post('/api/register', { ...(await regBody(s)), nameCheck: undefined });
  assert.equal(none.status, 403, 'ad kontrolü gönderilmezse reddedilir');
});

await step('ad kontrolünden önce yüklenen satıra öğretmen tarayıcısı sade adı ekler', async () => {
  const s = { name: 'Deneme Eski Satır', schoolNo: '0888' };
  // eski biçim: nameCheck olmadan yüklenmiş satırı taklit etmek için önce ekle, sonra kontrolü sonradan gönder
  const up = await post('/api/teacher/allowlist', { mode: 'add', entries: [{ schoolNo: s.schoolNo, schoolNoSealed: await seal(s.schoolNo, teacherPublic), name: await seal(s.name, teacherPublic) }] }, { token: teacher });
  assert.equal(up.status, 400, 'yeni yüklemede ad kontrolü zorunlu');
  const view = (await get('/api/teacher/allowlist', { token: teacher })).data;
  assert.ok(view.entries.every(e => e.checked && /^[0-9a-f]{64}$/.test(e.key)));
  const again = await post('/api/teacher/allowlist-checks', { entries: [{ key: view.entries[0].key, nameCheck: 'Başka Ad' }] }, { token: teacher });
  assert.equal(again.data.updated, 0, 'var olan kontrol değiştirilemez');
});

await step('listede olmayan numara kayıt olamaz', async () => {
  const r = await post('/api/register', await regBody({ name: 'Deneme Listedışı', schoolNo: '5555', section: '5-A', pin: '1234' }));
  assert.equal(r.status, 403);
  assert.equal(r.data.reason, 'NOT_ON_LIST');
});

await step('liste dışı şube sunucuda reddedilir', async () => {
  const r = await post('/api/register', await regBody({ name: 'Deneme Dışarıda', schoolNo: '9999', section: '9-Z', pin: '1234' }));
  assert.equal(r.status, 400);
  assert.deepEqual(r.data.errors, ['SECTION_INVALID']);
  const plain = await post('/api/register', { name: 'Deneme Düz', schoolNo: '9998', schoolNoSealed: '9998', section: '5-A', pin: '1234', pinRepeat: '1234' });
  assert.equal(plain.status, 400, 'şifrelenmemiş ad ve numara reddedilmeli');
  assert.deepEqual(plain.data.errors, ['NAME_REQUIRED', 'SCHOOL_NO_INVALID']);
});

await step('16 kurgusal öğrenci kaydolur; kart hemen açılır, şifre hiçbir yanıtta yok', async () => {
  for (const s of students) {
    const r = await post('/api/register', await regBody(s, { animal: 'Kirpi', availability: { 1: { slots: [slotR1] }, 2: { slots: [slotR2] } } }));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(!JSON.stringify(r.data).includes(`"${s.pin}"`));
    assert.equal(r.data.card.section, s.section);
    assert.match(r.data.card.nickname, /^\S+ Kirpi$/, 'seçilen hayvan; 16 Kirpi 16 ayrı renk alır');
    assert.equal(r.data.card.name, undefined, 'kart sunucudan ad döndürmemeli');
    tokens.set(s.schoolNo, r.data.token);
  }
});

await step('aynı numarayla eşzamanlı iki kayıt: tek kart, ikinci şifre geçersiz', async () => {
  const base = { name: 'Deneme Eşzamanlı', schoolNo: '0777', section: '6-A' };
  const [ba, bb] = await Promise.all([regBody({ ...base, pin: '1111' }), regBody({ ...base, pin: '2222' })]);
  const [a, b] = await Promise.all([post('/api/register', ba), post('/api/register', bb)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const winnerPin = a.status === 200 ? '1111' : '2222';
  const loserPin = winnerPin === '1111' ? '2222' : '1111';
  assert.equal((await post('/api/login', { schoolNo: '0777', pin: winnerPin })).status, 200);
  assert.equal((await post('/api/login', { schoolNo: '0777', pin: loserPin })).status, 401);
  // Turnuva havuzunu 16'da tutmak için öğretmen bu kaydı pasifleştirir.
  const entries = (await revealDeep((await get('/api/teacher/entries', { token: teacher })).data, teacherPrivate)).entries;
  const e = entries.find(x => x.schoolNo === '0777');
  assert.equal((await post('/api/teacher/verify', { entryId: e.id, verified: false, active: false }, { token: teacher })).status, 200);
});

await step('yanlış şifre: genel hata, 5 denemeden sonra bekleme; olmayan numara aynı yanıtı alır', async () => {
  const none = await post('/api/login', { schoolNo: '5555', pin: '0000' });
  const wrong = await post('/api/login', { schoolNo: students[0].schoolNo, pin: '0000' });
  assert.equal(none.status, 401); assert.equal(wrong.status, 401);
  assert.equal(none.data.message, wrong.data.message);
  for (let i = 0; i < 5; i++) await post('/api/login', { schoolNo: '0123', pin: '0000' });
  const locked = await post('/api/login', { schoolNo: '0123', pin: '0000' });
  assert.equal(locked.status, 429);
});

await step('sunucu yanıtlarında düz ad ve okul numarası yok; öğretmenin anahtarıyla açılır', async () => {
  const raw = (await get('/api/teacher/entries', { token: teacher })).data;
  const text = JSON.stringify(raw);
  for (const s of students) {
    assert.ok(!text.includes(s.name), `düz ad: ${s.name}`);
    assert.ok(!text.includes(`"${s.schoolNo}"`), `düz numara: ${s.schoolNo}`);
  }
  assert.ok(raw.entries.every(e => isSealed(e.name) && isSealed(e.schoolNo)));
  assert.ok(!text.includes('lookupKey'), 'arama özeti öğretmene de gönderilmez');
  const open = await revealDeep(raw, teacherPrivate);
  for (const s of students) assert.ok(open.entries.some(e => e.name === s.name && e.schoolNo === s.schoolNo && e.section === s.section), s.name);
  const meText = JSON.stringify((await get('/api/me', { token: tokens.get(students[0].schoolNo) })).data);
  assert.ok(!meText.includes('agt1.') && !meText.includes(students[0].name), 'öğrenci kartında ad ya da jeton olmamalı');
  const again = await post('/api/teacher/key', { publicKey: (await generateTeacherKeys()).publicJwk, wrapped: (await get('/api/teacher/key', { token: teacher })).data.wrapped }, { token: teacher });
  assert.equal(again.status, 409, 'kayıt başladıktan sonra anahtar değiştirilemez');
});

await step('yetkisiz okumalar reddedilir', async () => {
  assert.equal((await get('/api/teacher/entries')).status, 401);
  assert.equal((await get('/api/teacher/entries', { token: tokens.get('0100') })).status, 403);
  assert.equal((await get('/api/me', { token: teacher })).status, 403);
  assert.equal((await get('/api/internal/auth')).status, 404);
});

let round1;
await step('tercih sırası: sırasız kayıt bildirim alır; sırayla kaydedince kalkar; yeni açılan saat yeniden bildirir', async () => {
  const t = tokens.get(students[1].schoolNo);
  const before = (await get('/api/me', { token: t })).data.availability[1];
  assert.equal(before.ranked, false);
  assert.equal(before.needsUpdate, true, 'eski (sırasız) seçim yeniden seçilmeli');
  const saved = await post('/api/availability', { round: 1, slots: [slotR1], noneFit: false, ranked: true }, { token: t });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.card.availability[1].needsUpdate, false);
  const cur = (await get('/api/info')).data.slots[1].map(s => s.startsAt);
  await new Promise(r => setTimeout(r, 5));
  const add = await post('/api/teacher/slots', { round: 1, startsAt: [...cur, cur[0] + 3 * 3600000] }, { token: teacher });
  assert.equal(add.status, 200);
  const after = (await get('/api/me', { token: t })).data.availability[1];
  assert.equal(after.needsUpdate, true, 'yeni saat açılınca yeniden bildirilir');
  assert.equal(after.newSlots.length, 1);
  const kept = add.data.slots.find(s => s.startsAt === cur[0]);
  assert.ok(kept.addedAt < add.data.slots.at(-1).addedAt, 'eski saatin eklenme zamanı korunur');
});

await step('avatar: kayıtta seçilen hayvan takma ada yansır; ilk tur öncesi değiştirilebilir', async () => {
  const t = tokens.get(students[0].schoolNo);
  const bad = await post('/api/avatar', { animal: 'Ejderha' }, { token: t });
  assert.equal(bad.status, 400);
  const ok = await post('/api/avatar', { animal: 'Penguen' }, { token: t });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.match(ok.data.card.nickname, /^\S+ Penguen$/);
  assert.equal(ok.data.card.avatarEditable, true);
});

await step('1. tur taslağı: 8 masa, ortak saat; iki kez yayın aynı masaları döndürür', async () => {
  const d = await post('/api/teacher/draft', {}, { token: teacher });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.round.pairs.length, 8);
  assert.equal(d.data.round.bye, null);
  const a = await post('/api/teacher/publish', { round: 1, draftVersion: d.data.round.draftVersion }, { token: teacher });
  const b = await post('/api/teacher/publish', { round: 1, draftVersion: d.data.round.draftVersion }, { token: teacher });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.ok(b.data.duplicate);
  assert.deepEqual(a.data.matches, b.data.matches);
  round1 = d.data.round;
  const locked = await post('/api/avatar', { animal: 'Kirpi' }, { token: tokens.get(students[0].schoolNo) });
  assert.equal(locked.status, 409, 'ilk tur yayımlanınca avatar değişmez');
});

let blackToken, whiteToken, otherToken, matchId, publicId;
await step('kart eşleşmeyi gösterir: saat, masa, renk, rakibin takma adı', async () => {
  for (const s of students) {
    const me = (await get('/api/me', { token: tokens.get(s.schoolNo) })).data;
    if (me.next?.table === 1) {
      if (me.next.color === 'black') blackToken = tokens.get(s.schoolNo); else whiteToken = tokens.get(s.schoolNo);
      matchId = me.next.matchId;
      assert.ok(me.next.opponent && !me.next.opponent.includes('Deneme'), 'rakip takma adla görünmeli');
      assert.match(me.next.slotLabel, /\d{2}\.\d{2}/);
    } else if (me.next?.table === 2 && !otherToken) otherToken = tokens.get(s.schoolNo);
  }
  assert.ok(blackToken && whiteToken && otherToken);
  assert.equal((await post('/api/confirm-time', { matchId }, { token: blackToken })).status, 200);
});

await step('öğretmen tarayıcısının açtığı ad yalnız rakibin kartında görünür', async () => {
  const entries = (await get('/api/teacher/entries', { token: teacher })).data.entries;
  const mine = await revealDeep(entries, teacherPrivate);
  assert.ok(mine.every(e => e.shown === false));
  const rows = mine.map(e => ({ id: e.id, name: e.listName || e.name }));
  assert.equal((await post('/api/teacher/shown-names', { entries: rows }, { token: blackToken })).status, 403);
  const r = await post('/api/teacher/shown-names', { entries: [...rows, { id: 'yok', name: 'Kimse' }, { id: rows[0].id, name: 'x' }] }, { token: teacher });
  assert.equal(r.data.updated, rows.length);
  assert.equal((await post('/api/teacher/shown-names', { entries: rows }, { token: teacher })).data.updated, 0, 'değişmeyen ad yeniden yazılmaz');
  const b = (await get('/api/me', { token: blackToken })).data.next;
  const w = (await get('/api/me', { token: whiteToken })).data.next;
  const byId = Object.fromEntries(mine.map(e => [e.nickname, e]));
  assert.equal(b.opponentName, byId[b.opponent].listName || byId[b.opponent].name);
  assert.equal(b.opponentSection, byId[b.opponent].section);
  assert.equal(w.opponentName, byId[w.opponent].listName || byId[w.opponent].name);
  const pub = JSON.stringify((await get('/api/live', { origin: null })).data) + JSON.stringify((await get('/api/info')).data);
  for (const e of mine) assert.ok(!pub.includes(e.listName || e.name), 'girişsiz yanıtta ad yok');
});

let bws, wws, sws;
await step('oyuncu WebSocket\'i belirteçle bağlanır, adreste belirteç yok', async () => {
  bws = openWs(`/api/match/${matchId}/ws`, blackToken);
  wws = openWs(`/api/match/${matchId}/ws`, whiteToken);
  await Promise.all([bws.opened, wws.opened]);
  const first = await bws.next(m => m.type === 'state');
  assert.equal(first.view.myColor, 'black');
  assert.equal(first.view.phase, 'scheduled');
});

await step('randevudan önce hazır olunsa da saat randevu saatinde başlar', async () => {
  const cmd = (token, body) => post(`/api/match/${matchId}/command`, body, { token });
  await cmd(blackToken, { type: 'ready', requestId: 'r-b' });
  await cmd(whiteToken, { type: 'ready', requestId: 'r-w' });
  const v = await bws.next(m => m.view.phase === 'playing', 15000);
  assert.equal(v.view.clock.running, 'black');
  assert.ok(v.view.serverNow >= v.view.scheduledAt, 'randevu saatinden önce başlamamalı');
});

await step('kimsenin hazır demediği randevulu masada da saat randevuda başlar', async () => {
  const live = (await get('/api/teacher/live', { token: teacher })).data;
  const idle = live.tables.filter(t => t.round === 1 && t.matchId !== matchId);
  assert.ok(idle.length > 0);
  for (const t of idle) {
    assert.equal(t.summary?.phase, 'playing', `masa ${t.table}: ${t.summary?.phase}`);
    assert.deepEqual(t.summary.ready, { black: false, white: false });
    assert.equal(t.summary.clock.running, 'black');
  }
});

let version;
await step('başka masanın oyuncusu ve izleyici hamle gönderemez', async () => {
  const v = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  version = v.version;
  const other = await post(`/api/match/${matchId}/command`, { type: 'play', x: 4, y: 4, expectedVersion: version }, { token: otherToken });
  assert.equal(other.status, 403);
  const anon = await post(`/api/match/${matchId}/command`, { type: 'play', x: 4, y: 4, expectedVersion: version });
  assert.equal(anon.status, 401);
});

await step('ilk hamle: süre sunucuda düşülür, 10 sn eklenir; tekrar istek süreyi artırmaz', async () => {
  const body = { type: 'play', x: 4, y: 4, expectedVersion: version, requestId: 'm1' };
  const a = await post(`/api/match/${matchId}/command`, body, { token: blackToken });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  const v1 = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  assert.ok(v1.clock.black > 20 * 60000 && v1.clock.black <= 20 * 60000 + 10000, `kalan ${v1.clock.black}`);
  const again = await post(`/api/match/${matchId}/command`, body, { token: blackToken });
  assert.ok(again.data.duplicate);
  const v2 = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  assert.equal(v2.moves.length, 1);
  assert.equal(v2.clock.black, v1.clock.black);
});

await step('öğretmen maç ekranında gerçek ad ve şube görür; oyuncu yalnız takma ad görür', async () => {
  const row = await revealDeep((await get('/api/teacher/live', { token: teacher })).data.tables.find(t => t.matchId === matchId), teacherPrivate);
  const rawTv = (await get(`/api/match/${matchId}/view`, { token: teacher })).data;
  assert.ok(isSealed(rawTv.black) && isSealed(rawTv.white), 'maç nesnesi de adı yalnız şifreli tutar');
  const tv = await revealDeep(rawTv, teacherPrivate);
  assert.equal(tv.black, row.black);
  assert.equal(tv.white, row.white);
  assert.ok(students.some(s => s.name === tv.black) && students.some(s => s.name === tv.white), 'çözülen ad öğrenci listesinde olmalı');
  assert.equal(tv.blackNick, row.blackNick);
  assert.ok(tv.blackSection && tv.whiteSection, 'şube eksik');
  const pv = JSON.stringify((await get(`/api/match/${matchId}/view`, { token: blackToken })).data);
  for (const real of [row.black, row.white, rawTv.black, rawTv.white]) assert.ok(!pv.includes(real), `oyuncu görünümünde ad: ${real}`);
  const sv = JSON.stringify((await get(`/api/watch/${tv.publicId}`, { origin: null })).data);
  for (const real of [row.black, row.white, row.blackNick, rawTv.black]) assert.ok(!sv.includes(real), `izleyicide ad: ${real}`);
});

await step('aynı sürüme iki hamle: yalnız biri kabul edilir', async () => {
  const v = (await get(`/api/match/${matchId}/view`, { token: whiteToken })).data;
  const [a, b] = await Promise.all([
    post(`/api/match/${matchId}/command`, { type: 'play', x: 2, y: 2, expectedVersion: v.version }, { token: whiteToken }),
    post(`/api/match/${matchId}/command`, { type: 'play', x: 6, y: 6, expectedVersion: v.version }, { token: whiteToken }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
});

await step('girişsiz izleme: canlı liste ve masa açılır; ad, şube, numara, takma ad yok', async () => {
  const live = await get('/api/live', { origin: null });
  assert.equal(live.status, 200);
  const row = live.data.tables.find(t => t.table === 1 && t.round === 1);
  assert.ok(row, 'başlamış masa listede');
  publicId = row.publicId;
  const view = await get(`/api/watch/${publicId}`, { origin: null });
  assert.equal(view.status, 200);
  assert.equal(view.data.grid.length, 81);
  const all = JSON.stringify(live.data) + JSON.stringify(view.data);
  for (const s of students) { assert.ok(!all.includes(s.name)); assert.ok(!all.includes(`"${s.schoolNo}"`)); }
  for (const banned of ['nickname', 'opponent', 'section', 'schoolNo', 'scheduledAt', 'blackId', 'matchId', 'chat']) assert.ok(!all.includes(banned), banned);
  const nicks = [round1.pairs[0].black.nickname, round1.pairs[0].white.nickname];
  for (const n of nicks) assert.ok(!all.includes(n), 'takma ad girişsiz yayında olmamalı');
});

await step('izleyici yazamaz; başlamamış masa izlenemez', async () => {
  assert.equal((await post(`/api/watch/${publicId}`, { type: 'play', x: 0, y: 0 }, { origin: null })).status, 405);
  assert.equal((await get('/api/watch/000000000000000000', { origin: null })).status, 404);
});

await step('izleyici WebSocket\'i hamleleri alır, sohbet almaz', async () => {
  sws = openWs(`/api/watch/${publicId}/ws`);
  await sws.opened;
  await sws.next(m => m.type === 'state');
  sws.clear();
  const v = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  await post(`/api/match/${matchId}/command`, { type: 'play', x: 6, y: 2, expectedVersion: v.version }, { token: blackToken });
  const upd = await sws.next(m => m.type === 'state' && m.view.moves.length === 3);
  assert.equal(upd.view.lastMove.color, 'black');
  await post(`/api/match/${matchId}/chat`, { messageId: 'c-spec', phraseId: 'hello' }, { token: whiteToken });
  await sleep(300);
  assert.ok(!JSON.stringify(sws.messages).includes('Merhaba'));
});

await step('hazır sohbet: rakip görür; geçersiz ifade, çift ileti ve 3 sn sınırı', async () => {
  const msg = await bws.next(m => m.view.chat?.some(c => c.text === 'Merhaba!'));
  assert.ok(msg);
  const bad = await post(`/api/match/${matchId}/chat`, { messageId: 'c2', phraseId: 'serbest yazı' }, { token: whiteToken });
  assert.equal(bad.status, 409);
  const dup = await post(`/api/match/${matchId}/chat`, { messageId: 'c-spec', phraseId: 'hello' }, { token: whiteToken });
  assert.ok(dup.data.duplicate);
  const fast = await post(`/api/match/${matchId}/chat`, { messageId: 'c3', phraseId: 'thanks' }, { token: whiteToken });
  assert.equal(fast.data.reason, 'RATE_LIMITED');
  const other = await post(`/api/match/${matchId}/chat`, { messageId: 'c4', phraseId: 'hello' }, { token: otherToken });
  assert.equal(other.status, 403);
});

await step('ileti bildirimi öğretmene gider, rakibe gösterilmez', async () => {
  const v = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  const seq = v.chat.find(c => c.text === 'Merhaba!').seq;
  assert.equal((await post(`/api/match/${matchId}/chat/report`, { seq, reason: 'deneme' }, { token: blackToken })).status, 200);
  const reports = (await get('/api/teacher/reports', { token: teacher })).data;
  assert.equal(reports.length, 1);
  const wv = (await get(`/api/match/${matchId}/view`, { token: whiteToken })).data;
  assert.ok(!JSON.stringify(wv).toLowerCase().includes('report'));
});

await step('öğretmen masa sohbetine yazar ve oyuncu kartından öğrenciye mesaj başlatır', async () => {
  sws.clear();
  assert.equal((await post(`/api/match/${matchId}/chat`, { text: '   ' }, { token: teacher })).status, 400);
  const r = await post(`/api/match/${matchId}/chat`, { text: 'Sınırları kapatın, sonra pas verin.' }, { token: teacher });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const seen = await bws.next(m => m.view.chat?.some(c => c.teacher && c.text === 'Sınırları kapatın, sonra pas verin.'));
  assert.equal(seen.view.chat.find(c => c.teacher).mine, false);
  const tv = (await get(`/api/match/${matchId}/view`, { token: teacher })).data;
  assert.ok(tv.chat.some(c => c.text === 'Merhaba!'), 'öğretmen oyuncu iletilerini görür');
  assert.ok(tv.chat.some(c => c.teacher && c.mine));
  assert.ok(tv.blackId && tv.whiteId);
  await sleep(300);
  assert.ok(!JSON.stringify(sws.messages).includes('Sınırları'), 'izleyici sohbet almaz');
  const pv = (await get(`/api/match/${matchId}/view`, { token: whiteToken })).data;
  assert.ok(!('blackId' in pv), 'oyuncu kimlikleri yalnız öğretmende');
  // Karttan mesaj: öğretmen başlatır, öğrenci kendi mesajlarında görür.
  assert.equal((await post('/api/teacher/messages-reply', { playerId: tv.blackId, text: 'Merhaba, maçını izliyorum.' }, { token: teacher })).status, 200);
  const box = (await get('/api/messages', { token: blackToken })).data;
  assert.ok(box.thread.some(m => m.from === 'teacher' && m.text === 'Merhaba, maçını izliyorum.'));
  assert.ok(box.unread >= 1);
});

await step('iki pas → sayım; itiraz → hakem; sonuç kendiliğinden kesinleşmez', async () => {
  for (const tok of [whiteToken, blackToken]) {
    const v = (await get(`/api/match/${matchId}/view`, { token: tok })).data;
    if (tok === blackToken) {
      // İlk pastan sonra sırası gelen oyuncu oyun sonu ipucunu görür.
      assert.equal(v.endHint?.by, 'white', JSON.stringify(v.endHint));
      assert.ok(Array.isArray(v.endHint.open) && Array.isArray(v.endHint.atari));
    }
    const r = await post(`/api/match/${matchId}/command`, { type: 'pass', expectedVersion: v.version }, { token: tok });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const cv = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  assert.equal(cv.phase, 'counting');
  assert.equal(cv.endHint, null);
  assert.equal(typeof cv.counting.suggested, 'number');
  assert.ok(!('estimate' in cv.counting), 'motor tahmini yalnız öğretmende');
  const tc = (await get(`/api/match/${matchId}/view`, { token: teacher })).data;
  assert.ok(['black', 'white'].includes(tc.counting.estimate.winner));
  const receiver = await startReceiver(8797);
  const phone = await makeSubscriber('http://127.0.0.1:8797/telefon');
  assert.equal((await post('/api/teacher/push-subscribe', { subscription: { ...phone.subscription, endpoint: 'https://kotu.example/p' } }, { token: teacher })).status, 400, 'bilinmeyen sunucu reddedilir');
  assert.equal((await post('/api/teacher/push-subscribe', { subscription: phone.subscription }, { token: tokens.get(students[0].schoolNo) })).status, 403, 'öğrenci abone olamaz');
  const subd = await post('/api/teacher/push-subscribe', { subscription: phone.subscription, label: 'deneme' }, { token: teacher });
  assert.equal(subd.status, 200, JSON.stringify(subd.data));
  const before = (await get('/api/teacher/alerts', { token: teacher })).data.alerts.length;
  await post(`/api/match/${matchId}/command`, { type: 'disputeScore' }, { token: whiteToken });
  const alerts = (await get('/api/teacher/alerts', { token: teacher })).data;
  assert.equal(alerts.alerts.length, before + 1, 'itiraz uyarı olur');
  assert.match(alerts.alerts.at(-1).text, /Sayımda anlaşamadılar/);
  assert.ok(alerts.open.some(o => o.matchId === matchId));
  for (let i = 0; i < 40 && !receiver.received.length; i++) await sleep(100);
  assert.equal(receiver.received.length, 1, 'telefona bir bildirim gider');
  const got = receiver.received[0];
  assert.equal(got.headers['content-encoding'], 'aes128gcm');
  assert.equal((await verifyVapid(got.headers.authorization)).aud, 'http://127.0.0.1:8797');
  const msg = await phone.decrypt(got.body);
  assert.match(msg.title, /1\. masa/);
  assert.equal(msg.url, `/turnuva.html#mac-${matchId}`);
  assert.ok(!students.some(s => JSON.stringify(msg).includes(s.name.split(' ')[1])) && !JSON.stringify(got.body.toString('latin1')).includes('masa'), 'şifreli; ad yok');
  const test = await post('/api/teacher/push-test', {}, { token: teacher });
  assert.equal(test.data.sent, 1);

  // Hakeme mesaj: hazır seçenek + not; bildirimde ad ve not yok; öğretmen yanıtı öğrenciye düşer.
  assert.equal((await post('/api/messages', { kind: 'other', note: ' ' }, { token: whiteToken })).status, 400, 'boş not');
  assert.equal((await post('/api/messages', { kind: 'rules', matchId: 'baska-mac' }, { token: whiteToken })).status, 403, 'başkasının maçı');
  const pushes = receiver.received.length;
  const sent = await post('/api/messages', { kind: 'clock', note: 'Saatim 2 dakika geri gitti', matchId }, { token: whiteToken });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal((await post('/api/messages', { kind: 'rules' }, { token: whiteToken })).status, 429, 'art arda mesaj');
  for (let i = 0; i < 40 && receiver.received.length === pushes; i++) await sleep(100);
  const mpush = await phone.decrypt(receiver.received.at(-1).body);
  assert.match(mpush.title, /Mesaj · 1\. masa/);
  assert.equal(mpush.body, 'Saat ya da süre sorunu (not var)');
  assert.ok(!JSON.stringify(mpush).includes('geri gitti'), 'not bildirimde yok');
  const inbox = (await get('/api/teacher/messages', { token: teacher })).data;
  const th = inbox.threads[0];
  assert.equal(th.unread, 1);
  assert.equal(th.items.at(-1).note, 'Saatim 2 dakika geri gitti');
  assert.equal(th.items.at(-1).table, 1);
  assert.ok(inbox.presets.length >= 3);
  assert.equal((await get('/api/teacher/alerts', { token: teacher })).data.unreadMessages, 1);
  assert.equal((await post('/api/teacher/messages-reply', { playerId: th.playerId, text: 'Saati durdurdum, bekleyin.' }, { token: teacher })).status, 200);
  assert.equal((await get('/api/teacher/alerts', { token: teacher })).data.unreadMessages, 0, 'yanıtlanan okunmuş sayılır');
  assert.equal((await get('/api/me', { token: whiteToken })).data.unreadMessages, 1);
  const mine = (await get('/api/messages', { token: whiteToken })).data;
  assert.deepEqual(mine.thread.map(m => m.from), ['player', 'teacher']);
  assert.equal(mine.thread[1].text, 'Saati durdurdum, bekleyin.');
  await post('/api/messages/read', {}, { token: whiteToken });
  assert.equal((await get('/api/me', { token: whiteToken })).data.unreadMessages, 0);
  assert.equal((await get('/api/teacher/messages', { token: whiteToken })).status, 403, 'öğrenci gelen kutusunu göremez');
  await receiver.close();
  const live = (await get('/api/teacher/live', { token: teacher })).data;
  assert.equal(live.tables[0].table, 1, 'yardım isteyen masa önce');
  assert.ok(live.counts.referee >= 1);
  const tv = (await get(`/api/match/${matchId}/view`, { token: teacher })).data;
  assert.equal(tv.phase, 'review');
  assert.equal(tv.grid.length, 81, 'hakem aynı konumu görür');
});

await step('öğretmen gerekçeyle karar verir; sonuç karta ve sıralamaya yansır, sohbet silinir', async () => {
  const r = await post(`/api/match/${matchId}/command`, { type: 'resolve', reason: 'score', note: 'Sayım iki oyuncuyla kontrol edildi', deadPoints: [] }, { token: teacher });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = (await get(`/api/match/${matchId}/view`, { token: blackToken })).data;
  assert.equal(v.phase, 'finished');
  assert.deepEqual(v.chat, []);
  await sleep(200);
  const me = (await get('/api/me', { token: blackToken })).data;
  assert.ok(me.history[0].result, 'kartta sonuç');
});

/** Bir turun kalan masalarını öğretmen kararıyla bitirir (kurgusal sonuç). */
await step('SGF: oyun kaydı yalnız öğretmene, listedeki adlarla ve tüm hamlelerle iner', async () => {
  assert.equal((await get('/api/teacher/games', { token: blackToken })).status, 403);
  const all = (await get('/api/teacher/games?round=1', { token: teacher })).data.games;
  assert.equal(all.length, 8);
  const one = (await get(`/api/teacher/games?match=${matchId}`, { token: teacher })).data.games;
  assert.equal(one.length, 1);
  const g = one[0];
  const view = (await get(`/api/match/${matchId}/view`, { token: teacher })).data;
  assert.equal(g.moves, view.moves.length);
  assert.equal((g.sgf.match(/;[BW]\[/g) || []).length, view.moves.length);
  assert.match(g.sgf, /^\(;GM\[1\]FF\[4\]/);
  assert.match(g.sgf, /RE\[[BW]\+/);
  assert.ok(g.sgf.includes(`PB[${g.black.name}]`) && !g.black.name.includes('Kirpi'), 'listedeki ad');
  assert.match(g.file, /^tur1-masa1-.+\.sgf$/);
  assert.equal((await get('/api/teacher/games?match=yok', { token: teacher })).status, 404);
  // Öğrenci: yalnız kendi, bitmiş oyunu; aynı SGF.
  const mineSgf = await post('/api/sgf', { matchId }, { token: blackToken });
  assert.equal(mineSgf.status, 200, JSON.stringify(mineSgf.data));
  assert.equal(mineSgf.data.sgf, g.sgf);
  assert.equal(mineSgf.data.file, g.file);
  assert.equal((await post('/api/sgf', { matchId }, { token: otherToken })).status, 403, 'başkasının oyunu');
  const otherMatch = (await get('/api/me', { token: otherToken })).data.next.matchId;
  assert.equal((await post('/api/sgf', { matchId: otherMatch }, { token: otherToken })).status, 409, 'oyun sürerken indirilemez');
});

async function finishRound(roundNo) {
  const live = (await get('/api/teacher/live', { token: teacher })).data;
  for (const t of live.tables.filter(x => x.round === roundNo && x.summary?.phase !== 'finished')) {
    const winner = t.table % 2 ? 1 : 2;
    const r = await post(`/api/match/${t.matchId}/command`, { type: 'resolve', reason: 'referee', winner, note: 'Kurgusal deneme sonucu' }, { token: teacher });
    assert.equal(r.status, 200, `${t.matchId}: ${JSON.stringify(r.data)}`);
  }
  await sleep(300);
  const c = await post('/api/teacher/close', { round: roundNo }, { token: teacher });
  assert.equal(c.status, 200, JSON.stringify(c.data));
}

async function timeDealChecks(roundNo, base) {
  const day1 = istDay(base), day2 = istDay(base + 86400000);
  const seats = {};
  for (const st of students) {
    const tok = tokens.get(st.schoolNo);
    const me = (await get('/api/me', { token: tok })).data;
    if (me.next?.round === roundNo && me.next.table <= 2) seats[`${me.next.table}${me.next.color}`] = { tok, next: me.next };
  }
  const B = seats['1black'], W = seats['1white'];
  assert.ok(B && W && seats['2black'], 'masa 1 ve 2 oyuncuları');
  const id = B.next.matchId;
  assert.equal(B.next.timeDeal.canPropose, true);
  // Saatsiz tur: yayının ertesi gününden turun son gününe kadar her gün.
  const days = B.next.timeDeal.days;
  assert.equal(days[0], istDay(Date.now() + 86400000), JSON.stringify(days));
  assert.ok(days.includes(day1) && days.at(-1) === day2, JSON.stringify(days));
  const prop = (who, day, time) => post('/api/time-proposal', { matchId: id, day, time }, { token: who.tok });
  const resp = (who, accept) => post('/api/time-response', { matchId: id, accept }, { token: who.tok });
  assert.equal((await prop(B, day1, '17:30')).data.reason, 'OUT_OF_WINDOW');
  assert.equal((await prop(B, istDay(base + 5 * 86400000), '19:00')).status, 409, 'turun günü dışında');
  assert.equal((await post('/api/time-proposal', { matchId: id, day: day1, time: '19:34' }, { token: seats['2black'].tok })).status, 403, 'başkasının maçı');
  const p1 = await prop(B, day1, '19:34');
  assert.equal(p1.status, 200, JSON.stringify(p1.data));
  assert.equal(p1.data.card.next.timeDeal.mine.status, 'pending');
  assert.equal((await prop(B, day1, '19:40')).status, 409, 'ikinci teklif yok');
  const wv = (await get('/api/me', { token: W.tok })).data.next.timeDeal;
  assert.equal(wv.awaitingMe, true);
  assert.equal(wv.theirs.startsAt, istToMs(day1, '19:34'));
  assert.equal((await resp(B, true)).status, 409, 'kendi teklifini kabul edemez');
  assert.equal((await resp(W, false)).status, 200);
  const live1 = (await get('/api/teacher/live', { token: teacher })).data.tables.find(t => t.matchId === id);
  assert.equal(live1.deal.agreed, null);
  const p2 = await prop(W, day2, '20:45');
  assert.equal(p2.status, 200, JSON.stringify(p2.data));
  const ok = await resp(B, true);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const agreedAt = istToMs(day2, '20:45');
  assert.equal(ok.data.card.next.startsAt, agreedAt);
  assert.equal(ok.data.card.next.timeDeal.agreed.by, 'players');
  assert.equal((await prop(W, day2, '20:00')).status, 409, 'kilitli');
  assert.equal((await resp(W, true)).status, 409, 'kilitli');
  const view = (await get(`/api/match/${id}/view`, { token: W.tok })).data;
  assert.equal(view.scheduledAt, agreedAt, 'masa yeni saate kaydı');
  assert.match(view.slotLabel, /20\.45/);
  const live2 = (await get('/api/teacher/live', { token: teacher })).data.tables.find(t => t.matchId === id);
  assert.equal(live2.deal.agreed, 'players');
  assert.equal(live2.scheduledAt, agreedAt);
  // Öğretmen ataması: 2. masa, anlaşma olmadan.
  const id2 = seats['2black'].next.matchId;
  assert.equal((await post('/api/teacher/match-time', { matchId: id2, day: day1, time: '20:10' }, { token: seats['2black'].tok })).status, 403);
  const tm = await post('/api/teacher/match-time', { matchId: id2, day: day1, time: '20:10' }, { token: teacher });
  assert.equal(tm.status, 200, JSON.stringify(tm.data));
  const c2 = (await get('/api/me', { token: seats['2black'].tok })).data.next;
  assert.equal(c2.startsAt, istToMs(day1, '20:10'));
  assert.equal(c2.timeDeal.agreed.by, 'teacher');
  assert.equal(c2.timeDeal.canPropose, false);
}

await step('ikisi de gelmedi kararı ve kapanmış turda sonuç düzeltme; canlı liste tur durumunu bildirir', async () => {
  let live = (await get('/api/teacher/live', { token: teacher })).data;
  assert.equal(live.roundStatus, 'published');
  const open = live.tables.filter(x => x.round === 1 && x.summary?.phase !== 'finished');
  assert.ok(open.length >= 2);
  const [a, b] = open;
  const seat = async (t, color) => {
    for (const st of students) {
      const tok = tokens.get(st.schoolNo);
      const me = (await get('/api/me', { token: tok })).data;
      if (me.next?.matchId === t.matchId && me.next.color === color) return tok;
    }
    return null;
  };
  const aB = await seat(a, 'black'), aW = await seat(a, 'white'), bB = await seat(b, 'black'), bW = await seat(b, 'white');
  const bad = await post(`/api/match/${a.matchId}/command`, { type: 'resolve', reason: 'referee', winner: 0, note: 'x' }, { token: teacher });
  assert.equal(bad.status, 409);
  const r = await post(`/api/match/${a.matchId}/command`, { type: 'resolve', reason: 'forfeit', winner: 0, note: 'İkisi de gelmedi' }, { token: teacher });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await sleep(300);
  for (const tok of [aB, aW]) {
    const me = (await get('/api/me', { token: tok })).data;
    const h1 = me.history.find(x => x.round === 1);
    assert.equal(h1.result.bothLost, true);
    assert.equal(h1.result.won, false);
    assert.equal(me.points, 0);
    assert.equal(me.record.losses, 1);
  }
  live = (await get('/api/teacher/live', { token: teacher })).data;
  assert.equal(live.tables.find(x => x.matchId === a.matchId).summary.result.winner, null);
  await finishRound(1);
  live = (await get('/api/teacher/live', { token: teacher })).data;
  assert.equal(live.roundStatus, 'closed');
  // Kapanmış turda düzeltme: b masası "ikisi de kaybetti" olur, a masası Beyaz'a verilir.
  const pts = async tok => (await get('/api/me', { token: tok })).data.points;
  const bWinner = (await pts(bB)) === 1 ? bB : bW;
  assert.equal((await post('/api/teacher/result-correct', { matchId: b.matchId, winner: 'none', note: 'x' }, { token: bB })).status, 403);
  assert.equal((await post('/api/teacher/result-correct', { matchId: b.matchId, winner: 'none', note: '' }, { token: teacher })).status, 400);
  const c1 = await post('/api/teacher/result-correct', { matchId: b.matchId, winner: 'none', note: 'İkisi de gelmemişti' }, { token: teacher });
  assert.equal(c1.status, 200, JSON.stringify(c1.data));
  assert.equal(await pts(bWinner), 0);
  const c2 = await post('/api/teacher/result-correct', { matchId: a.matchId, winner: 'white', reason: 'forfeit', note: 'Beyaz gelmişti' }, { token: teacher });
  assert.equal(c2.status, 200, JSON.stringify(c2.data));
  await sleep(300);
  assert.equal(await pts(aW), 1);
  assert.equal(await pts(aB), 0);
  const view = (await get(`/api/match/${a.matchId}/view`, { token: aW })).data;
  assert.equal(view.result.winner, 'white');
  assert.equal(view.result.corrected, true);
  live = (await get('/api/teacher/live', { token: teacher })).data;
  assert.equal(live.tables.find(x => x.matchId === b.matchId).summary.result.winner, null);
  assert.equal((await post('/api/teacher/close', { round: 1 }, { token: teacher })).status, 409, 'kapanmış tur yeniden kapanmaz');
});

await step('turlar arası yeni kayıt: listedeki kaydolmamış öğrenci 2. tur için kaydolur, geçmiş tur saati alınmaz', async () => {
  const late = { name: 'Deneme Geç Kayıt', schoolNo: '0999', section: '7-A', pin: '4321' };
  const add = await post('/api/teacher/allowlist', { mode: 'add', entries: [{ schoolNo: late.schoolNo, schoolNoSealed: await seal(late.schoolNo, teacherPublic), name: await seal(late.name, teacherPublic), nameCheck: late.name }] }, { token: teacher });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  let view = (await get('/api/teacher/allowlist', { token: teacher })).data;
  assert.equal(view.lateCandidate, 2);
  assert.equal(view.lateRound, null);
  const closed = await post('/api/register', await regBody(late, { animal: 'Kirpi' }));
  assert.equal(closed.status, 403, 'yeni kayıt açılmadan kayıt kapalı');
  assert.equal((await post('/api/teacher/late-registration', { open: true }, { token: tokens.get(students[0].schoolNo) })).status, 403, 'yalnız öğretmen açar');
  const open = await post('/api/teacher/late-registration', { open: true }, { token: teacher });
  assert.equal(open.status, 200, JSON.stringify(open.data));
  assert.equal(open.data.lateRound, 2);
  const inf = (await get('/api/info')).data;
  assert.equal(inf.registrationOpen, true);
  assert.equal(inf.lateRound, 2);
  assert.equal(inf.stage.kind, 'betweenRounds');
  assert.equal(inf.stage.lateRegistration, true);
  assert.equal((await post('/api/register', await regBody({ name: 'Deneme Yok', schoolNo: '5556', section: '5-A', pin: '1234' }))).data.reason, 'NOT_ON_LIST', 'liste kuralı sürer');
  assert.equal((await post('/api/register', await regBody(students[1], { animal: 'Kirpi' }))).status, 409, 'kayıtlı öğrenci ikinci kez kaydolamaz');
  const r = await post('/api/register', await regBody(late, { animal: 'Kirpi', availability: { 1: { slots: [slotR1] }, 2: { slots: [slotR2] } } }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.card.points, 0);
  view = (await get('/api/teacher/allowlist', { token: teacher })).data;
  const row = view.entries.find(e => e.registered && e.lateRound === 2);
  assert.ok(row, 'listede geç kayıt işaretli');
  const ent = (await get('/api/teacher/entries', { token: teacher })).data.entries.find(e => e.id === row.entryId);
  assert.ok(!ent.availability[1]?.count, 'geçmiş turun saati alınmadı');
  assert.ok(!ent.availability[2]?.count, '2. turda önceden saat seçilmez: saat eşleşmeden sonra rakiple belirlenir');
  // Bu deneme 16 kişilik tabloyu korumak için geç kaydı pasifleştirir; kapat-aç da sınanır.
  assert.equal((await post('/api/teacher/verify', { entryId: row.entryId, active: false }, { token: teacher })).status, 200);
  assert.equal((await post('/api/teacher/late-registration', { open: false }, { token: teacher })).status, 200);
  assert.equal((await get('/api/info')).data.registrationOpen, false);
  assert.equal((await post('/api/teacher/late-registration', { open: true }, { token: teacher })).status, 200);
});

await step('2–5. turlar taslak → yayın → sonuç → kapanış (3. turda ortak saat teklifi)', async () => {
  for (let r = 2; r <= 5; r++) {
    let base = 0;
    if (r >= 3) {
      // Her tur 2 gün: öğretmen turdan sonra günleri açar, öğrenciler kartından 3 saat işaretler.
      // 3. tur: oyun aralığında (18.00) başlayan gerçek günler; ortak saat teklifi bu turda sınanır.
      base = r === 3 ? istToMs(istDay(Date.now() + 86400000 * 2), '18:00') : Date.now() + 86400000 * r;
      const s = await post('/api/teacher/slots', { round: r, startsAt: [base, base + 3600000, base + 7200000, base + 86400000] }, { token: teacher });
      assert.equal(s.status, 200);
      const ids = s.data.slots.map(x => x.id);
      // 2. turdan sonra öğrenciler önceden saat seçmez; eşleşmeden sonra rakiple saat belirlenir.
      const a = await post('/api/availability', { round: r, slots: [ids[0], ids[1], ids[2]], noneFit: false }, { token: tokens.get(students[0].schoolNo) });
      assert.equal(a.status, 400, JSON.stringify(a.data));
      assert.ok(!(await get('/api/info')).data.slots[r], 'öğrenciye saat seçimi gösterilmez');
    }
    const d = await post('/api/teacher/draft', {}, { token: teacher });
    assert.equal(d.status, 200, JSON.stringify(d.data));
    assert.equal(d.data.round.pairs.length, 8, `tur ${r}: ${JSON.stringify(d.data.round.reasons)}`);
    if (r === 2) {
      // 1. turda çoğu masa öğretmen kararıyla bitti, oyuncular "hazır" demedi: gelmeyen sayılırlar.
      // 1. masada iki oyuncu da hazır dedi ve oynadı: gelmeyen sayılmazlar.
      assert.equal(d.data.round.slotMode, false, '2. tur saatsiz eşleşir');
      assert.ok(d.data.round.pairs.every(p => p.slot && p.slotLabel), 'her masaya turun ilk saati yazılır');
      const away = d.data.round.absent;
      assert.ok(Array.isArray(away) && away.length >= 2 && away.length < 16, JSON.stringify(away));
      assert.ok(away.every(a => a.id && a.name), 'gelmeyenlerin adı öğretmen görünümünde');
      assert.ok(d.data.round.pairs.every(p => typeof p.blackAbsent === 'boolean' && typeof p.whiteAbsent === 'boolean'));
      const mixed = d.data.round.pairs.filter(p => p.blackAbsent !== p.whiteAbsent).length;
      assert.ok(mixed <= 16 - away.length, `gelenler gelmeyenlerle gereksiz eşleşti: ${mixed}`);
    }
    assert.equal((await post('/api/teacher/publish', { round: r, draftVersion: d.data.round.draftVersion }, { token: teacher })).status, 200);
    if (r === 2) {
      const inf = (await get('/api/info')).data;
      assert.equal(inf.registrationOpen, false, '2. tur yayınlanınca yeni kayıt kendiliğinden kapanır');
      assert.equal(inf.lateRound, null);
    }
    if (r === 3) {
      // 4 saat açıldı: 8 masa bu saatlere sırayla, eşit (2'şer) dağıtılır.
      const per = {};
      for (const p of d.data.round.pairs) per[p.slot] = (per[p.slot] || 0) + 1;
      assert.deepEqual(Object.values(per), [2, 2, 2, 2], JSON.stringify(per));
      await timeDealChecks(3, base);
    }
    await finishRound(r);
  }
  assert.equal((await post('/api/teacher/late-registration', { open: true }, { token: teacher })).status, 409, 'son turdan sonra yeni kayıt açılmaz');
});

await step('16 kişi, 5 tur: 40 maç, herkes 5 farklı rakip; nihai tablo sabit', async () => {
  const opp = new Map();
  let games = 0;
  for (const s of students) {
    const me = (await get('/api/me', { token: tokens.get(s.schoolNo) })).data;
    const set = new Set(me.history.filter(h => h.opponent).map(h => h.opponent));
    opp.set(s.schoolNo, set.size);
    games += me.history.filter(h => h.opponent).length;
    assert.equal(me.status, 'final');
    assert.ok(me.final.rank >= 1);
  }
  assert.equal(games / 2, 40);
  for (const n of opp.values()) assert.equal(n, 5);
});

await step('altıncı tur sunucuda reddedilir', async () => {
  const d = await post('/api/teacher/draft', {}, { token: teacher });
  assert.equal(d.status, 409);
  assert.equal(d.data.reason, 'TOURNAMENT_FINAL');
});

await step('CSV yalnız öğretmene; okul numarası ve şifre içermez', async () => {
  const csv = await get('/api/teacher/standings.csv', { token: teacher });
  assert.equal(csv.status, 200);
  assert.match(csv.data, /Sıra/);
  for (const s of students) { assert.ok(!csv.data.includes(s.name)); assert.ok(!csv.data.includes(`"${s.pin}"`)); }
  const opened = await revealText(csv.data, teacherPrivate);
  for (const s of students) { assert.ok(opened.includes(`"${s.name}"`), s.name); assert.ok(!opened.includes(`"${s.schoolNo}"`)); }
  assert.equal((await get('/api/teacher/standings.csv', { token: tokens.get('0100') })).status, 403);
});

await step('çıkış oturumu geçersiz kılar', async () => {
  const tok = tokens.get('0101');
  assert.equal((await post('/api/logout', {}, { token: tok })).status, 200);
  assert.equal((await get('/api/me', { token: tok })).status, 401);
});

for (const c of [bws, wws, sws]) try { c?.ws.close(); } catch { /* */ }
console.log(`\nToplam: ${passed + failed}  ✓ ${passed}  ✗ ${failed}`);
process.exit(failed ? 1 : 0);
