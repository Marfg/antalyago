/**
 * tests/tournament.test.js
 * Okul turnuvasının saf çekirdeği (core/tournament/). Brief v4'ün kabul
 * denemelerinden sunucusuz sınanabilenler. Tüm öğrenciler kurgusaldır.
 *   node tests/tournament.test.js
 */
import assert from 'node:assert/strict';
import { SECTIONS, createTournamentConfig } from '../core/tournament/config.js';
import { BLACK, WHITE, createBoard, tryMove, commitMove, areaScore, decideByScore, positionKey, pointOf, countingIssues } from '../core/tournament/rules.js';
import { createClock, startClock, chargeTurn } from '../core/tournament/clock.js';
import { createMatch, applyCommand, tick, publicView, rebuildBoard, resultRecord, nextAlarm, correctResult } from '../core/tournament/match.js';
import { maxWeightMatching } from '../core/tournament/matching.js';
import { pairRound, buildHistory, checkFeasibility, seededRandom, noShowPlayers } from '../core/tournament/pairing.js';
import { computeStandings, standingsCsv } from '../core/tournament/standings.js';
import { createTournament, draftRound, publishRound, recordResult, closeRound, currentStandings, previewCorrection, applyCorrection } from '../core/tournament/rounds.js';
import { validateRegistration, validateIdentity, createRegistry, registerEntry, assignNickname, changeAnimal, ANIMALS, rulesSummary, parseRoster, sameName, namesMatch, nameCheckForm, editDistance } from '../core/tournament/registration.js';
import { seal, open, isSealed, isPublicJwk, isWrappedKey, generateTeacherKeys, wrapPrivateKey, unwrapPrivateKey, revealDeep, revealText } from '../core/tournament/seal.js';
import { createChat, sendChat, teacherChat, chatHistory, muteChat, reportChat, systemMessage, clearChatOnFinish, disableChat } from '../core/tournament/chat.js';
import { ownershipOf, endgameHints, suggestDead, estimate } from '../core/tournament/countAssist.js';

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
  const ok = () => { console.log('  ✓', name); passed++; };
  const bad = e => { console.error('  ✗', name, '-', e.message); failed++; };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') pending.push(r.then(ok, bad)); else ok();
  } catch (e) { bad(e); }
}
const TEACHER_KEYS = await generateTeacherKeys();
const sealed = text => seal(text, TEACHER_KEYS.publicJwk);

const config = createTournamentConfig({ id: 'pilot' });
const MIN = 60 * 1000;
const T0 = Date.UTC(2027, 0, 12, 14, 0);   // 17.00 Türkiye

/** Kurgusal öğrenciler: her şubeden `per` kişi. */
function students(count, slots = ['s1']) {
  return Array.from({ length: count }, (_, i) => ({ id: `p${String(i + 1).padStart(2, '0')}`, section: SECTIONS[i % SECTIONS.length], slots }));
}

function newMatch(extra = {}) {
  return createMatch({ id: 'm1', round: 1, table: 12, blackId: 'pB', whiteId: 'pW', scheduledAt: T0, rules: config.rules, ...extra });
}
const B = { role: 'player', playerId: 'pB' };
const W = { role: 'player', playerId: 'pW' };
const TEACHER = { role: 'teacher' };
const SYSTEM = { role: 'system' };
function started() {
  const m = newMatch();
  applyCommand(m, { type: 'ready', actor: B }, T0);
  applyCommand(m, { type: 'ready', actor: W }, T0);
  return m;
}
const play = (m, actor, x, y, now, requestId) => applyCommand(m, { type: 'play', actor, x, y, expectedVersion: m.version, requestId }, now);
const pass = (m, actor, now) => applyCommand(m, { type: 'pass', actor, expectedVersion: m.version }, now);

/** Tam turnuva simülasyonu: tüm turlar ortak saatte, sonuçlar tohumlu. */
function simulate(players, seed = 'kura') {
  const t = createTournament(config);
  const rnd = seededRandom(seed);
  const ids = players.map(p => p.id);
  for (let r = 1; r <= config.rules.rounds; r++) {
    const d = draftRound(t, { participants: players, seed, now: r });
    assert.ok(d.ok, `taslak ${r}: ${d.reason}`);
    const pub = publishRound(t, r, d.round.draftVersion, { now: r });
    assert.ok(pub.ok);
    for (const m of pub.matches) {
      const winnerId = rnd() < 0.5 ? m.blackId : m.whiteId;
      assert.ok(recordResult(t, { matchId: m.id, round: r, version: 1, blackId: m.blackId, whiteId: m.whiteId, winnerId, reason: 'score', played: true }).ok);
    }
    assert.ok(closeRound(t, r, { now: r, playerIds: ids }).ok);
  }
  return t;
}

/* ── Ayar ve kayıt ── */
console.log('\nAyar ve kayıt');
test('şube seçenekleri tam 8 ve etkinlik ayarından geliyor', () => {
  assert.deepEqual([...config.sections], ['5-A', '5-B', '5-C', '6-A', '6-B', '7-A', '7-B', '8-A']);
});
test('9×9 dışı tahta ayarda ve maçta reddedilir', () => {
  assert.throws(() => createTournamentConfig({ id: 'x', rules: { boardSize: 13 } }), /BOARD_SIZE_FIXED_9/);
  assert.throws(() => createMatch({ id: 'm', blackId: 'a', whiteId: 'b', scheduledAt: 0, rules: { ...config.rules, boardSize: 19 } }), /BOARD_SIZE_FIXED_9/);
});
const regInput = async (extra = {}) => ({ name: await sealed('Ada Kaya'), schoolNo: '0457', schoolNoSealed: await sealed('0457'), section: '5-A', pin: '1234', pinRepeat: '1234', ...extra });
test('tarayıcıda: ad ve soyad gerekir, okul numarası metin olarak kalır (baştaki sıfır)', () => {
  assert.deepEqual(validateIdentity({ name: 'Ada', schoolNo: '0457' }).errors, ['NAME_REQUIRED']);
  assert.deepEqual(validateIdentity({ name: '  Ada   Kaya ', schoolNo: '0457' }).value, { name: 'Ada Kaya', schoolNo: '0457' });
  assert.deepEqual(validateIdentity({ name: 'Ada Kaya', schoolNo: '45a' }).errors, ['SCHOOL_NO_INVALID']);
});
test('sunucuda: düz ad ve düz okul numarası kabul edilmez, yalnız şifreli jeton', async () => {
  const plain = validateRegistration(await regInput({ name: 'Ada Kaya', schoolNoSealed: '0457' }), config);
  assert.deepEqual(plain.errors, ['NAME_REQUIRED', 'SCHOOL_NO_INVALID']);
  const ok = validateRegistration(await regInput({ pin: '0007', pinRepeat: '0007' }), config);
  assert.ok(ok.ok);
  assert.ok(isSealed(ok.value.name) && isSealed(ok.value.schoolNoSealed));
  assert.equal(ok.value.schoolNo, '0457');
  assert.equal(ok.value.pin, '0007');
});
test('liste dışı şube kayıtta reddedilir', async () => {
  const r = validateRegistration(await regInput({ section: '9-Z' }), config);
  assert.equal(r.ok, false);
  assert.ok(r.errors.includes('SECTION_INVALID'));
});
test('şifreler farklıysa açık mesaj', async () => {
  const r = validateRegistration(await regInput({ pinRepeat: '1243' }), config);
  assert.deepEqual(r.errors, ['PIN_MISMATCH']);
});
test('aynı numara (aynı arama özeti) ile iki kayıt: tek kart, ikinci başvuru mevcut kaydı değiştirmez', () => {
  const reg = createRegistry();
  const v = { name: 'agt1-ad-a', schoolNo: 'agt1-no-a', lookupKey: 'ozet-0457', section: '5-A' };
  const a = registerEntry(reg, v, { id: 'e1', nickname: 'Kızıl Kartal', now: 1 });
  const b = registerEntry(reg, { ...v, name: 'agt1-ad-b', schoolNo: 'agt1-no-b', section: '8-A' }, { id: 'e2', nickname: 'Mavi Turna', now: 2 });
  assert.ok(a.ok);
  assert.deepEqual(b, { ok: false, reason: 'ALREADY_REGISTERED' });
  assert.equal(reg.byId.size, 1);
  assert.equal(reg.bySchoolNo.get('ozet-0457').name, 'agt1-ad-a');
});

/* ── Ad şifreleme ── */
console.log('\nAd şifreleme');
test('jeton yalnız öğretmenin gizli anahtarıyla açılır; Türkçe harfler korunur', async () => {
  const t = await sealed('Çağrı Şükrü Öztürk');
  assert.ok(isSealed(t));
  assert.ok(!t.includes('Çağrı') && !t.includes('ztürk'));
  assert.equal(await open(t, TEACHER_KEYS.privateKey), 'Çağrı Şükrü Öztürk');
  const other = await generateTeacherKeys();
  await assert.rejects(open(t, other.privateKey), /CANNOT_OPEN/);
});
test('aynı ad her seferinde farklı jeton verir (eşleştirilemez)', async () => {
  assert.notEqual(await sealed('Ada Kaya'), await sealed('Ada Kaya'));
});
test('değiştirilmiş jeton açılmaz', async () => {
  const t = await sealed('Ada Kaya');
  const last = t.at(-2) === 'A' ? 'B' : 'A';
  await assert.rejects(open(t.slice(0, -2) + last + t.at(-1), TEACHER_KEYS.privateKey), /CANNOT_OPEN/);
});
test('gizli anahtar parolayla sarılır; yanlış parola açmaz, kısa parola reddedilir', async () => {
  const w = await wrapPrivateKey(TEACHER_KEYS.privateKey, 'uzun bir öğretmen parolası', 100_000);
  assert.ok(isWrappedKey(w));
  const k = await unwrapPrivateKey(w, 'uzun bir öğretmen parolası');
  assert.equal(await open(await sealed('Ada Kaya'), k), 'Ada Kaya');
  await assert.rejects(unwrapPrivateKey(w, 'yanlış bir parola 123'), /WRONG_PASSPHRASE/);
  await assert.rejects(wrapPrivateKey(TEACHER_KEYS.privateKey, 'kısa'), /PASSPHRASE_TOO_SHORT/);
});
test('açık anahtar denetimi gizli parçayı (d) ve bozuk biçimi reddeder', () => {
  assert.ok(isPublicJwk(TEACHER_KEYS.publicJwk));
  assert.ok(!isPublicJwk({ ...TEACHER_KEYS.publicJwk, d: 'x' }));
  assert.ok(!isPublicJwk({ ...TEACHER_KEYS.publicJwk, crv: 'P-384' }));
});
test('öğretmen yanıtındaki ve CSV metnindeki jetonlar çözülür, çözülemeyen ham kalmaz', async () => {
  const a = await sealed('Ada Kaya'), n = await sealed('0457');
  const foreign = await seal('Yabancı', (await generateTeacherKeys()).publicJwk);
  const out = await revealDeep({ entries: [{ name: a, schoolNo: n, section: '5-A', points: 2 }], note: `Eşleşemeyen: ${a}, ${foreign}` }, TEACHER_KEYS.privateKey);
  assert.deepEqual(out.entries[0], { name: 'Ada Kaya', schoolNo: '0457', section: '5-A', points: 2 });
  assert.equal(out.note, 'Eşleşemeyen: Ada Kaya, (çözülemedi)');
  assert.equal(await revealText(`"1","${a}","5-A"`, TEACHER_KEYS.privateKey), '"1","Ada Kaya","5-A"');
});
test('öğrenci listesi: Excel yapıştırma, noktalı virgül, başlık, hatalı ve tekrar eden satır', () => {
  const r = parseRoster('Ad Soyad\tOkul No\nAyşe Kaya\t0101\nMert;Yılmaz;102\n103 Zeynep Tunç\nAli\t104\n"Can Demir",105\nAyşe Kaya\t0101\nxx yy\n\n');
  assert.deepEqual(r.rows.map(x => [x.name, x.schoolNo]), [['Ayşe Kaya', '0101'], ['Mert Yılmaz', '102'], ['Zeynep Tunç', '103'], ['Can Demir', '105']]);
  assert.deepEqual(r.errors.map(e => [e.line, e.reason]), [[5, 'NO_NAME'], [7, 'DUPLICATE'], [8, 'NO_NUMBER']]);
  assert.equal(parseRoster('\uFEFFAd;Soyad;No\r\nİsmail;Işık;0042\r\n').rows[0].schoolNo, '0042', 'BOM ve CRLF, baştaki sıfır');
});
test('liste adı karşılaştırması büyük/küçük harf ve Türkçe İ/ı farkını yok sayar', () => {
  assert.ok(sameName('ayşe  KAYA', 'Ayşe Kaya'));
  assert.ok(sameName('İSMAİL IŞIK', 'ismail ışık'));
  assert.ok(!sameName('Ayşe Kaya', 'Ayşe Kara'));
});
test('kayıtta ad kontrolü: en çok 2 harf farkı, Türkçe harf ve sıra farkı sayılmaz', () => {
  assert.equal(nameCheckForm('  AYŞEGÜL  Şahin-Işık '), 'aysegul sahin isik');
  assert.equal(editDistance('kaya', 'kara'), 1);
  assert.ok(namesMatch('Aysegul Sahin', 'Ayşegül Şahin'), 'Türkçe harfsiz yazım');
  assert.ok(namesMatch('Ayşe Kya', 'Ayşe Kaya'), '1 harf eksik');
  assert.ok(namesMatch('Ayse Kayaa', 'Ayşe Kaya'), '1 harf fazla');
  assert.ok(namesMatch('Aüşe Kara', 'Ayşe Kaya'), '2 harf farklı');
  assert.ok(namesMatch('Kaya Ayşe', 'Ayşe Kaya'), 'soyad önce');
  assert.ok(!namesMatch('Aüşe Kora', 'Ayşe Kaya'), '3 harf fark');
  assert.ok(!namesMatch('Mert Yılmaz', 'Ayşe Kaya'));
  assert.ok(!namesMatch('', 'Ayşe Kaya'));
});
test('takma adlar benzersiz', () => {
  const used = new Set();
  for (let i = 0; i < 300; i++) used.add(assignNickname(used, `s${i}`));
  assert.equal(used.size, 300);
});
test('seçilen hayvanla takma ad: renk boştakilerden, 16 dolunca sayı eklenir', () => {
  assert.equal(ANIMALS.length, 16);
  assert.equal(new Set(ANIMALS).size, 16);
  const used = new Set();
  for (let i = 0; i < 18; i++) used.add(assignNickname(used, `t${i}`, 'Tilki'));
  assert.equal(used.size, 18);
  assert.ok([...used].every(n => n.split(' ')[1] === 'Tilki'));
  assert.equal([...used].filter(n => / 2$/.test(n)).length, 2, '17. ve 18. Tilki sayı alır');
  assert.ok(ANIMALS.includes(assignNickname(new Set(), 'x', 'Ejderha').split(' ')[1]), 'listede olmayan hayvan: rastgele');
});
test('hayvan değişince takma ad yenilenir, eski ad serbest kalır', () => {
  const reg = createRegistry();
  registerEntry(reg, { name: 'a', schoolNo: '1', section: '5-A' }, { id: 'p1', nickname: 'Mavi Tilki', now: 0 });
  assert.ok(changeAnimal(reg, 'p1', 'Penguen', 's').ok);
  const nick = reg.byId.get('p1').nickname;
  assert.match(nick, /^\S+ Penguen$/);
  assert.ok(reg.nicknames.has(nick) && !reg.nicknames.has('Mavi Tilki'));
  assert.equal(changeAnimal(reg, 'p1', 'Ejderha', 's').ok, false);
});
test('saat tercih sırası: ortak saatlerden ikisinin de üst sıradaki seçilir', () => {
  const players = [
    { id: 'a', section: '5-A', slots: ['s3', 's1', 's2'] },
    { id: 'b', section: '6-A', slots: ['s3', 's2', 's1'] },
  ];
  const r = pairRound({ round: 1, players, slotMode: true, seed: 1 });
  assert.equal(r.pairs[0].slot, 's3', 'ikisinin de 1. tercihi');
  const r2 = pairRound({ round: 1, players: [{ id: 'a', section: '5-A', slots: ['s1', 's2', 's3'] }, { id: 'b', section: '6-A', slots: ['s2', 's3', 's1'] }], slotMode: true, seed: 1 });
  assert.equal(r2.pairs[0].slot, 's2', 'sıra toplamı en küçük (2. + 1. tercih)');
});

test('gelmeyenler: "hazır" demeyen ve kazanansız hükmen masadaki oyuncular', () => {
  const ids = noShowPlayers([
    { blackId: 'a', whiteId: 'b', ready: { black: true, white: true }, result: { winnerId: 'a', reason: 'score' } },
    { blackId: 'c', whiteId: 'd', ready: { black: true, white: false }, result: { winnerId: 'c', reason: 'forfeit' } },
    { blackId: 'e', whiteId: 'f', ready: { black: false, white: false }, result: { winnerId: 'f', reason: 'timeout' } },
    { blackId: 'g', whiteId: 'h', ready: { black: true, white: true }, result: { winnerId: null, reason: 'forfeit' } },
    { blackId: 'i', whiteId: 'j', ready: null, result: null },
    // 1. tur: beyaz sayfayı açıp bekledi ama "hazır" kaydı yok; siyahın süresi bitti → beyaz gelmiş sayılır.
    { blackId: 'k', whiteId: 'l', ready: { black: false, white: false }, result: { winnerId: 'l', reason: 'timeout' } },
  ]);
  assert.deepEqual(ids.sort(), ['d', 'e', 'g', 'h', 'i', 'j', 'k']);
});

test('2. tur: önceki turda gelmeyenler önce kendi aralarında eşleşir; bay gelenlere', () => {
  const P = (id, k) => ({ id, section: SECTIONS[k % SECTIONS.length] });
  // Hepsi 0 puan: puan tek başına gelmeyenleri gelenlerden ayıramaz.
  const players = ['a', 'b', 'c', 'd', 'e', 'f'].map(P);
  for (let seed = 1; seed <= 20; seed++) {
    const without = pairRound({ round: 2, players, seed });
    const r = pairRound({ round: 2, players, seed, absent: ['a', 'b', 'c', 'd'] });
    assert.equal(r.pairs.length, 3);
    const away = new Set(['a', 'b', 'c', 'd']);
    for (const p of r.pairs) assert.equal(away.has(p.blackId), away.has(p.whiteId), `tohum ${seed}: karışık masa`);
    assert.deepEqual(r.absent.sort(), ['a', 'b', 'c', 'd']);
    assert.equal(without.pairs.length, 3);
  }
  // Tek sayıda gelmeyen: bay gelen birine verilir, bir gelmeyen gelenle eşleşir.
  const five = ['a', 'b', 'c', 'd', 'e'].map(P);
  for (let seed = 1; seed <= 20; seed++) {
    const r = pairRound({ round: 2, players: five, seed, absent: ['a', 'b', 'c'] });
    assert.ok(['d', 'e'].includes(r.bye), `tohum ${seed}: bay gelmeyene gitti (${r.bye})`);
    assert.equal(r.pairs.filter(p => ['a', 'b', 'c'].includes(p.blackId) && ['a', 'b', 'c'].includes(p.whiteId)).length, 1);
  }
  // Ortak saat kuralı esnemez: gelmeyenlerin ortak saati yoksa gelenlerle eşleşirler, kimse dışarıda kalmaz.
  const slotted = [
    { id: 'a', section: '5-A', slots: ['s1'] }, { id: 'b', section: '5-B', slots: ['s2'] },
    { id: 'c', section: '6-A', slots: ['s1'] }, { id: 'd', section: '6-B', slots: ['s2'] },
  ];
  const r = pairRound({ round: 2, players: slotted, slotMode: true, seed: 3, absent: ['a', 'b'] });
  assert.equal(r.pairs.length, 2);
  assert.deepEqual(r.unpaired, []);
});
test('saat tercih sırası eşleşmeyi de etkiler: ikisinin de 1. tercihi ortak olan çift öne geçer', () => {
  const players = [
    { id: 'a', section: '5-A', slots: ['x', 'y'] }, { id: 'b', section: '6-A', slots: ['x', 'y'] },
    { id: 'c', section: '7-A', slots: ['y', 'x'] }, { id: 'd', section: '8-A', slots: ['y', 'x'] },
  ];
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = pairRound({ round: 1, players, slotMode: true, seed });
    const key = r.pairs.map(p => [p.blackId, p.whiteId].sort().join('')).sort().join(',');
    assert.equal(key, 'ab,cd', `kura ${seed}`);
    assert.deepEqual(r.pairs.map(p => p.slot).sort(), ['x', 'y']);
  }
});
test('kural özeti komi ve bay açıklamasını içerir', () => {
  const s = rulesSummary(config).join(' ');
  assert.match(s, /3,5 puan komi/);
  assert.match(s, /Bay geçtiğinde 1 puan alırsın/);
});

/* ── Kurallar ── */
console.log('\nKurallar');
test('dolu nokta, intihar ve basit ko reddedilir', () => {
  const b = createBoard(9);
  const put = (c, x, y) => { b.grid[pointOf(9, x, y)] = c; };
  put(BLACK, 1, 0); put(BLACK, 0, 1); put(BLACK, 1, 2);
  put(WHITE, 2, 0); put(WHITE, 3, 1); put(WHITE, 2, 2); put(WHITE, 1, 1);
  b.history = new Set([positionKey(b.grid)]);
  assert.equal(tryMove(b, BLACK, 1, 1).reason, 'OCCUPIED');
  const take = tryMove(b, BLACK, 2, 1);
  assert.ok(take.ok);
  assert.equal(take.captured.length, 1);
  commitMove(b, take);
  assert.equal(tryMove(b, WHITE, 1, 1).reason, 'KO');
  const corner = createBoard(9);
  corner.grid[pointOf(9, 1, 0)] = BLACK; corner.grid[pointOf(9, 0, 1)] = BLACK;
  assert.equal(tryMove(corner, WHITE, 0, 0).reason, 'SUICIDE');
});
test('daha uzun döngü reddedilmez, tekrar olarak işaretlenir', () => {
  const b = createBoard(9);
  const future = Int8Array.from(b.grid); future[pointOf(9, 4, 4)] = BLACK;
  b.history.add(positionKey(future));
  const r = tryMove(b, BLACK, 4, 4);
  assert.ok(r.ok && r.repeated);
});
test('siyah 42, beyaz 39 alan puanı: beyaz 42,5 ile yarım puan kazanır', () => {
  const grid = new Int8Array(81).map((_, i) => (i < 42 ? BLACK : WHITE));
  const area = areaScore(grid, 9);
  assert.equal(area.black, 42); assert.equal(area.white, 39);
  const r = decideByScore(area.black, area.white, config.rules.komi);
  assert.equal(r.winner, WHITE); assert.equal(r.white, 42.5); assert.equal(r.margin, 0.5);
});
test('tarafsız noktalar sayılmaz, ölü taşlar kaldırılır', () => {
  const grid = new Int8Array(81).map((_, i) => (i % 9 < 4 ? BLACK : i % 9 > 4 ? WHITE : 0));
  assert.equal(areaScore(grid, 9).dame.length, 9);
  const dead = new Set([pointOf(9, 8, 8)]);
  const g2 = Int8Array.from(grid); g2[pointOf(9, 8, 8)] = BLACK; // beyaz alanda tek siyah taş
  assert.equal(areaScore(g2, 9, dead).white, 36);
});

/* ── Saat ── */
console.log('\nSaat');
test('20 dakika başlangıç, ilk hamle 12 saniye: 19:58 kalır', () => {
  const m = started();
  const r = play(m, B, 4, 4, T0 + 12000, 'req-1');
  assert.ok(r.ok);
  assert.equal(m.clock.remaining[BLACK], 20 * MIN - 12000 + 10000);
  assert.equal(m.clock.remaining[BLACK], 19 * MIN + 58000);
});
test('aynı istek tekrar gelirse süre artmaz ve hamle iki kez yazılmaz', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 12000, 'req-1');
  const again = applyCommand(m, { type: 'play', actor: B, x: 4, y: 4, expectedVersion: 2, requestId: 'req-1' }, T0 + 15000);
  assert.ok(again.duplicate);
  assert.equal(m.moves.length, 1);
  assert.equal(m.clock.remaining[BLACK], 19 * MIN + 58000);
});
test('reddedilen hamle ek süre getirmez, saat sırası değişmez', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 1000);
  const bad = play(m, W, 4, 4, T0 + 5000);
  assert.equal(bad.reason, 'OCCUPIED');
  assert.equal(m.clock.running, WHITE);
  assert.equal(m.clock.remaining[WHITE], 20 * MIN);
});
test('süre bittiyse hamle kabul edilmez, maç süreyle biter', () => {
  const m = started();
  const r = play(m, B, 4, 4, T0 + 20 * MIN + 1);
  assert.equal(r.reason, 'TIMEOUT');
  assert.equal(m.phase, 'finished');
  assert.equal(m.result.reason, 'timeout');
  assert.equal(m.result.winner, WHITE);
});
test('yalnız saat işleyen tarafa ait: chargeTurn sırası olmayanı reddeder', () => {
  const c = createClock(config.rules.clock); startClock(c, BLACK, 0);
  assert.equal(chargeTurn(c, WHITE, 1000).reason, 'NOT_RUNNING');
});

/* ── Maç ── */
console.log('\nMaç');
test('saat randevudan önce başlamaz, iki oyuncu hazır olsa bile', () => {
  const m = newMatch();
  applyCommand(m, { type: 'ready', actor: B }, T0 - 5 * MIN);
  applyCommand(m, { type: 'ready', actor: W }, T0 - 4 * MIN);
  tick(m, T0 - 1);
  assert.equal(m.phase, 'scheduled');
  tick(m, T0);
  assert.equal(m.phase, 'playing');
  assert.equal(m.clock.running, BLACK);
});
test('randevulu masada saat, kimse hazır demese de randevu saatinde başlar', () => {
  const m = newMatch();
  assert.equal(tick(m, T0).started, true);
  assert.equal(m.phase, 'playing');
  assert.equal(m.startedAt, T0);
  assert.equal(m.clock.running, BLACK);
});
test('randevusuz masa iki oyuncu hazır olmadan başlamaz', () => {
  const m = newMatch({ autoStart: false });
  applyCommand(m, { type: 'ready', actor: B }, T0);
  tick(m, T0 + MIN);
  assert.equal(m.phase, 'scheduled');
  applyCommand(m, { type: 'ready', actor: W }, T0 + 2 * MIN);
  assert.equal(m.phase, 'playing');
  assert.equal(m.startedAt, T0 + 2 * MIN);
});
test('gelmeyen oyuncu: 10 dakika sonra bir kez bildirilir, saati işlemeye devam eder', () => {
  const m = newMatch();
  applyCommand(m, { type: 'ready', actor: B }, T0);
  assert.equal(tick(m, T0 + 9 * MIN).noShow, null);
  assert.deepEqual(tick(m, T0 + 10 * MIN).noShow, ['white']);
  assert.equal(tick(m, T0 + 11 * MIN).noShow, null);
  assert.equal(m.phase, 'playing');
  assert.equal(m.result, null);
});
test('gelen oyuncu bildirilmez; hamle yapan gelmiş sayılır', () => {
  const m = newMatch();
  tick(m, T0);
  assert.ok(applyCommand(m, { type: 'play', actor: B, x: 4, y: 4, expectedVersion: m.version }, T0 + MIN).ok);
  assert.ok(applyCommand(m, { type: 'ready', actor: W }, T0 + 2 * MIN).ok);
  assert.equal(tick(m, T0 + 10 * MIN).noShow, null);
});
test('gelmeyen siyah süresi bitince süreden kaybeder', () => {
  const m = newMatch();
  applyCommand(m, { type: 'ready', actor: W }, T0);
  tick(m, T0);
  assert.ok(applyCommand(m, { type: 'timeout', actor: SYSTEM }, T0 + 20 * MIN).ok);
  assert.equal(m.phase, 'finished');
  assert.deepEqual([m.result.winner, m.result.reason], [WHITE, 'timeout']);
});
test('iki oyuncu da gelmezse süre sonucu verilmez: saat durur, öğretmen çağrılır', () => {
  const m = newMatch();
  tick(m, T0);
  const r = applyCommand(m, { type: 'timeout', actor: SYSTEM }, T0 + 20 * MIN);
  assert.ok(r.ok && r.paused);
  assert.equal(m.phase, 'playing');
  assert.equal(m.result, null);
  assert.ok(m.paused);
  assert.deepEqual(m.referee.reasons, ['NO_SHOW_BOTH']);
  assert.equal(applyCommand(m, { type: 'timeout', actor: SYSTEM }, T0 + 21 * MIN).reason, 'STALE_ALARM');
  assert.ok(applyCommand(m, { type: 'resolve', actor: TEACHER, winner: BLACK, reason: 'forfeit', note: 'iki taraf da gelmedi' }, T0 + 25 * MIN).ok);
});
test('aynı maç sürümüne gelen iki hamleden yalnız biri kabul edilir', () => {
  const m = started();
  const v = m.version;
  const a = applyCommand(m, { type: 'play', actor: B, x: 4, y: 4, expectedVersion: v }, T0 + 1000);
  const b = applyCommand(m, { type: 'play', actor: B, x: 3, y: 3, expectedVersion: v }, T0 + 1000);
  assert.ok(a.ok);
  assert.equal(b.reason, 'STALE_VERSION');
});
test('izleyici ve başka masanın oyuncusu hamle gönderemez', () => {
  const m = started();
  assert.equal(applyCommand(m, { type: 'play', actor: { role: 'spectator' }, x: 4, y: 4, expectedVersion: m.version }, T0).reason, 'FORBIDDEN');
  assert.equal(applyCommand(m, { type: 'play', actor: { role: 'player', playerId: 'baska' }, x: 4, y: 4, expectedVersion: m.version }, T0).reason, 'FORBIDDEN');
  assert.equal(applyCommand(m, { type: 'resolve', actor: B, winner: BLACK, reason: 'referee', note: 'x' }, T0).reason, 'FORBIDDEN');
  assert.equal(applyCommand(m, { type: 'timeout', actor: W }, T0).reason, 'FORBIDDEN');
});
test('sıra kimdeyse o oynar', () => {
  const m = started();
  assert.equal(play(m, W, 4, 4, T0).reason, 'NOT_YOUR_TURN');
});
test('iki pas → sayım; itiraz → hakem; sonuç kendiliğinden kesinleşmez', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 1000); play(m, W, 2, 2, T0 + 2000);
  pass(m, B, T0 + 3000); pass(m, W, T0 + 4000);
  assert.equal(m.phase, 'counting');
  assert.equal(m.clock.running, 0, 'sayımda saatler durur');
  applyCommand(m, { type: 'disputeScore', actor: W }, T0 + 60000);
  assert.equal(m.phase, 'review');
  assert.equal(m.result, null);
  assert.ok(m.referee.requested);
  tick(m, T0 + 3 * 60 * MIN);   // bağlantı kopsa da zaman geçse de
  assert.equal(m.result, null);
  const v = publicView(m, 'yayin-1', T0);
  assert.equal(v.grid.length, 81, 'hakem ve izleyici aynı 81 kesişimi görür');
});
test('sayımda oyuncu "oyuna devam" der: işaretler silinir, sıra son pas verenin rakibinde, saat işler', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 1000); play(m, W, 2, 2, T0 + 2000);
  pass(m, B, T0 + 3000); pass(m, W, T0 + 4000);
  applyCommand(m, { type: 'markDead', actor: B, x: 2, y: 2 }, T0 + 5000);
  applyCommand(m, { type: 'confirmScore', actor: B, deadVersion: 1 }, T0 + 6000);
  const r = applyCommand(m, { type: 'resumePlay', actor: W }, T0 + 7000);
  assert.ok(r.ok);
  assert.equal(m.phase, 'playing');
  assert.equal(m.counting, null);
  assert.equal(m.passes, 0);
  assert.equal(m.toPlay, BLACK, 'beyaz son pas verdi, sıra siyahta');
  assert.equal(m.clock.running, BLACK);
  assert.ok(play(m, B, 6, 6, T0 + 8000).ok);
  pass(m, W, T0 + 9000);
  assert.equal(m.phase, 'playing', 'tek pas yeniden sayıma götürmez');
  pass(m, B, T0 + 10000);
  assert.equal(m.phase, 'counting');
  assert.equal(applyCommand(m, { type: 'resumePlay', actor: { role: 'spectator' } }, T0 + 11000).reason, 'FORBIDDEN');
});
test('öğretmen hakem incelemesindeki masayı oyuna döndürür; oyuncu incelemeden döndüremez', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 1000);
  pass(m, W, T0 + 2000); pass(m, B, T0 + 3000);
  applyCommand(m, { type: 'disputeScore', actor: W }, T0 + 4000);
  assert.equal(m.phase, 'review');
  assert.equal(applyCommand(m, { type: 'resumePlay', actor: B }, T0 + 5000).reason, 'NOT_COUNTING');
  assert.equal(applyCommand(m, { type: 'resumeGame', actor: B, note: 'x' }, T0 + 5000).reason, 'FORBIDDEN');
  assert.ok(applyCommand(m, { type: 'resumeGame', actor: TEACHER, note: 'devam' }, T0 + 6000).ok);
  assert.equal(m.phase, 'playing');
  assert.equal(m.referee.requested, false);
  assert.equal(m.toPlay, WHITE, 'siyah son pas verdi, sıra beyazda');
  assert.equal(m.resumes.at(-1).why, 'RESUMED_TEACHER');
});
test('sayım ipucu: açık sınır ve tek nefesli grup bulunur, kapalı tahta tamam sayılır', () => {
  const size = 9;
  const g = new Int8Array(81);
  const put = (c, x, y) => { g[pointOf(size, x, y)] = c; };
  // Siyah sol, beyaz sağ duvar; 8. satırda (y=8) beyaz duvarda açık kapı yok, siyahta var.
  for (let y = 0; y < 9; y++) { put(WHITE, 5, y); if (y < 8) put(BLACK, 3, y); }
  let r = countingIssues(g, size);
  assert.equal(r.complete, false);
  assert.ok(r.open.length > 0, 'siyah duvardaki boşluktan iki bölge birleşir');
  put(BLACK, 3, 8);
  r = countingIssues(g, size);
  assert.deepEqual(r.open, Array.from({ length: 9 }, (_, y) => pointOf(size, 4, y)), 'aradaki sütun iki renge değen ortak boşluk (dame)');
  for (let y = 0; y < 9; y++) put(BLACK, 4, y);
  r = countingIssues(g, size);
  assert.equal(r.complete, true, 'sınırlar kapanınca ipucu kalmaz');
});
test('sayım ipucu: atarideki grup ve nefesi', () => {
  const size = 9;
  const g = new Int8Array(81);
  const put = (c, x, y) => { g[pointOf(size, x, y)] = c; };
  put(BLACK, 0, 0); put(WHITE, 1, 0);
  const r = countingIssues(g, size);
  const a = r.atari.find(x => x.color === BLACK);
  assert.ok(a);
  assert.equal(a.liberty, pointOf(size, 0, 1));
  const dead = new Set([pointOf(size, 0, 0)]);
  assert.ok(!countingIssues(g, size, dead).atari.some(x => x.color === BLACK), 'ölü işaretli grup atari sayılmaz');
});
test('ölü taş işaretleme sonrası iki taraf aynı sayımı onaylarsa sonuç', () => {
  const m = started();
  play(m, B, 2, 2, T0 + 1000); play(m, W, 6, 6, T0 + 2000);
  pass(m, B, T0 + 3000); pass(m, W, T0 + 4000);
  const mark = applyCommand(m, { type: 'markDead', actor: B, x: 6, y: 6 }, T0 + 5000);
  assert.ok(mark.ok);
  applyCommand(m, { type: 'confirmScore', actor: B, deadVersion: 1 }, T0 + 6000);
  assert.equal(m.phase, 'counting');
  applyCommand(m, { type: 'confirmScore', actor: W, deadVersion: 1 }, T0 + 7000);
  assert.equal(m.phase, 'finished');
  assert.equal(m.result.reason, 'score');
  assert.equal(m.result.winner, BLACK);
  assert.equal(m.result.score.black, 81);
  assert.equal(m.result.score.white, 3.5);
});
test('işaret değişince eski onay geçersiz', () => {
  const m = started();
  play(m, B, 2, 2, T0 + 1000); play(m, W, 6, 6, T0 + 2000);
  pass(m, B, T0 + 3000); pass(m, W, T0 + 4000);
  applyCommand(m, { type: 'confirmScore', actor: B, deadVersion: 0 }, T0 + 5000);
  applyCommand(m, { type: 'markDead', actor: W, x: 2, y: 2 }, T0 + 6000);
  assert.equal(applyCommand(m, { type: 'confirmScore', actor: W, deadVersion: 0 }, T0 + 7000).reason, 'STALE_COUNT');
});
test('terk ayrı nedenle kaydedilir, terk eden kaybeder', () => {
  const m = started();
  applyCommand(m, { type: 'resign', actor: W }, T0 + 1000);
  assert.equal(m.result.reason, 'resign');
  assert.equal(m.result.winner, BLACK);
  assert.equal(resultRecord(m).winnerId, 'pB');
});
test('hükmen sonuç yalnız öğretmenden, gerekçeyle; oynanmamış sayılır', () => {
  const m = newMatch();
  assert.equal(applyCommand(m, { type: 'resolve', actor: TEACHER, winner: BLACK, reason: 'forfeit' }, T0).reason, 'NOTE_REQUIRED');
  applyCommand(m, { type: 'resolve', actor: TEACHER, winner: BLACK, reason: 'forfeit', note: 'Beyaz gelmedi, okulda doğrulandı' }, T0 + 20 * MIN);
  assert.equal(resultRecord(m).played, false);
});
test('eski alarm yeni sıraya süre kaybı yazmaz; gerçek dolum maçı bitirir; bitmiş maça etkisiz', () => {
  const m = started();
  const firstAlarm = nextAlarm(m);
  assert.equal(firstAlarm, T0 + 20 * MIN);
  play(m, B, 4, 4, T0 + 60000);            // siyah oynadı, saat beyazda
  const stale = applyCommand(m, { type: 'timeout', actor: SYSTEM }, firstAlarm);
  assert.equal(stale.reason, 'STALE_ALARM');
  assert.equal(m.phase, 'playing');
  const real = nextAlarm(m);
  assert.ok(applyCommand(m, { type: 'timeout', actor: SYSTEM }, real).ok);
  assert.equal(m.result.reason, 'timeout');
  assert.equal(m.result.winner, BLACK);
  const late = applyCommand(m, { type: 'timeout', actor: SYSTEM }, real + 5000);
  assert.equal(late.reason, 'STALE_ALARM');
});
test('duraklatma saati durdurur, devam ettirme kaldığı yerden sürer', () => {
  const m = started();
  applyCommand(m, { type: 'pause', actor: TEACHER }, T0 + 60000);
  assert.equal(play(m, B, 4, 4, T0 + 120000).reason, 'PAUSED');
  applyCommand(m, { type: 'resume', actor: TEACHER }, T0 + 10 * MIN);
  play(m, B, 4, 4, T0 + 10 * MIN + 5000);
  assert.equal(m.clock.remaining[BLACK], 20 * MIN - 65000 + 10000);
});
test('tahta hamle geçmişinden yeniden kurulur', () => {
  const m = started();
  [[B, 2, 2], [W, 6, 6], [B, 2, 6], [W, 6, 2]].forEach(([a, x, y], i) => play(m, a, x, y, T0 + (i + 1) * 1000));
  pass(m, B, T0 + 9000);
  assert.equal(positionKey(rebuildBoard(m.moves).grid), positionKey(m.board.grid));
});
test('girişsiz yayında kimlik, ad, şube, randevu yok', () => {
  const m = started();
  play(m, B, 4, 4, T0 + 1000);
  const json = JSON.stringify(publicView(m, 'r4nd0m', T0 + 2000));
  for (const banned of ['pB', 'pW', 'blackId', 'whiteId', 'scheduledAt', 'players', 'chat', 'section']) assert.ok(!json.includes(banned), banned);
  assert.match(json, /"table":12/);
});

/* ── Sohbet ── */
console.log('\nSohbet');
test('mesajlar yalnız oyun ve sayımda kabul edilir; bitince olağan sohbet silinir', () => {
  const c = createChat();
  assert.equal(sendChat(c, { matchPhase: 'scheduled', color: BLACK, messageId: 'a', phraseId: 'hello', now: 0 }).reason, 'CHAT_CLOSED');
  assert.ok(sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'b', phraseId: 'hello', now: 0 }).ok);
  assert.equal(sendChat(c, { matchPhase: 'playing', color: WHITE, messageId: 'c', phraseId: 'countTogether', now: 0 }).reason, 'INVALID_PHRASE');
  assert.ok(sendChat(c, { matchPhase: 'counting', color: WHITE, messageId: 'd', phraseId: 'countTogether', now: 0 }).ok);
  assert.equal(sendChat(c, { matchPhase: 'finished', color: WHITE, messageId: 'e', phraseId: 'thanks', now: 9000 }).reason, 'CHAT_CLOSED');
  clearChatOnFinish(c);
  assert.equal(chatHistory(c, BLACK).length, 0);
});
test('izleyici ve başka masanın oyuncusu sohbeti okuyamaz, yazamaz', () => {
  const c = createChat();
  sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'a', phraseId: 'hello', now: 0 });
  assert.deepEqual(chatHistory(c, 0), []);
  assert.equal(sendChat(c, { matchPhase: 'playing', color: 0, messageId: 'x', phraseId: 'hello', now: 0 }).reason, 'FORBIDDEN');
});
test('mesaj ve hamle aynı anda: tek hamle, tek saat artışı; sohbet sürümü etkilemez', () => {
  const m = started();
  const c = createChat();
  const v = m.version;
  sendChat(c, { matchPhase: m.phase, color: BLACK, messageId: 'a', phraseId: 'goodGame', now: T0 + 2000 });
  assert.equal(m.version, v);
  play(m, B, 4, 4, T0 + 2000);
  assert.equal(m.moves.length, 1);
  assert.equal(m.clock.remaining[BLACK], 20 * MIN - 2000 + 10000);
});
test('çift mesaj, geçersiz ifade ve 3 saniye sınırı', () => {
  const c = createChat();
  sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'a', phraseId: 'hello', now: 0 });
  assert.ok(sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'a', phraseId: 'hello', now: 100 }).duplicate);
  assert.equal(sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'b', phraseId: '<script>', now: 5000 }).reason, 'INVALID_PHRASE');
  assert.equal(sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'c', phraseId: 'thanks', now: 2000 }).reason, 'RATE_LIMITED');
  assert.equal(chatHistory(c, BLACK).length, 1);
});
test('bildirim rakibe gösterilmez; sessize alma sistem duyurularını gizlemez', () => {
  const c = createChat();
  sendChat(c, { matchPhase: 'playing', color: WHITE, messageId: 'w1', phraseId: 'hello', now: 0 });
  assert.ok(reportChat(c, { color: BLACK, seq: 1, reason: 'rahatsız edici', now: 10, matchId: 'm1', players: { 1: 'pB', 2: 'pW' } }).ok);
  assert.ok(!JSON.stringify(chatHistory(c, WHITE)).includes('report'));
  muteChat(c, BLACK, true);
  systemMessage(c, 'refereeCalled', 20);
  const seen = chatHistory(c, BLACK);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].text, 'Hakem çağrıldı.');
  assert.equal(c.reports[0].reporterId, 'pB');
});
test('hakem çağrısı ve saat sessize almadan etkilenmez', () => {
  const m = started();
  const r = applyCommand(m, { type: 'callReferee', actor: B }, T0 + 1000);
  assert.ok(r.ok && m.referee.requested);
  assert.equal(m.clock.running, BLACK);
});
test('öğretmen masanın sohbetini kapatabilir; duraklamada mesaj yok', () => {
  const c = createChat();
  assert.equal(sendChat(c, { matchPhase: 'playing', paused: true, color: BLACK, messageId: 'p', phraseId: 'hello', now: 0 }).reason, 'PAUSED');
  disableChat(c);
  assert.equal(sendChat(c, { matchPhase: 'playing', color: BLACK, messageId: 'q', phraseId: 'hello', now: 0 }).reason, 'CHAT_DISABLED');
});

/* ── Eşleştirme ── */
console.log('\nEşleştirme');
test('ağırlıklı tam eşleştirme 400 rastgele grafikte kaba kuvvetle aynı', () => {
  const rnd = seededRandom(11);
  for (let t = 0; t < 400; t++) {
    const n = 2 + Math.floor(rnd() * 7), edges = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rnd() < 0.5) edges.push([i, j, Math.floor(rnd() * 15)]);
    if (!edges.length || edges.length > 16) continue;
    const mate = maxWeightMatching(edges, { maxCardinality: true });
    let card = 0, w = 0;
    for (const [i, j, wt] of edges) if (mate[i] === j) { card++; w += wt; }
    let best = [0, 0];
    const used = new Array(n).fill(false);
    (function rec(k, c, s) {
      if (k === edges.length) { if (c > best[0] || (c === best[0] && s > best[1])) best = [c, s]; return; }
      rec(k + 1, c, s);
      const [i, j, wt] = edges[k];
      if (!used[i] && !used[j]) { used[i] = used[j] = true; rec(k + 1, c + 1, s + wt); used[i] = used[j] = false; }
    })(0, 0, 0);
    assert.deepEqual([card, w], best);
  }
});
test('A 17 veya 18, B yalnız 17, C yalnız 18, D yalnız 17 → A–C 18.00, B–D 17.00', () => {
  const r = pairRound({ round: 1, slotMode: true, seed: 1, players: [
    { id: 'A', section: '5-A', slots: ['17', '18'] }, { id: 'B', section: '5-B', slots: ['17'] },
    { id: 'C', section: '5-C', slots: ['18'] }, { id: 'D', section: '6-A', slots: ['17'] }] });
  const key = p => [p.blackId, p.whiteId].sort().join('–');
  const got = Object.fromEntries(r.pairs.map(p => [key(p), p.slot]));
  assert.deepEqual(got, { 'A–C': '18', 'B–D': '17' });
  assert.deepEqual(r.unpaired, []);
});
test('ortak saat yok: ek saat talebi görünür, bay ya da puan yok', () => {
  const r = pairRound({ round: 1, slotMode: true, seed: 1, players: [
    { id: 'A', section: '5-A', slots: ['17'] }, { id: 'B', section: '5-B', slots: ['17'] }, { id: 'C', section: '5-C', slots: ['19'] }] });
  assert.equal(r.pairs.length, 1);
  assert.equal(r.bye, null);
  assert.deepEqual(r.unpaired, ['C']);
  assert.equal(r.reasons[0].code, 'NO_COMMON_SLOT');
});
test('tercih sırası eşitse birden çok ortak saatte daha az yoğun saat önerilir', () => {
  // A ve B diğerleriyle daha önce oynadı: yalnız birbirleriyle eşleşebilirler.
  const history = buildHistory(['C', 'D', 'E', 'F'].flatMap((o, i) => [
    { round: 1, blackId: 'A', whiteId: o }, { round: 1, blackId: o, whiteId: 'B' }]));
  const r = pairRound({ round: 2, slotMode: true, seed: 2, history, players: [
    { id: 'A', section: '5-A', slots: ['17', '18'] }, { id: 'B', section: '5-B', slots: ['18', '17'] },   // sıra toplamı eşit
    { id: 'C', section: '5-C', slots: ['17'] }, { id: 'D', section: '6-A', slots: ['17'] }, { id: 'E', section: '6-B', slots: ['17'] }, { id: 'F', section: '7-A', slots: ['17'] }] });
  const ab = r.pairs.find(p => [p.blackId, p.whiteId].sort().join('') === 'AB');
  assert.ok(ab, 'A ve B eşleşmeli');
  assert.equal(ab.slot, '18');
  assert.deepEqual(ab.alternatives, ['17']);
});
test('ilk turda mümkünse farklı şubeler', () => {
  const r = pairRound({ round: 1, slotMode: true, seed: 3, players: students(16) });
  const sec = new Map(students(16).map(p => [p.id, p.section]));
  assert.equal(r.pairs.filter(p => sec.get(p.blackId) === sec.get(p.whiteId)).length, 0);
});
test('aynı tohum aynı kura, farklı tohum farklı olabilir', () => {
  const a = pairRound({ round: 1, slotMode: true, seed: 'x', players: students(16) });
  const b = pairRound({ round: 1, slotMode: true, seed: 'x', players: students(16) });
  assert.deepEqual(a.pairs, b.pairs);
});
test('küçük havuz ön kontrolü nedeni gösterir', () => {
  assert.deepEqual(checkFeasibility(4, 5), { ok: false, reason: 'NOT_ENOUGH_OPPONENTS', need: 6 });
  assert.ok(checkFeasibility(6, 5).ok);
  assert.ok(checkFeasibility(5, 5).ok);
});
test('16 kişi, 5 tur: tur başına 8 masa, 40 maç, herkes 5 farklı rakip', () => {
  const t = simulate(students(16));
  const games = t.rounds.flatMap(r => r.matches);
  assert.equal(games.length, 40);
  t.rounds.forEach(r => { assert.equal(r.matches.length, 8); assert.equal(r.bye, null); });
  const opp = new Map();
  for (const g of games) {
    for (const [a, b] of [[g.blackId, g.whiteId], [g.whiteId, g.blackId]]) { if (!opp.has(a)) opp.set(a, new Set()); opp.get(a).add(b); }
  }
  assert.equal(opp.size, 16);
  for (const s of opp.values()) assert.equal(s.size, 5);
});
test('17 kişi, 5 tur: 40 maç ve 5 farklı bay', () => {
  const t = simulate(students(17), 'baska');
  assert.equal(t.rounds.flatMap(r => r.matches).length, 40);
  const byes = t.rounds.map(r => r.bye);
  assert.ok(byes.every(Boolean));
  assert.equal(new Set(byes).size, 5);
});
test('bay en düşük puanlı ve daha önce bay geçmemiş oyuncuya', () => {
  const players = students(5, []);
  const history = buildHistory([], [{ round: 1, playerId: 'p01' }]);
  const r = pairRound({ round: 2, players, points: { p01: 1, p02: 0, p03: 1, p04: 1, p05: 0 }, history, seed: 4 });
  assert.ok(['p02', 'p05'].includes(r.bye));
});
test('renk dengesi: daha çok siyah oynayan beyaz alır', () => {
  const history = buildHistory([{ round: 1, blackId: 'a', whiteId: 'x' }, { round: 2, blackId: 'a', whiteId: 'y' }, { round: 1, blackId: 'z', whiteId: 'b' }]);
  const r = pairRound({ round: 3, players: [{ id: 'a', section: '5-A' }, { id: 'b', section: '5-B' }], history, seed: 1 });
  assert.equal(r.pairs[0].whiteId, 'a');
});

/* ── Tur yönetimi ve sıralama ── */
console.log('\nTur yönetimi ve sıralama');
test('öğretmen iki kez yayınlar: aynı masalar döner, kopya oluşmaz', () => {
  const t = createTournament(config);
  const d = draftRound(t, { participants: students(8), seed: 1, now: 0 });
  const a = publishRound(t, 1, d.round.draftVersion, { now: 1 });
  const b = publishRound(t, 1, d.round.draftVersion, { now: 2 });
  assert.ok(b.duplicate);
  assert.deepEqual(a.matches, b.matches);
  assert.equal(t.rounds.length, 1);
  assert.equal(publishRound(t, 1, 99, { now: 3 }).reason, 'ALREADY_PUBLISHED');
  assert.ok(t.rulesLocked);
});
test('aynı sonuç ikinci kez gelirse puan bir kez yazılır', () => {
  const t = createTournament(config);
  const d = draftRound(t, { participants: students(2), seed: 1, now: 0 });
  const { matches } = publishRound(t, 1, d.round.draftVersion, { now: 1 });
  const m = matches[0];
  const rec = { matchId: m.id, round: 1, version: 7, blackId: m.blackId, whiteId: m.whiteId, winnerId: m.blackId, reason: 'score', played: true };
  recordResult(t, rec);
  assert.ok(recordResult(t, rec).duplicate);
  assert.equal(recordResult(t, { ...rec, version: 8, winnerId: m.whiteId }).reason, 'USE_CORRECTION');
  const st = currentStandings(t, [m.blackId, m.whiteId]);
  assert.equal(st.find(r => r.id === m.blackId).points, 1);
});
test('turu kapatmadan önce kesinleşmeyen masalar listelenir', () => {
  const t = createTournament(config);
  const d = draftRound(t, { participants: students(4), seed: 1, now: 0 });
  publishRound(t, 1, d.round.draftVersion, { now: 1 });
  const r = closeRound(t, 1, { now: 2 });
  assert.equal(r.reason, 'UNFINISHED');
  assert.equal(r.unfinished.length, 2);
  assert.equal(draftRound(t, { participants: students(4), seed: 1, now: 3 }).reason, 'PREVIOUS_ROUND_OPEN');
});
test('beşinci tur kapanınca tablo sabitlenir, altıncı tur reddedilir', () => {
  const players = students(16);
  const t = simulate(players);
  assert.equal(t.status, 'final');
  assert.ok(Object.isFrozen(t.finalStandings));
  assert.equal(draftRound(t, { participants: players, seed: 1, now: 9 }).reason, 'TOURNAMENT_FINAL');
});
test('hakem düzeltmesi önce önizlenir, gerekçe ister, eşleşmeleri değiştirmez', () => {
  const players = students(6);
  const t = createTournament(config);
  const ids = players.map(p => p.id);
  const d = draftRound(t, { participants: players, seed: 1, now: 0 });
  const { matches } = publishRound(t, 1, d.round.draftVersion, { now: 1 });
  matches.forEach(m => recordResult(t, { matchId: m.id, round: 1, version: 1, blackId: m.blackId, whiteId: m.whiteId, winnerId: m.blackId, reason: 'score', played: true }));
  closeRound(t, 1, { now: 2, playerIds: ids });
  const d2 = draftRound(t, { participants: players, seed: 1, now: 3 });
  publishRound(t, 2, d2.round.draftVersion, { now: 4 });
  const m = matches[0];
  const fix = { matchId: m.id, round: 1, version: 2, blackId: m.blackId, whiteId: m.whiteId, winnerId: m.whiteId, reason: 'referee', played: true };
  const preview = previewCorrection(t, fix, ids);
  assert.ok(preview.laterPublished);
  assert.ok(preview.changes.length >= 2);
  assert.equal(applyCorrection(t, fix, { now: 5 }).reason, 'NOTE_REQUIRED');
  const before = JSON.stringify(t.rounds[1].matches);
  assert.ok(applyCorrection(t, fix, { note: 'Sayım hatası, iki oyuncuyla kontrol edildi', now: 5 }).ok);
  assert.equal(JSON.stringify(t.rounds[1].matches), before);
  assert.equal(t.audit.at(-1).action, 'correctResult');
});
test('SOS, SODOS ve paylaşılan derece; bay rakip katkısı vermez', () => {
  const st = computeStandings(['a', 'b', 'c', 'd'], [
    { blackId: 'a', whiteId: 'b', winnerId: 'a', played: true },
    { blackId: 'c', whiteId: 'd', winnerId: 'c', played: true },
    { blackId: 'a', whiteId: 'c', winnerId: 'a', played: true },
  ], [{ playerId: 'd' }]);
  const row = id => st.find(r => r.id === id);
  assert.equal(row('a').points, 2);
  assert.equal(row('a').sos, 0 + 1);      // b:0, c:1
  assert.equal(row('a').sodos, 1);
  assert.equal(row('d').points, 1);
  assert.equal(row('d').sos, 1);          // yalnız c; bay katkı vermez
  const tie = computeStandings(['x', 'y'], [], []);
  assert.equal(tie[0].rank, 1); assert.equal(tie[1].rank, 1); assert.ok(tie[0].shared);
});
test('hükmen maç puan verir ama SOS/SODOS katkısı vermez', () => {
  const st = computeStandings(['a', 'b'], [{ blackId: 'a', whiteId: 'b', winnerId: 'a', played: false }]);
  assert.equal(st[0].points, 1); assert.equal(st[0].sos, 0); assert.equal(st[0].sodos, 0);
});
test('CSV şifre ve okul numarası içermez', () => {
  const csv = standingsCsv(computeStandings(['a'], []), () => ({ name: 'Ada Kaya', section: '5-A' }));
  assert.match(csv, /Ada Kaya/);
  assert.ok(!/numara|şifre|pin/i.test(csv));
});

/* ── Hakeme mesaj ── */
const { validateMessage, cleanNote, MSG_KINDS } = await import('../core/tournament/messages.js');
test('mesaj: hazır seçenek zorunlu; "Başka bir sorun" not ister; not temizlenir ve kısılır', () => {
  assert.equal(validateMessage({}).code, 'BAD_KIND');
  assert.equal(validateMessage({ kind: 'yok' }).code, 'BAD_KIND');
  assert.equal(validateMessage({ kind: 'other', note: '   ' }).code, 'NOTE_REQUIRED');
  const ok = validateMessage({ kind: 'no-show', note: '  rakibim\n\n yok\u202e ' });
  assert.deepEqual([ok.ok, ok.kind.text, ok.note], [true, 'Rakibim gelmedi', 'rakibim yok']);
  assert.equal(cleanNote('x'.repeat(500)).length, 200);
  assert.ok(MSG_KINDS.some(k => k.match) && MSG_KINDS.some(k => !k.match), 'maç içi ve maç dışı seçenekler');
});

/* ── Hakem çağrısı bildirimi (Web Push) ── */
const { encryptPayload, vapidHeader, vapidPublicKey, generateVapidJwk, cleanSubscription, isPushEndpoint, sendPush } = await import('../server/src/webpush.js');
const { makeSubscriber, verifyVapid } = await import('../server/test/push-receiver.mjs');
test('Web Push: içerik RFC 8291 ile şifrelenir, yalnız abonenin anahtarı açar', async () => {
  const sub = await makeSubscriber('https://web.push.apple.com/abc');
  const body = await encryptPayload(JSON.stringify({ title: '🔔 3. masa', body: 'Sayımda anlaşamadılar' }), sub.subscription.keys);
  assert.deepEqual(await sub.decrypt(body), { title: '🔔 3. masa', body: 'Sayımda anlaşamadılar' });
  const other = await makeSubscriber('https://web.push.apple.com/xyz');
  await assert.rejects(() => other.decrypt(body), 'başka cihaz açamaz');
});
test('Web Push: VAPID imzası doğrulanır; hedef kitle itme sunucusudur', async () => {
  const jwk = await generateVapidJwk();
  const claims = await verifyVapid(await vapidHeader('https://web.push.apple.com/abc', jwk, { now: 1_000_000 }));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.key, vapidPublicKey(jwk));
  assert.equal(claims.exp, 1000 + 12 * 3600);
});
test('Web Push: yalnız bilinen itme sunucularına abone olunur', async () => {
  const sub = (await makeSubscriber('https://web.push.apple.com/abc')).subscription;
  assert.ok(cleanSubscription(sub));
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  assert.equal(cleanSubscription({ ...sub, endpoint: 'https://kotu.example/push' }), null);
  assert.equal(cleanSubscription({ ...sub, endpoint: 'https://push.apple.com.kotu.example/x' }), null);
  assert.equal(cleanSubscription({ ...sub, endpoint: 'http://127.0.0.1:8797/p' }), null, 'yerel adres yalnız denemede');
  assert.ok(cleanSubscription({ ...sub, endpoint: 'http://127.0.0.1:8797/p' }, { allowLocal: true }));
  assert.equal(cleanSubscription({ ...sub, keys: { p256dh: 'AAAA', auth: sub.keys.auth } }), null);
});
test('Web Push: abonelik silinmişse (410) "gone" döner', async () => {
  const sub = (await makeSubscriber('https://web.push.apple.com/abc')).subscription;
  const r = await sendPush(sub, { title: 'x' }, await generateVapidJwk(), { fetchImpl: async () => ({ status: 410 }) });
  assert.deepEqual([r.ok, r.gone], [false, true]);
});

const TD = await import('../core/tournament/timeDeal.js');
test('2. tur saat teklifi: salı yayın, cuma/cumartesi 20.00 → çarşamba–cumartesi; maçtan 30 dk önce kapanır', () => {
  const fri = TD.istToMs('2027-01-01', '20:00'), sat = TD.istToMs('2027-01-02', '20:00');
  const published = TD.istToMs('2026-12-29', '15:00');
  assert.deepEqual(TD.dealDays([{ startsAt: fri }, { startsAt: sat }], published), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(TD.dealDays([{ startsAt: fri }], undefined), ['2027-01-01'], 'yayın yoksa yalnız açık günler');
  assert.equal(TD.dealClosesAt(fri), TD.istToMs('2027-01-01', '19:30'));
  const rules = createTournamentConfig({ id: 't' }).rules;
  const days = TD.dealDays([{ startsAt: fri }, { startsAt: sat }], published);
  const d = TD.emptyDeal();
  assert.ok(TD.propose(d, 'black', TD.istToMs('2026-12-30', '18:00'), { days, rules, now: published }).ok, 'çarşamba 18.00 teklif edilebilir');
  assert.equal(TD.propose(TD.emptyDeal(), 'black', TD.istToMs('2027-01-03', '19:00'), { days, rules, now: published }).code, 'BAD_DAY');
});
test('Ortak saat teklifi: tek hak, red sırası rakibe geçer, kabul kilitler', () => {
  const rules = createTournamentConfig({ id: 't' }).rules;
  const days = ['2026-12-24', '2026-12-25'];
  const now = TD.istToMs('2026-12-23', '10:00');
  const ctx = { days, rules, now };
  assert.equal(TD.istDay(TD.istToMs('2026-12-24', '23:30')), '2026-12-24');
  assert.equal(TD.istMinutes(TD.istToMs('2026-12-24', '19:34')), 19 * 60 + 34);
  assert.deepEqual(TD.allowedDays([{ startsAt: TD.istToMs('2026-12-25', '18:00') }, { startsAt: TD.istToMs('2026-12-24', '21:00') }]), days);
  const d = TD.emptyDeal();
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-26', '19:00'), ctx).code, 'BAD_DAY');
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '17:59'), ctx).code, 'OUT_OF_WINDOW');
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '21:01'), ctx).code, 'OUT_OF_WINDOW');
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '19:34') + 1000, ctx).code, 'BAD_TIME');
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '19:34'), { ...ctx, open: false }).code, 'CLOSED');
  assert.ok(TD.propose(d, 'black', TD.istToMs('2026-12-24', '19:34'), ctx).ok);
  assert.equal(TD.propose(d, 'white', TD.istToMs('2026-12-24', '20:00'), ctx).code, 'PENDING');
  assert.equal(TD.respond(d, 'black', true, ctx).code, 'OWN_PROPOSAL');
  assert.equal(TD.dealView(d, 'white', ctx).awaitingMe, true);
  assert.ok(TD.respond(d, 'white', false, ctx).ok);
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '20:00'), ctx).code, 'USED');
  assert.equal(TD.dealView(d, 'white', ctx).canPropose, true);
  assert.ok(TD.propose(d, 'white', TD.istToMs('2026-12-25', '20:45'), ctx).ok);
  const r = TD.respond(d, 'black', true, ctx);
  assert.ok(r.ok && r.accepted && r.startsAt === TD.istToMs('2026-12-25', '20:45'));
  assert.equal(d.agreed.startsAt, TD.istToMs('2026-12-25', '20:45'));
  assert.equal(TD.respond(d, 'white', true, ctx).code, 'LOCKED');
  assert.equal(TD.propose(d, 'white', TD.istToMs('2026-12-25', '20:00'), ctx).code, 'LOCKED');
  const v = TD.dealView(d, 'black', ctx);
  assert.equal(v.canPropose, false); assert.equal(v.agreed.by, 'players');
});
test('Ortak saat teklifi: saati geçen teklif düşer, 30 dk kuralı, öğretmen ataması', () => {
  const rules = createTournamentConfig({ id: 't' }).rules;
  const days = ['2026-12-24'];
  const d = TD.emptyDeal();
  const now = TD.istToMs('2026-12-24', '18:00');
  assert.equal(TD.propose(d, 'black', TD.istToMs('2026-12-24', '18:20'), { days, rules, now }).code, 'TOO_SOON');
  assert.ok(TD.propose(d, 'black', TD.istToMs('2026-12-24', '18:30'), { days, rules, now }).ok);
  const later = TD.istToMs('2026-12-24', '18:31');
  assert.equal(TD.respond(d, 'white', true, { now: later }).code, 'NO_PENDING');
  assert.equal(d.proposals[0].status, 'expired');
  TD.teacherSet(d, TD.istToMs('2026-12-24', '20:10'), later);
  assert.equal(TD.dealView(d, 'white', { now: later }).agreed.by, 'teacher');
});

const SG = await import('../core/tournament/sgf.js');
test('SGF: başlık, hamleler, pas, sonuç ve kaçış', () => {
  const rules = createTournamentConfig({ id: 't' }).rules;
  const sgf = SG.toSgf({
    moves: [{ color: 1, x: 2, y: 2 }, { color: 2, x: 6, y: 6 }, { color: 1, pass: true }, { color: 'white', x: 0, y: 8 }],
    result: { winner: 2, reason: 'score', score: { black: 38, white: 46.5, margin: 8.5 } },
    black: { name: 'Ayşe ]Yılmaz', section: '6-A' }, white: { name: 'Can Demir', section: '8-A' },
    rules, round: 1, table: 3, date: TD.istToMs('2026-12-24', '19:34'),
  });
  assert.ok(sgf.startsWith('(;GM[1]FF[4]CA[UTF-8]'));
  for (const p of ['SZ[9]', 'KM[3.5]', 'RU[Chinese]', 'RO[1]', 'DT[2026-12-24]', 'PB[Ayşe \\]Yılmaz]', 'BT[6-A]', 'PW[Can Demir]', 'TM[1200]', 'RE[W+8.5]']) assert.ok(sgf.includes(p), p);
  assert.ok(sgf.trim().endsWith(';B[cc];W[gg];B[];W[ai])'));
  assert.equal(SG.sgfResult({ winner: 1, reason: 'resign' }), 'B+R');
  assert.equal(SG.sgfResult({ winner: 'white', reason: 'timeout' }), 'W+T');
  assert.equal(SG.sgfResult({ winner: 1, reason: 'forfeit' }), 'B+F');
  assert.equal(SG.sgfResult({ winner: 2, reason: 'referee' }), 'W+');
  assert.equal(SG.sgfResult(null), null);
  assert.ok(!SG.toSgf({ rules, round: 1, table: 1 }).includes('RE['));
  assert.equal(SG.fileSlug('Şükrü Öğüt'), 'sukru-ogut');
});

test('ikisi de gelmedi: öğretmen "ikisi de kaybetti" der, kimse puan almaz', () => {
  const m = newMatch();
  tick(m, T0 + 1);
  assert.equal(applyCommand(m, { type: 'resolve', actor: TEACHER, winner: 0, reason: 'referee', note: 'x' }, T0 + 2).reason, 'INVALID_WINNER');
  assert.ok(applyCommand(m, { type: 'resolve', actor: TEACHER, winner: 0, reason: 'forfeit', note: 'İkisi de gelmedi' }, T0 + 3).ok);
  assert.equal(publicView(m, 'pub', T0 + 4).result.winner, null);
  const rec = resultRecord(m);
  assert.equal(rec.winnerId, null);
  assert.equal(rec.played, false);
  const table = computeStandings(['pB', 'pW', 'pX'], [rec]);
  const row = id => table.find(r => r.id === id);
  assert.equal(row('pB').points, 0); assert.equal(row('pB').losses, 1);
  assert.equal(row('pW').points, 0); assert.equal(row('pW').losses, 1);
  assert.equal(SG.sgfResult({ winner: 0, reason: 'forfeit' }), 'Void');
});

test('sonuç düzeltme: bitmiş maçta kazanan değişir, puan tablosu yeni kayıttan hesaplanır', () => {
  const t = createTournament(config);
  const ps = students(2);
  const ids = ps.map(p => p.id);
  draftRound(t, { participants: ps, seed: 1, now: 1 });
  const r1 = publishRound(t, 1, 1, { now: 2 });
  const mt = r1.matches[0];
  const m = createMatch({ id: mt.id, round: 1, table: mt.table, blackId: mt.blackId, whiteId: mt.whiteId, scheduledAt: T0, rules: config.rules });
  tick(m, T0 + 1);
  assert.equal(correctResult(m, { winner: 0, reason: 'forfeit', note: 'x' }, T0 + 2).reason, 'NOT_FINISHED');
  applyCommand(m, { type: 'resolve', actor: TEACHER, winner: 1, reason: 'forfeit', note: 'Siyah yanlışlıkla' }, T0 + 3);
  assert.ok(recordResult(t, resultRecord(m)).ok);
  closeRound(t, 1, { now: 4, playerIds: ids });
  assert.equal(currentStandings(t, ids).find(r => r.id === mt.blackId).points, 1);
  assert.equal(correctResult(m, { winner: 0, reason: 'forfeit' }, T0 + 5).reason, 'NOTE_REQUIRED');
  assert.equal(correctResult(m, { winner: 0, reason: 'referee', note: 'x' }, T0 + 5).reason, 'INVALID_REASON');
  const v0 = m.version;
  assert.ok(correctResult(m, { winner: 0, reason: 'forfeit', note: 'İkisi de gelmemişti' }, T0 + 6).ok);
  assert.ok(m.version > v0);
  assert.equal(m.result.corrected, true);
  assert.deepEqual(m.result.before, { winner: 1, reason: 'forfeit' });
  assert.equal(publicView(m, 'pub', T0 + 7).result.corrected, true);
  assert.ok(applyCorrection(t, resultRecord(m), { note: 'İkisi de gelmemişti', now: 8 }).ok);
  for (const id of ids) assert.equal(currentStandings(t, ids).find(r => r.id === id).points, 0);
  // Maç nesnesinden aynı sürümle gelen rapor ikinci kez yazmaz.
  assert.ok(recordResult(t, resultRecord(m)).duplicate);
});

/** Kurgusal oyun sonu: siyah duvar x=4, beyaz duvar x=5; her alanda bir ölü rakip taşı. `gap` alt sırada sınırı açar. */
function endgameMatch({ gap = false } = {}) {
  const m = started();
  const g = m.board.grid;
  for (let y = 0; y < 9; y++) {
    if (gap && y === 8) continue;
    g[pointOf(9, 4, y)] = BLACK;
    g[pointOf(9, 5, y)] = WHITE;
  }
  g[pointOf(9, 1, 1)] = WHITE;   // siyah alanında ölü beyaz
  g[pointOf(9, 7, 6)] = BLACK;   // beyaz alanında ölü siyah
  m.moves.push({ n: 1, color: BLACK, x: 4, y: 0, at: T0 });
  return m;
}

test('pas sonrası ipucu: kapalı sınırda yalnız ölü taş bilgisi, açık sınırda turuncu noktalar', () => {
  const closed = endgameMatch();
  closed.toPlay = BLACK;
  assert.ok(pass(closed, B, T0 + MIN).ok);
  assert.equal(closed.phase, 'playing');
  assert.equal(closed.endHint.by, BLACK);
  assert.deepEqual(closed.endHint.open, []);
  assert.deepEqual(closed.endHint.atari, []);
  assert.deepEqual(closed.endHint.dead, [pointOf(9, 1, 1), pointOf(9, 7, 6)]);
  const open = endgameMatch({ gap: true });
  open.toPlay = BLACK;
  assert.ok(pass(open, B, T0 + MIN).ok);
  assert.ok(open.endHint.open.length > 0, 'açık sınır gösterilir');
  // Hamle yapılınca ipucu kalkar.
  assert.ok(play(open, W, 4, 8, T0 + 2 * MIN).ok);
  assert.equal(open.endHint, null);
});

test('iki pas → sayım motoru ölü taşları önerir; oyuncular değiştirebilir, onayla biter', () => {
  const m = endgameMatch();
  m.toPlay = BLACK;
  assert.ok(pass(m, B, T0 + MIN).ok);
  assert.ok(pass(m, W, T0 + MIN + 1000).ok);
  assert.equal(m.phase, 'counting');
  assert.equal(m.endHint, null);
  assert.deepEqual([...m.counting.dead].sort((a, b) => a - b), [pointOf(9, 1, 1), pointOf(9, 7, 6)]);
  assert.equal(m.counting.suggested, 2);
  assert.equal(m.counting.ownership.length, 81);
  // Aynı konum her zaman aynı öneriyi verir (tohumlu motor).
  assert.deepEqual([...suggestDead(m.board.grid, 9, ownershipOf(m.board.grid, 9, m.toPlay))].sort((a, b) => a - b), [...m.counting.dead].sort((a, b) => a - b));
  const est = estimate(m.board.grid, 9, m.counting.dead, m.counting.ownership, config.rules.komi);
  // Siyah: 4 sütun alan + duvar = 45; beyaz: duvar + 3 sütun = 36 + 3,5 komi.
  assert.deepEqual({ winner: est.winner, margin: est.margin }, { winner: BLACK, margin: 5.5 });
  assert.ok(applyCommand(m, { type: 'confirmScore', actor: B, deadVersion: 0 }, T0 + 2 * MIN).ok);
  assert.ok(applyCommand(m, { type: 'confirmScore', actor: W, deadVersion: 0 }, T0 + 2 * MIN).ok);
  assert.equal(m.phase, 'finished');
  assert.equal(m.result.reason, 'score');
});

test('sayım motoru ücretsiz plan CPU sınırına sığar; erken pasta ölü önermez, bitmiş oyunda bulur', () => {
  const parse = rows => { const g = new Int8Array(81); rows.forEach((r, y) => [...r].forEach((c, x) => { g[y * 9 + x] = c === 'X' ? BLACK : c === 'O' ? WHITE : 0; })); return g; };
  const early = parse(['.........', '.........', '..X...O..', '.........', '.........', '.........', '..X...O..', '.........', '.........']);
  assert.equal(suggestDead(early, 9).size, 0);
  const done = parse(['..XO.OO.O', '.XXOOO.OO', 'XX.XO.OXO', '..XXOOOXX', '.X.XXXOX.', 'XXXXOOOXX', '.O.XO.O..', 'XX.XOOOO.', '..XXO....']);
  assert.deepEqual([...suggestDead(done, 9)], [pointOf(9, 1, 6)]);
  // Sunucu istek başına ~10 ms CPU ile çalışır: pas başına iş 2 ms'nin çok altında kalmalı.
  const t = performance.now();
  for (let i = 0; i < 50; i++) { const o = ownershipOf(done, 9); endgameHints(done, 9, o); estimate(done, 9, suggestDead(done, 9, o), o, 3.5); }
  assert.ok((performance.now() - t) / 50 < 2, 'pas başına 2 ms altı');
});

test('öğretmen masa sohbetine serbest yazıyla katılır; oyuncular "Öğretmen" iletisi görür, bildiremez', () => {
  const c = createChat();
  assert.equal(teacherChat(c, { matchPhase: 'playing', text: '   ', now: 1 }).reason, 'EMPTY');
  assert.equal(teacherChat(c, { matchPhase: 'finished', text: 'x', now: 1 }).reason, 'CHAT_CLOSED');
  disableChat(c);
  assert.ok(teacherChat(c, { matchPhase: 'playing', text: 'Sınırları\u0000 kapatın', now: 2 }).ok);
  assert.ok(sendChat(c, { matchPhase: 'playing', paused: false, color: BLACK, messageId: 'a', phraseId: 'hello', now: 3 }).reason === 'CHAT_DISABLED');
  const forBlack = chatHistory(c, BLACK);
  assert.equal(forBlack[0].text, 'Sınırları kapatın');
  assert.equal(forBlack[0].teacher, true);
  assert.equal(forBlack[0].mine, false);
  muteChat(c, BLACK, true);
  assert.equal(chatHistory(c, BLACK).length, 1, 'susturma öğretmeni gizlemez');
  assert.equal(chatHistory(c, 'teacher')[0].mine, true);
  assert.equal(reportChat(c, { color: BLACK, seq: 1, now: 4, matchId: 'm', players: { 1: 'a', 2: 'b' } }).reason, 'INVALID_REPORT');
  assert.equal(teacherChat(c, { matchPhase: 'playing', text: 'x'.repeat(300), now: 5 }).message.text.length, 200);
});

await Promise.all(pending);
console.log(`\nToplam: ${passed + failed}  ✓ ${passed}  ✗ ${failed}`);
if (failed) process.exit(1);
