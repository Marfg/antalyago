/**
 * views/tournament/app.js
 *
 * turnuva.html'in tüm ekranları. Telefon öncelikli: tek sütun, 48 px dokunma
 * alanı, ekran başına tek ana eylem. Sunucudan gelen her metin textContent
 * ile yazılır (takma ad, ad, etiket), HTML olarak değil.
 *
 * Ekranlar (adres #parçası):
 *   #            açılış: aşama kutusu · Turnuvaya kayıt ol · Oyuncu girişi · Maçları izle
 *   #kayit-1..3  kayıt sihirbazı          #giris   tekrar giriş
 *   #kart        katılımcı kartı          #mac-<id> maç
 *   #izle        canlı masalar            #izle-<publicId> masa izleme
 *   #ogretmen    öğretmen paneli (Kayıtlar · Tur · Canlı · Sonuçlar)
 *
 * Ad ve okul numarası öğrencinin tarayıcısında öğretmen anahtarıyla
 * şifrelenir (core/tournament/seal.js). Öğretmen paneli sunucudan gelen
 * jetonları kendi tarayıcısında çözer; sunucu adları hiç görmez.
 */
import { createClient, session, myName, ApiError } from '../../adapters/tournament/client.js?v=2026-12-21.17';
import { loadTeacherKey, saveTeacherKey, clearTeacherKey } from '../../adapters/tournament/keystore.js?v=2026-12-21.17';
import { seal, isSealed, generateTeacherKeys, wrapPrivateKey, unwrapPrivateKey, revealDeep, revealText, MIN_PASSPHRASE } from '../../core/tournament/seal.js?v=2026-12-21.17';
import { validateIdentity, parseRoster, sameName, ANIMALS } from '../../core/tournament/registration.js?v=2026-12-21.17';
import { renderBoard, coordName } from './board.js?v=2026-12-21.17';
import { avatar, animalPicker } from './avatar.js?v=2026-12-21.17';
import { rebuildBoard } from '../../core/tournament/match.js?v=2026-12-21.17';
import { MSG_KINDS, NOTE_MAX, REPLY_PRESETS, validateMessage } from '../../core/tournament/messages.js?v=2026-12-21.17';
import { istToMs, istDay } from '../../core/tournament/timeDeal.js?v=2026-12-21.17';

const api = createClient();
const root = document.getElementById('tn-app');

/* Öğretmenin çözülmüş anahtarı (yalnız bu tarayıcıda) ve jeton → ad önbelleği. */
let teacherKey = null;
const revealCache = new Map();
const reveal = v => (teacherKey ? revealDeep(v, teacherKey, revealCache) : Promise.resolve(v));
/** Öğretmen API'si: her yanıt, ekrana çıkmadan önce bu tarayıcıda çözülür. */
const T = new Proxy(api.teacher, {
  get: (target, k) => (typeof target[k] !== 'function' ? target[k] : async (...args) => {
    const r = await target[k](...args);
    return k === 'csv' ? (teacherKey ? revealText(r, teacherKey, revealCache) : r) : reveal(r);
  }),
});
async function teacherLogout() {
  stopAlertWatch();
  await clearTeacherKey();
  teacherKey = null; revealCache.clear();
  await api.logout();
  go('');
}
let disposers = [];
let info = null;

/* ── Küçük yardımcılar ── */

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const btn = (label, onclick, cls = 'tn-btn', extra = {}) => h('button', { type: 'button', class: cls, onclick, ...extra }, label);
const go = hash => { location.hash = hash; };
const screen = (...kids) => { fill(root, h('div', { class: 'tn-screen' }, ...kids)); window.scrollTo(0, 0); };
/** Parola kutusu + "Göster/Gizle": telefonda yazılanı kâğıtla karşılaştırmak için. */
const withReveal = input => {
  input.setAttribute('autocapitalize', 'none');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('spellcheck', 'false');
  const toggle = btn('Göster', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    input.classList.toggle('tn-shown', show);
    toggle.textContent = show ? 'Gizle' : 'Göster';
    toggle.setAttribute('aria-pressed', String(show));
    input.focus();
  }, 'tn-btn tn-small tn-ghost tn-reveal', { 'aria-pressed': 'false', 'aria-controls': input.id, 'aria-label': 'Parolayı göster' });
  return h('div', { class: 'tn-pwrow' }, input, toggle);
};
const errorBox = () => h('p', { class: 'tn-error', role: 'alert', 'aria-live': 'assertive' });
/** Sunucunun hamle ret kodları, çocuğun anlayacağı dille. */
const reasonText = {
  SUICIDE: 'Buraya oynayamazsın: taşının hiç nefesi kalmaz.',
  KO: 'Ko kuralı: bu taşı hemen geri alamazsın. Önce başka bir yere oyna.',
  OCCUPIED: 'Bu noktada zaten bir taş var.',
  NOT_YOUR_TURN: 'Sıra rakibinde. Onun hamlesini bekle.',
  NOT_PLAYING: 'Şu an hamle yapılamaz.',
  PAUSED: 'Öğretmen maçı duraklattı.',
  STALE_VERSION: 'Tahta yenilendi, hamleni bir daha dene.',
  STALE_COUNT: 'Sayım değişti. Tahtaya bakıp yeniden onayla.',
  TIMEOUT: 'Süren bitti.',
  NOT_COUNTING: 'Sayım şu an açık değil.',
  NO_STONE: 'Ölü işaretlemek için bir taşa dokun.',
};
const showError = (box, e) => {
  box.textContent = e instanceof ApiError
    ? (e.data?.messages?.join(' ') || e.data?.message || reasonText[e.data?.reason] || e.message)
    : 'Bir şeyler ters gitti. Bir daha deneyelim.';
};
const fmtClock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const colorTr = c => (c === 'black' ? 'Siyah' : 'Beyaz');
const turnTr = c => (c === 'black' ? "Sıra Siyah'ta." : "Sıra Beyaz'da.");
const num = n => String(n).replace('.', ',');
const scoreTr = sc => (sc ? ` · Siyah ${num(sc.black)} – Beyaz ${num(sc.white)}` : '');
const reasonTr = { score: 'sayımla', resign: 'terkle', timeout: 'süreyle', forfeit: 'hükmen', referee: 'hakem kararıyla' };
/** Öğretmen ve izleyici için sonuç: "Siyah kazandı (süreyle)" ya da "İkisi de kaybetti (hükmen)". */
const resultTr = r => (!r ? '' : `${r.winner ? `${colorTr(r.winner)} kazandı (${reasonTr[r.reason] || r.reason})` : 'İkisi de kaybetti (hükmen)'}${r.corrected ? ' · düzeltildi' : ''}`);
const otherColor = c => (c === 'black' ? 'white' : 'black');
/** Oyuncunun kendi gözünden sonuç: renk yerine "kazandın / kaybettin". */
function myResultTr(v, me) {
  const r = v.result;
  if (!r.winner) return 'İkiniz de kaybettiniz (hükmen): ikiniz de maça gelmediniz.';
  const absent = v.ready && !v.ready[otherColor(me)] && !v.moves.some(m => m.color === otherColor(me));
  if (r.winner === me) {
    return absent && (r.reason === 'timeout' || r.reason === 'forfeit' || r.reason === 'referee')
      ? `🎉 Kazandın! Rakibin maça gelmedi (${reasonTr[r.reason] || r.reason}). Bu galibiyet sana 1 puan kazandırdı.`
      : `🎉 Kazandın! (${colorTr(me)} oynadın · ${reasonTr[r.reason] || r.reason})${scoreTr(r.score)}. Bu galibiyet sana 1 puan kazandırdı.`;
  }
  return `Bu oyunu kaybettin (${colorTr(me)} oynadın · ${reasonTr[r.reason] || r.reason})${scoreTr(r.score)}. Sonraki turda yeni bir rakiple oynayacaksın.`;
}
const helpTr = r => ({ NO_SHOW_BOTH: 'iki oyuncu da gelmedi, saat durdu', REPETITION: 'tekrar eden konum' }[r]
  || (r.startsWith('DISPUTE_') ? `${colorTr(r.slice(8).toLowerCase())} sayıma itiraz etti`
    : r.startsWith('HELP_') ? `${colorTr(r.slice(5).toLowerCase())} hakem çağırdı` : r));
const phaseTr = { scheduled: 'Bekliyor', playing: 'Oynanıyor', counting: 'Sayımda', review: 'Hakem bekliyor', finished: 'Bitti' };

const tz = { timeZone: 'Europe/Istanbul' };
const dayKey = ms => new Intl.DateTimeFormat('tr-TR', { ...tz, weekday: 'long' }).format(ms);
const timeKey = ms => new Intl.DateTimeFormat('tr-TR', { ...tz, hour: '2-digit', minute: '2-digit' }).format(ms).replace(':', '.');
const dateLabel = ms => new Intl.DateTimeFormat('tr-TR', { ...tz, weekday: 'long', day: 'numeric', month: 'long' }).format(ms);

function confirmDialog(text, yes = 'Evet', no = 'Vazgeç') {
  return new Promise(resolve => {
    const d = h('dialog', { class: 'tn-dialog' },
      h('p', { text }),
      h('div', { class: 'tn-row' },
        btn(no, () => { d.close(); resolve(false); }, 'tn-btn tn-ghost'),
        btn(yes, () => { d.close(); resolve(true); }, 'tn-btn tn-danger')));
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  });
}

/* ── Hakeme mesaj (öğrenci) ──
   Hazır sorun seçeneği + isteğe bağlı kısa not. Maç içinden yazılırsa masa ve
   tur eklenir ve hakem de çağrılır. Öğretmenin yanıtı kartta ve maç ekranında görünür. */
function messageDialog({ matchId = null, kind: preset = null, title = null } = {}) {
  return new Promise(resolve => {
    const kinds = MSG_KINDS.filter(k => (matchId && !title) || !k.match);
    let kind = preset;
    const err = h('p', { class: 'tn-error', role: 'alert' });
    const chips = h('div', { class: 'tn-kinds', role: 'radiogroup', 'aria-label': 'Sorun ne?' });
    const paint = () => fill(chips, ...kinds.map(k => h('button', {
      type: 'button', class: `tn-chip${kind === k.id ? ' on' : ''}`, role: 'radio', 'aria-checked': String(kind === k.id),
      onclick: () => { kind = k.id; err.textContent = ''; paint(); },
    }, k.text)));
    paint();
    const note = h('textarea', { class: 'tn-input tn-note-input', maxlength: String(NOTE_MAX), rows: '3', 'aria-label': 'Kısa not',
      placeholder: 'İstersen kısaca anlat (en çok 200 harf).' });
    const send = btn('Gönder', async () => {
      const v = validateMessage({ kind, note: note.value });
      if (!v.ok) { err.textContent = v.message; return; }
      send.disabled = true;
      try {
        await api.sendMessage(kind, v.note, matchId);
        d.close(); resolve(true);
      } catch (e) { err.textContent = e.message; send.disabled = false; }
    }, 'tn-btn tn-primary');
    const d = h('dialog', { class: 'tn-dialog tn-msgdialog' },
      h('h2', { text: title || (matchId ? 'Hakeme yaz' : 'Öğretmenine yaz') }),
      h('p', { class: 'tn-note', text: 'Sorun ne? Birine dokun.' }), chips, note, err,
      h('div', { class: 'tn-row' }, btn('Vazgeç', () => { d.close(); resolve(false); }, 'tn-btn tn-ghost'), send));
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  });
}
/** Mesaj dizisi: öğrencinin mesajları ve öğretmenin yanıtları. */
function messageThread(thread, { mineLabel = 'Sen', teacherLabel = 'Öğretmen' } = {}) {
  return h('ol', { class: 'tn-msgs tn-thread' }, thread.map(m => h('li', { class: m.from === 'teacher' ? 'tn-theirs' : 'tn-mine' },
    h('span', { class: 'tn-who', text: m.from === 'teacher' ? teacherLabel : mineLabel }),
    h('span', { text: m.from === 'teacher' ? m.text : `${m.table ? `${m.table}. masa · ` : ''}${m.kindText}${m.note ? `: ${m.note}` : ''}` }),
    h('time', { text: `${dayKey(m.at)} ${timeKey(m.at)}` }))));
}

/** Öğretmen bir öğrenciye mesaj başlatır (Kayıtlar listesinden ya da maç ekranındaki oyuncu kartından). Öğrenci kartında ve maç ekranında görür. */
function teacherMessageDialog(playerId, who) {
  return new Promise(resolve => {
    const err = h('p', { class: 'tn-error', role: 'alert' });
    const text = h('textarea', { class: 'tn-input tn-note-input', maxlength: String(NOTE_MAX), rows: '3', 'aria-label': 'Mesaj', placeholder: 'Kısa mesaj yaz (en çok 200 harf).' });
    const send = btn('Gönder', async () => {
      if (!text.value.trim()) { err.textContent = 'Mesaj boş olamaz.'; return; }
      send.disabled = true;
      try { await T.reply(playerId, text.value.trim()); d.close(); resolve(true); }
      catch (e) { err.textContent = e.message; send.disabled = false; }
    }, 'tn-btn tn-primary');
    const d = h('dialog', { class: 'tn-dialog tn-msgdialog' },
      h('h2', { text: `${who} adlı öğrenciye mesaj` }),
      h('p', { class: 'tn-note', text: 'Yalnız bu öğrenci görür: maç ekranında ve oyuncu kartında. Hazır yanıtlardan birine dokunabilir ya da yazabilirsiniz.' }),
      h('div', { class: 'tn-phrases' }, REPLY_PRESETS.map(p => btn(p, () => { text.value = p; text.focus(); }, 'tn-chip'))),
      text, err,
      h('div', { class: 'tn-row' }, btn('Vazgeç', () => { d.close(); resolve(false); }, 'tn-btn tn-ghost'), send));
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  });
}

/**
 * İlk pastan sonra oyun sonu rehberi. Pas veren beklediğini, sırası gelen
 * neyi kontrol edeceğini görür. Turuncu noktalar tahtada da işaretlidir.
 */
function endHintCard(v, me) {
  const e = v.endHint;
  const pts = list => list.map(p => coordName(p.x, p.y)).join(', ');
  const mine = e.by === me;
  const steps = [];
  if (e.open.length) steps.push(`Sınır açık: turuncu noktalar (${pts(e.open)}) iki renge de değiyor. Buralara taş koyup sınırı kapatın; açık kalan boşluk kimsenin alanına yazılmaz.`);
  for (const a of e.atari) steps.push(`${colorTr(a.color)} ${pts(a.stones)} taş${a.stones.length > 1 ? 'larının' : 'ının'} tek nefesi kaldı (${coordName(a.liberty.x, a.liberty.y)}). Alınabilir ya da kurtarılabilir: önce bunu çözün.`);
  steps.push(e.dead
    ? `Rakip alanında yaşayamayacak taşlar var gibi görünüyor (${e.dead} taş). Onları almak için oynamanız gerekmez: sayımda motor ölü olarak önerir, siz onaylarsınız.`
    : 'Rakip alanına girip yaşayabilecek bir yer kalmadıysa oyun bitmiştir.');
  const done = !e.open.length && !e.atari.length;
  return h('section', { class: `tn-card ${done ? 'tn-notice' : 'tn-warn tn-hints'} tn-endhint`, role: 'status' },
    h('b', { text: mine ? 'Pas verdin. Sıra rakibinde.' : 'Rakibin pas verdi: oyunun bittiğini düşünüyor.' }),
    h('p', { text: mine ? 'Rakibin de pas verirse sayım başlar; hamle yaparsa oyun sürer. Bu arada tahtayı birlikte kontrol edin:' : 'Sen de pas vermeden önce kontrol et:' }),
    h('ol', { class: 'tn-steps' }, steps.map(s => h('li', { text: s }))),
    h('p', { class: 'tn-note', text: done
      ? (mine ? 'Sınırlar kapalı görünüyor.' : 'Sınırlar kapalı görünüyor. Sen de pas verirsen sayım başlar.')
      : (mine ? 'Rakibin bu noktaları kapatabilir; sıra sana gelince sen de kapatabilirsin.' : 'Önce işaretli noktaları kapat, sonra pas ver. Kapattıktan sonra rakibin de pas verirse sayım başlar.') }));
}

/** Öğretmenin masa sohbetine tek dokunuşla yazabileceği iletiler. */
const TEACHER_CHAT_PRESETS = [
  'Merhaba, ben hakeminizim. Sizi izliyorum.',
  'Sınırları kapatın, sonra ikiniz de pas verin.',
  'Ölü taşları işaretleyip sayımı onaylayın.',
  'Saati durdurdum, bekleyin.',
  'Oyuna devam edin.',
];

/* ── Yönlendirme ── */

async function route() {
  disposers.forEach(f => f()); disposers = [];
  const hash = decodeURIComponent(location.hash.slice(1));
  try {
    if (!info) info = await api.info();
  } catch (e) {
    screen(h('h1', { text: 'Okul turnuvası' }), h('p', { class: 'tn-error', text: e.message }));
    return;
  }
  if (hash === '' ) return home();
  if (/^kayit-[123]$/.test(hash)) return registerStep(Number(hash.slice(6)));
  if (hash === 'giris') return login();
  if (hash === 'kart') return card();
  if (hash.startsWith('mac-')) return match(hash.slice(4));
  if (hash === 'izle') return watchList();
  if (hash.startsWith('izle-')) return watch(hash.slice(5));
  if (session.read()?.role === 'teacher') startAlertWatch();
  if (hash.startsWith('ogretmen')) return teacher(hash.split('/')[1] || 'kayitlar');
  return home();
}

/* ── Hakem çağrısı uyarısı (öğretmen) ──
   Panel açıkken 10 saniyede bir yeni çağrılara bakılır: ses, kırmızı şerit ve
   (izin verildiyse) masaüstü bildirimi. Telefon kilitliyken Web Push ayrıca gelir. */
const ALERT_SEEN = 'antalyago-turnuva-hakem-son';
let alertTimer = null, audioCtx = null, alertPrimed = false, lastUnread = 0;
const alertBar = h('div', { class: 'tn-alertbar', role: 'alert', hidden: true });
document.body.append(alertBar);
addEventListener('pointerdown', () => { try { audioCtx ||= new AudioContext(); audioCtx.resume?.(); } catch { /* ses yok */ } }, { capture: true });
function beep() {
  try {
    audioCtx ||= new AudioContext();
    const t0 = audioCtx.currentTime;
    for (let k = 0; k < 3; k++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = k === 1 ? 988 : 784; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, t0 + k * 0.28); g.gain.exponentialRampToValueAtTime(0.35, t0 + k * 0.28 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + k * 0.28 + 0.24);
      o.start(t0 + k * 0.28); o.stop(t0 + k * 0.28 + 0.26);
    }
  } catch { /* tarayıcı sesi engelledi: şerit yine görünür */ }
}
function showAlerts(list, open, unread = 0) {
  if (!open.length && !unread) { alertBar.hidden = true; return; }
  const latest = list.filter(a => open.some(o => o.matchId === a.matchId)).slice(-3).reverse();
  fill(alertBar,
    open.length ? h('b', { text: `🔔 Hakem çağrısı: ${open.map(o => `${o.table}. masa`).join(', ')}` }) : null,
    ...latest.map(a => h('a', { href: `#mac-${a.matchId}`, text: `${a.table}. masa: ${a.text} →` })),
    unread ? h('a', { href: '#ogretmen/mesajlar', text: `✉️ ${unread} okunmamış mesaj →` }) : null,
    btn('Tamam', () => { alertBar.hidden = true; }, 'tn-btn tn-small'));
  alertBar.hidden = false;
}
async function checkAlerts() {
  if (session.read()?.role !== 'teacher') return stopAlertWatch();
  let d;
  try { d = await api.teacher.alerts(); } catch (e) { if (e.status === 401) stopAlertWatch(); return; }
  const last = Number(localStorage.getItem(ALERT_SEEN) || 0);
  const fresh = d.alerts.filter(a => a.at > last);
  const primed = alertPrimed; alertPrimed = true;
  const unread = d.unreadMessages || 0;
  const newMsg = unread > lastUnread;
  lastUnread = unread;
  if (newMsg) {
    if (primed && !fresh.length) beep();
    if (!location.hash.startsWith('#ogretmen/mesajlar')) alertBar.hidden = false;
    else teacherMessagesRefresh?.();
  }
  if (fresh.length) {
    localStorage.setItem(ALERT_SEEN, String(fresh.at(-1).at));
    if (primed) {        // panel açılırken bekleyen eski çağrılar için ses çalmaz, şerit yine çıkar
      beep();
      const a = fresh.at(-1);
      if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try { new Notification(`🔔 ${a.table}. masa · ${a.round}. tur`, { body: a.text, tag: `masa-${a.table}` }); } catch { /* telefon: yalnız SW */ }
      }
    }
    alertBar.hidden = false;
  }
  if (fresh.length || !alertBar.hidden) showAlerts(d.alerts, d.open, location.hash.startsWith('#ogretmen/mesajlar') ? 0 : unread);
}
function startAlertWatch() {
  if (alertTimer) return;
  checkAlerts();
  alertTimer = setInterval(checkAlerts, 10_000);
}
function stopAlertWatch() { clearInterval(alertTimer); alertTimer = null; alertPrimed = false; lastUnread = 0; alertBar.hidden = true; }
let teacherMessagesRefresh = null;

/* Telefon bildirimi (Web Push) ayarı: Canlı masalar sekmesinin başında. */
const b64uToBytes = s => { const t = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(t + '='.repeat((4 - t.length % 4) % 4)), c => c.charCodeAt(0)); };
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
async function pushSetup(box) {
  const d = await api.teacher.alerts().catch(() => null);
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const reg = supported ? await navigator.serviceWorker.getRegistration('/') : null;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const err = errorBox();
  const status = h('p', { class: 'tn-note', role: 'status' });
  const kids = [h('h2', { text: '🔔 Hakem çağrısı bildirimleri' }),
    h('p', { text: 'Panel açıkken çağrı gelince ses çalar ve ekranın üstünde kırmızı şerit çıkar.' })];
  if (d && !d.push) kids.push(h('p', { class: 'tn-note', text: 'Telefona bildirim için sunucuda bildirim anahtarı henüz kurulmamış.' }));
  else if (!supported && isIos() && !isStandalone()) {
    kids.push(h('p', { class: 'tn-big-text', text: 'Telefonuna bildirim almak için:' }),
      h('ol', {}, h('li', { text: 'Bu sayfayı Safari\'de aç, alttaki Paylaş düğmesine (□↑) dokun.' }),
        h('li', { text: '"Ana Ekrana Ekle"yi seç.' }),
        h('li', { text: 'Ana ekrandaki "Turnuva" simgesinden aç, öğretmen girişi yap ve buraya dön.' })));
  } else if (!supported) kids.push(h('p', { class: 'tn-note', text: 'Bu tarayıcı anlık bildirimi desteklemiyor. iPhone\'da Safari, bilgisayarda Chrome, Edge ya da Firefox kullan.' }));
  else if (sub && Notification.permission === 'granted') {
    kids.push(h('p', { class: 'tn-ok', text: `✓ Bu cihaz bildirim alıyor. Bildirim alan cihaz: ${d?.devices ?? '?'}` }),
      h('div', { class: 'tn-row' },
        btn('Deneme bildirimi gönder', async () => {
          try { const r = await api.teacher.pushTest(); status.textContent = r.sent ? `Gönderildi (${r.sent} cihaz). Birkaç saniye içinde gelmeli.` : 'Gönderilemedi. Bildirimi kapatıp yeniden açmayı dene.'; }
          catch (e) { showError(err, e); }
        }, 'tn-btn'),
        btn('Bu cihazda kapat', async () => {
          try { await api.teacher.pushUnsubscribe(sub.endpoint); await sub.unsubscribe(); pushSetup(box); } catch (e) { showError(err, e); }
        }, 'tn-btn tn-ghost')));
  } else if (Notification.permission === 'denied') {
    kids.push(h('p', { class: 'tn-error', text: 'Bildirim izni kapalı. Telefonda Ayarlar → Bildirimler → Turnuva bölümünden izin ver, sonra bu sayfayı yenile.' }));
  } else {
    kids.push(h('p', { text: 'Telefon kilitliyken de haber almak için bu cihazda bildirimi aç.' }),
      btn('Bu cihaza bildirim aç', async () => {
        err.textContent = '';
        try {
          if (await Notification.requestPermission() !== 'granted') return (err.textContent = 'Bildirim izni verilmedi.');
          const r = await navigator.serviceWorker.register('/turnuva-sw.js', { scope: '/' });
          await navigator.serviceWorker.ready;
          const { publicKey } = await api.teacher.pushKey();
          const s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
          await api.teacher.pushSubscribe(s.toJSON(), isIos() ? 'iPhone' : navigator.platform || 'cihaz');
          pushSetup(box);
        } catch (e) { showError(err, e); }
      }, 'tn-btn tn-primary'));
  }
  fill(box, ...kids, status, err);
}
addEventListener('hashchange', route);

/* ── Açılış ── */

/** Ana ekrandaki aşama kutusu: öğrenci ne olduğunu ve sıradaki işi görür. */
function stageBox(loggedIn) {
  const st = info.stage || { kind: info.registrationOpen ? 'registration' : 'pairing', round: 0, rounds: info.rules.rounds };
  const when = ms => (ms ? `${dateLabel(ms)} ${timeKey(ms)}` : '');
  const login = loggedIn ? 'Oyuncu kartına girip' : 'Oyuncu girişi yapıp';
  const t = {
    preparing: ['Turnuva hazırlanıyor', 'Kayıtlar yakında açılacak. Öğretmenin duyuracak.'],
    registration: ['Kayıtlar açık', `Kayıt ol ve ${info.rules.slotPicks || 3} uygun saatini işaretle.${st.nextSlot ? ` İlk maç saatleri ${when(st.nextSlot)} itibarıyla başlıyor.` : ''}`],
    pairing: ['Kayıtlar sona erdi', `Eşleşmeler hazırlanıyor. ${login} saatlerini kontrol edebilirsin.`],
    roundLive: [`${st.round}. tur sürüyor`, `Eşleşmeler açıklandı${st.firstGame ? ` (maçlar ${when(st.firstGame)}${st.lastGame && st.lastGame !== st.firstGame ? ` – ${when(st.lastGame)}` : ''})` : ''}. ${login} rakibini ve maç saatini gör.`],
    betweenRounds: [`${st.round}. tur bitti`, (st.nextRoundOpen ? `${st.nextRound}. turun günleri açıldı! ${login} ${info.rules.slotPicks || 3} uygun saatini işaretle.` : `${st.nextRound}. turun günleri yakında açıklanacak.`) + (st.lateRegistration ? ` Henüz kayıt olmadıysan ${st.nextRound}. tur için son kayıt hakkın var: "Turnuvaya kayıt ol"a dokun.` : '')],
    final: ['Turnuva tamamlandı', 'Tüm turlar oynandı. Sıralamanı oyuncu kartında görebilirsin.'],
  }[st.kind] || ['', ''];
  return h('section', { class: `tn-card tn-stage tn-stage-${st.kind}`, role: 'status' },
    h('p', { class: 'tn-stage-kicker', text: st.round ? `${st.round}/${st.rounds} tur` : `${st.rounds} tur` + (st.players ? ` · ${st.players} oyuncu` : '') }),
    h('h2', { text: t[0] }), h('p', { text: t[1] }));
}

function home() {
  const s = session.read();
  const open = info.registrationOpen;
  const me = s?.role === 'player';
  const kind = info.stage?.kind;
  // Kayıt açıkken kayıt, değilse oyuncu girişi öne çıkar; kapalı kayıt düğmesi gösterilmez.
  const register = open ? btn('Turnuvaya kayıt ol', () => go('kayit-1'), `tn-btn tn-big${me ? '' : ' tn-primary'}`) : null;
  const player = btn(me ? 'Oyuncu kartım' : 'Oyuncu girişi', () => go(me ? 'kart' : 'giris'), `tn-btn tn-big${!open || me ? ' tn-primary' : ''}`);
  screen(
    h('h1', { text: info.title }),
    h('p', { class: 'tn-lead', text: `${info.rules.rounds} tur · ${info.rules.boardSize}×${info.rules.boardSize} · ${info.rules.clock.initialMs / 60000} dakika + hamle başına ${info.rules.clock.incrementMs / 1000} saniye` }),
    stageBox(me),
    h('div', { class: 'tn-stack' },
      ...(open && !me ? [register, player] : [player, register]),
      btn(kind === 'roundLive' ? 'Maçları izle (canlı)' : 'Maçları izle', () => go('izle'), 'tn-btn tn-big tn-secondary')),
    h('details', { class: 'tn-rules' }, h('summary', { text: 'Turnuva kuralları' }),
      h('ul', {}, info.rulesSummary.map(t => h('li', { text: t }))),
      info.rulesDetail ? h('details', { class: 'tn-rules-more' }, h('summary', { text: 'Ayrıntılı kurallar' }),
        ...info.rulesDetail.map(([title, text]) => h('div', {}, h('b', { text: title }), h('p', { text })))) : null),
    h('details', { class: 'tn-rules' }, h('summary', { text: 'Nasıl katılırım?' }),
      h('ol', {},
        h('li', { text: '"Turnuvaya kayıt ol"a dokun; adını, okul numaranı ve şubeni yaz.' }),
        h('li', { text: `Her tur için oynayabileceğin ${info.rules.slotPicks || 3} saati işaretle (${info.rules.slotWindow?.from || '18.00'}–${info.rules.slotWindow?.to || '22.00'}).` }),
        h('li', { text: '4 rakamlı şifreni seç. Okul numaran ve bu şifreyle "Oyuncu girişi" yaparsın.' }),
        h('li', { text: 'Eşleşmen maçtan bir gün önce okul panosuna asılır ve oyuncu kartında görünür.' }),
        h('li', { text: 'Maç saatinde oyuncu kartından "Maçıma gir"e dokun. Saat randevu saatinde kendiliğinden başlar.' }))),
    h('p', { class: 'tn-foot' }, h('a', { href: '#ogretmen', text: 'Öğretmen girişi' })));
}

/* ── Kayıt sihirbazı ── */

const DRAFT_KEY = 'antalyago-turnuva-kayit';
const draft = (() => {
  try { const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); if (d) return d; } catch { /* */ }
  return { name: '', schoolNo: '', section: '', avail: {} };
})();
/** Saati açılmış turlar (öğretmen her turdan sonra sonraki turun günlerini açar). */
const openRounds = () => Object.keys(info.slots || {}).map(Number).filter(r => (info.slots[r] || []).length && r >= (info.lateRound || 1)).sort((a, b) => a - b);
const availOf = r => (draft.avail[r] ||= { slots: [], noneFit: false });
/** Bir tur için kaç saat seçilmeli: kural 3; öğretmen daha az saat açtıysa o kadar. */
const picksNeeded = r => Math.min(info.rules?.slotPicks || 3, (info.slots[r] || []).length);
const pickError = rounds => {
  for (const r of rounds) {
    const a = availOf(r), need = picksNeeded(r);
    if (!a.noneFit && a.slots.length < need) return `${r}. tur için ${need} saat işaretle (şu an ${a.slots.length}). Hiçbiri uymuyorsa "Hiçbiri uymuyor"a dokun.`;
  }
  return '';
};
const saveDraft = () => { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* */ } }; // şifre hiç saklanmaz

function stepHeader(n, title) {
  return [h('p', { class: 'tn-step', text: `${n}/3` }), h('h1', { text: title })];
}

function registerStep(n) {
  if (!info.registrationOpen) return home();
  if (n === 1) {
    const err = errorBox();
    const name = h('input', { id: 'tn-name', class: 'tn-input', autocomplete: 'name', value: draft.name, maxlength: 60 });
    const no = h('input', { id: 'tn-no', class: 'tn-input', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', value: draft.schoolNo, maxlength: 8 });
    const chips = h('div', { class: 'tn-chips', role: 'group', 'aria-label': 'Şuben' });
    const paint = () => fill(chips, ...info.sections.map(s => btn(draft.section === s ? `${s} ✓` : s, () => { draft.section = s; saveDraft(); paint(); }, `tn-chip${draft.section === s ? ' on' : ''}`, { 'aria-pressed': String(draft.section === s) })));
    paint();
    screen(...stepHeader(1, 'Seni tanıyalım'),
      h('label', { for: 'tn-name', text: 'Adın ve soyadın' }), name,
      h('label', { for: 'tn-no', text: 'Okul numaran' }), no,
      h('p', { class: 'tn-label', text: 'Şuben' }), chips,
      h('p', { class: 'tn-note', text: 'Adın ve numaran bu cihazda şifrelenip gönderilir; yalnızca turnuva öğretmenin açabilir. İzleyenler taş renklerini görür.' }),
      err,
      h('div', { class: 'tn-row' }, btn('Geri', () => go(''), 'tn-btn tn-ghost'),
        btn('Devam', () => {
          const idv = validateIdentity({ name: name.value, schoolNo: no.value });
          draft.name = idv.value?.name ?? name.value.trim(); draft.schoolNo = idv.value?.schoolNo ?? no.value.trim(); saveDraft();
          if (idv.errors?.includes('NAME_REQUIRED')) return (err.textContent = 'Adını ve soyadını yaz.');
          if (idv.errors?.includes('SCHOOL_NO_INVALID')) return (err.textContent = 'Okul numaran yalnız rakamlardan oluşmalı.');
          if (!draft.section) return (err.textContent = 'Şubeni seç.');
          go('kayit-2');
        }, 'tn-btn tn-primary')));
    return;
  }
  if (n === 2) {
    const body = h('div', { class: 'tn-stack' });
    const err = errorBox();
    const rounds = openRounds();
    // Geç kayıtta saat seçimi olmayan tur: saat eşleşmeden sonra rakiple belirlenir.
    const afterPairing = !rounds.length && (info.lateRound || 1) > (info.rules?.slotRounds ?? 5);
    const paint = () => (err.textContent = '', fill(body, ...(rounds.length ? rounds.map(r => slotPicker(r, availOf(r), paint)) : [h('section', { class: 'tn-card' }, h('p', { text: afterPairing
      ? `${info.lateRound}. turda önceden saat seçmezsin. Eşleşme yayınlanınca rakibinle maç saatini kartından birlikte belirlersin.`
      : 'Öğretmen oyun günlerini henüz açmadı. Açınca kartından saatlerini seçeceksin.' }))])));
    paint();
    screen(...stepHeader(2, 'Ne zaman oynayabilirsin?'),
      h('p', { text: afterPairing ? 'Her tur 2 gün sürer. Önce eşleşirsin; sonra rakibinle ikinize uyan saati teklif edip kabul edersiniz. Anlaşamazsanız eşleşmedeki saat geçerli olur.'
        : `Her tur 2 gün sürer. Oynayabileceğin ${info.rules?.slotPicks || 3} saati sırayla seç: ilk dokunduğun 1. tercihin olur. Eşleşmen önce ikinizin de üst sıraya koyduğu saate yapılır.` }),
      h('p', { class: 'tn-note', text: `Oyunlar ${info.rules?.slotWindow?.from || '18.00'} ile ${info.rules?.slotWindow?.to || '22.00'} arasındadır. Bir oyun en çok 1 saat 15 dakika sürer. Saatler Türkiye saatidir.` }),
      body, err,
      h('div', { class: 'tn-row' }, btn('Geri', () => go('kayit-1'), 'tn-btn tn-ghost'), btn('Devam', () => {
        const e = pickError(rounds); if (e) return (err.textContent = e);
        saveDraft(); go('kayit-3');
      }, 'tn-btn tn-primary')));
    return;
  }
  const err = errorBox();
  const pin = h('input', { id: 'tn-pin', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const pin2 = h('input', { id: 'tn-pin2', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const toggle = btn('Göster', () => { const show = pin.type === 'password'; pin.type = pin2.type = show ? 'text' : 'password'; toggle.textContent = show ? 'Gizle' : 'Göster'; toggle.setAttribute('aria-pressed', String(show)); }, 'tn-btn tn-ghost tn-small', { 'aria-pressed': 'false' });
  const picker = animalPicker(h, ANIMALS, draft.animal, a => { draft.animal = a; saveDraft(); err.textContent = ''; });
  const submit = btn('Kartımı oluştur', async () => {
    if (!ANIMALS.includes(draft.animal)) return (err.textContent = 'Avatarını seç: bir hayvana dokun.');
    if (!/^\d{4}$/.test(pin.value)) return (err.textContent = 'Dört rakam seç.');
    if (pin.value !== pin2.value) return (err.textContent = 'Şifreler aynı değil. Bir daha deneyelim.');
    if (!info.teacherKey) return (err.textContent = 'Kayıt şu an kapalı. Turnuva öğretmenine danış.');
    submit.disabled = true;
    try {
      const [sealedName, sealedNo] = await Promise.all([seal(draft.name, info.teacherKey), seal(draft.schoolNo, info.teacherKey)]);
      await api.register({ name: sealedName, nameCheck: draft.name, schoolNoSealed: sealedNo, schoolNo: draft.schoolNo, section: draft.section, animal: draft.animal, pin: pin.value, pinRepeat: pin2.value, availability: Object.fromEntries(Object.entries(draft.avail).map(([r, a]) => [r, { ...a, ranked: true }])) }, draft.name);
      try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* */ }
      go('kart');
    } catch (e) {
      showError(err, e); submit.disabled = false;
      const why = e.data?.reason || e.data?.error;
      if (why === 'NOT_ON_LIST') err.append(' ', btn('Numaramı düzelt', () => go('kayit-1'), 'tn-link'));
      if (why === 'NAME_MISMATCH') err.append(' ', btn('Adımı düzelt', () => go('kayit-1'), 'tn-link'));
    }
  }, 'tn-btn tn-primary tn-big');
  screen(...stepHeader(3, 'Avatarın ve şifren'),
    h('p', { class: 'tn-label', text: 'Avatarını seç' }),
    h('p', { class: 'tn-note', text: 'Maçlarda adın yerine hayvanın ve sana verilen renk görünür, örneğin "Mavi Tilki".' }),
    picker,
    h('label', { for: 'tn-pin', text: 'Dört rakamlı şifreni seç' }), pin,
    h('label', { for: 'tn-pin2', text: 'Şifreni tekrar yaz' }), pin2,
    h('div', { class: 'tn-row tn-end' }, toggle),
    h('p', { class: 'tn-note', text: 'Kartına bu şifre ve okul numaranla girersin. Unutursan turnuva öğretmenine söyle.' }),
    err,
    h('div', { class: 'tn-row' }, btn('Geri', () => go('kayit-2'), 'tn-btn tn-ghost'), submit));
}

/* Saat seçimi (12–16 yaş): takvim yaprağı gibi gün kartları, büyük saat kartları. */
const dayParts = ms => Object.fromEntries(new Intl.DateTimeFormat('tr-TR', { ...tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  .formatToParts(ms).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
const hourOf = ms => Number(new Intl.DateTimeFormat('en-GB', { ...tz, hour: '2-digit', hourCycle: 'h23' }).format(ms));
const partOfDay = ms => { const hr = hourOf(ms); return hr < 12 ? ['🌅', 'Sabah'] : hr < 17 ? ['☀️', 'Öğleden sonra'] : hr < 20 ? ['🌇', 'Akşamüstü'] : ['🌙', 'Akşam']; };
const ymd = ms => new Intl.DateTimeFormat('en-CA', { ...tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const dayRel = ms => { const d = Math.round((Date.parse(ymd(ms)) - Date.parse(ymd(Date.now()))) / 86400000); return d === 0 ? 'Bugün' : d === 1 ? 'Yarın' : null; };

function calendarLeaf(ms) {
  const p = dayParts(ms), rel = dayRel(ms);
  return h('div', { class: 'tn-leaf', 'aria-hidden': 'true' },
    h('span', { class: 'tn-leaf-month', text: p.month }),
    h('span', { class: 'tn-leaf-day', text: p.day }),
    h('span', { class: 'tn-leaf-week', text: rel || p.weekday }));
}

/** Bir turun tarihli saatleri; 2. turda 1. turu kopyalama önerisi. */
function slotPicker(round, state, repaint, { onChange } = {}) {
  const slots = info.slots[round] || [];
  const changed = () => { saveDraft(); onChange?.(); repaint(); };
  const box = h('section', { class: 'tn-card tn-slotcard' }, h('h2', { text: `${round}. tur` }));
  if (!slots.length) { box.append(h('p', { class: 'tn-note', text: 'Öğretmen bu tur için henüz saat açmadı.' })); return box; }
  const minutes = info.rules?.slotMinutes || 75;
  const byDay = new Map();
  for (const s of slots) { const k = ymd(s.startsAt); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(s); }
  const count = state.slots.length, need = picksNeeded(round), full = count >= need;
  box.append(h('p', { class: `tn-slotcount${full ? ' on' : ''}`, role: 'status', text: state.noneFit ? 'Hiçbir saat uymuyor dedin.'
    : full ? `${need} tercihin hazır ✓ Sırayı değiştirmek için bir saati kaldırıp yeniden seç.` : count ? `${count + 1}. tercihini seç (${need} tercihten ${count} tanesi hazır).` : `Oynayabileceğin ${need} saati sırayla seç: ilk dokunduğun 1. tercihin olur.` }));
  if (count && !state.noneFit) {
    const byId = new Map(slots.map(s => [s.id, s]));
    box.append(h('ol', { class: 'tn-prefs', 'aria-label': 'Tercih sıran' }, state.slots.filter(id => byId.has(id)).map((id, k) => {
      const s = byId.get(id), p = dayParts(s.startsAt);
      return h('li', {}, h('b', { text: `${k + 1}. tercih` }), ` ${p.day} ${p.month} ${p.weekday} ${timeKey(s.startsAt)}`);
    })));
  }
  for (const [, list] of byDay) {
    const allOn = list.every(s => state.slots.includes(s.id));
    const p = dayParts(list[0].startsAt);
    box.append(h('div', { class: 'tn-day' },
      calendarLeaf(list[0].startsAt),
      h('div', { class: 'tn-day-body' },
        h('p', { class: 'tn-day-title', text: `${dayRel(list[0].startsAt) ? `${dayRel(list[0].startsAt)}, ` : ''}${p.day} ${p.month} ${p.weekday}` }),
        h('div', { class: 'tn-times' }, list.map(s => {
          const on = state.slots.includes(s.id), rank = state.slots.indexOf(s.id) + 1;
          const [icon, part] = partOfDay(s.startsAt);
          const b = btn('', () => {
            if (!on && full) { box.querySelector('.tn-slotcount').textContent = `En çok ${need} saat seçebilirsin. Önce birini kaldır.`; return; }
            state.slots = on ? state.slots.filter(x => x !== s.id) : [...state.slots, s.id];
            if (!on) state.noneFit = false;
            changed();
          }, `tn-time${on ? ' on' : full ? ' tn-dim' : ''}`, { role: 'checkbox', 'aria-checked': String(on), 'aria-label': `${p.day} ${p.month} ${p.weekday}, saat ${timeKey(s.startsAt)}, ${part}${on ? `, ${rank}. tercih` : ''}` });
          b.replaceChildren(h('span', { class: 'tn-time-icon', text: icon, 'aria-hidden': 'true' }),
            h('span', { class: 'tn-time-hour', text: timeKey(s.startsAt) }),
            h('span', { class: 'tn-time-part', text: part }),
            h('span', { class: 'tn-time-end', text: `bitiş ${timeKey(s.startsAt + minutes * 60000)}` }),
            h('span', { class: 'tn-time-check', 'aria-hidden': 'true', text: on ? String(rank) : '' }));
          return b;
        })),
      )));
  }
  if (round === 2 && (info.slots[1] || []).length && draft.avail[1]) {
    const prev = (info.slots[1] || []).filter(s => draft.avail[1].slots.includes(s.id)).map(s => `${dayKey(s.startsAt)} ${timeKey(s.startsAt)}`);
    const matchIds = slots.filter(s => prev.includes(`${dayKey(s.startsAt)} ${timeKey(s.startsAt)}`)).map(s => s.id);
    if (matchIds.length && !matchIds.every(id => state.slots.includes(id))) {
      const labels = slots.filter(s => matchIds.includes(s.id)).map(s => `${dayKey(s.startsAt)} ${timeKey(s.startsAt)}`).join(', ');
      box.append(btn(`↺ 1. turdaki sırayla seç: ${labels}`, () => { state.slots = [...new Set([...state.slots, ...matchIds])].slice(0, need); state.noneFit = false; changed(); }, 'tn-btn tn-ghost tn-wrap'));
    }
  }
  box.append(btn(state.noneFit ? 'Hiçbiri uymuyor ✓' : 'Hiçbiri uymuyor', () => { state.noneFit = !state.noneFit; if (state.noneFit) state.slots = []; changed(); }, `tn-chip tn-wide${state.noneFit ? ' on' : ''}`, { 'aria-pressed': String(state.noneFit) }));
  if (state.noneFit) box.append(h('p', { class: 'tn-note', text: 'Öğretmenine iletilecek; kaydın yine oluşur.' }));
  return box;
}

/* ── Giriş ── */

function login() {
  const err = errorBox();
  const no = h('input', { id: 'tn-lno', class: 'tn-input', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 8, autocomplete: 'username' });
  const pin = h('input', { id: 'tn-lpin', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'current-password' });
  const show = btn('Şifreyi göster', () => { const on = pin.type === 'password'; pin.type = on ? 'text' : 'password'; show.textContent = on ? 'Şifreyi gizle' : 'Şifreyi göster'; show.setAttribute('aria-pressed', String(on)); }, 'tn-link', { 'aria-pressed': 'false' });
  const check = () => {
    const n = no.value.trim(), p = pin.value.trim();
    if (!n) return 'Okul numaranı yazmalısın.';
    if (!/^\d+$/.test(n)) return 'Okul numaran yalnız rakamlardan oluşur.';
    if (!p) return 'Şifreni yazmalısın.';
    if (!/^\d{4}$/.test(p)) return 'Şifren 4 rakamdan oluşmalı.';
    return '';
  };
  const submit = async () => {
    const e = check(); if (e) return (err.textContent = e);
    err.textContent = '';
    try { await api.login(no.value.trim(), pin.value.trim()); go('kart'); }
    catch (e) {
      if (!(e instanceof ApiError)) return (err.textContent = 'İnternet bağlantını kontrol edip tekrar dene.');
      if (e.data?.message === 'Okul numarası ya da şifre hatalı.') return (err.textContent = 'Okul numaranı ve şifreni kontrol et.');
      showError(err, e);
    }
  };
  for (const input of [no, pin]) input.addEventListener('keydown', ev => { if (ev.key === 'Enter') submit(); });
  const loginView = () => screen(h('h1', { text: 'Oyuncu girişi' }),
    h('p', { text: 'Kayıt sırasında oluşturduğun şifreyle giriş yap.' }),
    h('label', { for: 'tn-lno', text: 'Okul numaran' }), no,
    h('label', { for: 'tn-lpin', text: '4 haneli şifren' }), pin,
    h('div', { class: 'tn-row tn-end' }, show),
    err,
    btn('Giriş yap', submit, 'tn-btn tn-primary tn-big'),
    btn('Şifremi unuttum', resetView, 'tn-btn tn-ghost'),
    btn('← Turnuvaya dön', () => go(''), 'tn-link'));
  // Şifre yenileme ayrı ekranda: ilk görünümde yalnız numara ve şifre istenir.
  function resetView() {
    const rno = h('input', { id: 'tn-rno', class: 'tn-input', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 8, autocomplete: 'username', value: no.value.trim() });
    const newPin = h('input', { id: 'tn-npin', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
    const newPin2 = h('input', { id: 'tn-npin2', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
    const rerr = errorBox();
    screen(h('h1', { text: 'Şifremi unuttum' }),
      h('section', { class: 'tn-card' },
        h('b', { text: 'Önce turnuva öğretmenine söyle.' }),
        h('p', { text: 'Öğretmenin seni okulda tanıyıp şifre yenilemeyi başlatır. Ondan sonra bu sayfada yeni şifreni seçersin.' })),
      h('label', { for: 'tn-rno', text: 'Okul numaran' }), rno,
      h('label', { for: 'tn-npin', text: 'Yeni 4 rakamlı şifren' }), newPin,
      h('label', { for: 'tn-npin2', text: 'Yeni şifreni tekrar yaz' }), newPin2, rerr,
      btn('Yeni şifremi kaydet', async () => {
        if (!rno.value.trim()) return (rerr.textContent = 'Okul numaranı yazmalısın.');
        if (!/^\d{4}$/.test(newPin.value)) return (rerr.textContent = 'Şifren 4 rakamdan oluşmalı.');
        if (newPin.value !== newPin2.value) return (rerr.textContent = 'Şifreler aynı değil. Bir daha deneyelim.');
        try { await api.resetPin({ schoolNo: rno.value.trim(), pin: newPin.value, pinRepeat: newPin2.value }); go('kart'); } catch (e) { showError(rerr, e); }
      }, 'tn-btn tn-primary'),
      btn('← Girişe dön', loginView, 'tn-btn tn-ghost'));
  }
  loginView();
}

/* ── Katılımcı kartı ── */

const dealWhen = ms => `${dateLabel(ms)} ${timeKey(ms)}`;
const dayOption = day => { const ms = istToMs(day, '12:00'); return `${dayKey(ms)} · ${new Intl.DateTimeFormat('tr-TR', { ...tz, day: 'numeric', month: 'long' }).format(ms)}`; };

/** Saatte gerçek bir sorun: "Maç saatimle ilgili" seçili mesaj; masa bilgisiyle öğretmene gider. */
const helpLink = (next, refresh) => h('p', { class: 'tn-note' }, 'Saatle ilgili bir sorun mu var? ',
  btn('Öğretmenine yaz', async () => { if (await messageDialog({ matchId: next.matchId, kind: 'schedule', title: 'Öğretmenine yaz' })) refresh(); }, 'tn-link tn-dealhelp'));

/** Rakiple ortak maç saati: tek teklif hakkı, kabul edilince kilit. */
function timeDealBox(next, refresh) {
  const d = next.timeDeal;
  const box = h('div', { class: `tn-deal${d.awaitingMe ? ' tn-notice' : ''}`, id: 'tn-deal' }, h('h3', { text: '🤝 Rakibinle ortak maç saati' }));
  const err = errorBox();
  if (d.agreed) {
    box.append(h('p', { class: 'tn-ok', text: d.agreed.by === 'teacher' ? `Öğretmenin maç saatini belirledi: ${dealWhen(d.agreed.startsAt)}` : `Saatiniz kesinleşti: ${dealWhen(d.agreed.startsAt)}` }),
      h('p', { class: 'tn-note', text: 'Bu saat artık değiştirilemez. O saatte "Maçıma gir" düğmesine bas.' }), helpLink(next, refresh));
    return box;
  }
  const st = { rejected: 'reddedildi', expired: 'saati geçtiği için düştü', accepted: 'kabul edildi' };
  if (d.awaitingMe) {
    box.append(h('p', { class: 'tn-big-text', role: 'status', text: `🔔 Rakibin ${dealWhen(d.theirs.startsAt)} saatini teklif etti` }),
      h('div', { class: 'tn-row' },
        btn('Kabul et', async () => {
          if (!await confirmDialog(`${dealWhen(d.theirs.startsAt)} saatini kabul ediyor musun? Kabul edersen saat kesinleşir ve bir daha değiştirilemez.`, 'Kabul et')) return;
          try { await api.respondTime(next.matchId, true); refresh(); } catch (e) { showError(err, e); }
        }, 'tn-btn tn-primary'),
        btn('Reddet', async () => {
          if (!await confirmDialog(`Teklifi reddedersen sıra sana geçer: sen de tek bir saat teklif edebilirsin.${d.mine ? ' Senin teklif hakkın kullanıldı; anlaşamazsanız eşleşmedeki saat geçerli olur.' : ''}`, 'Reddet')) return;
          try { await api.respondTime(next.matchId, false); refresh(); } catch (e) { showError(err, e); }
        }, 'tn-btn tn-ghost')));
  }
  if (d.mine) box.append(h('p', { text: d.mine.status === 'pending' ? `Teklifin gönderildi: ${dealWhen(d.mine.startsAt)}. Rakibinin yanıtı bekleniyor.` : `Teklifin (${dealWhen(d.mine.startsAt)}) ${st[d.mine.status] || ''}.` }));
  if (d.theirs && d.theirs.status !== 'pending') box.append(h('p', { text: `Rakibinin teklifi (${dealWhen(d.theirs.startsAt)}) ${st[d.theirs.status] || ''}.` }));
  if (d.canPropose) {
    const day = h('select', { class: 'tn-input', id: 'tn-deal-day', 'aria-label': 'Gün' }, d.days.map(x => h('option', { value: x, text: dayOption(x) })));
    const time = h('input', { class: 'tn-input', id: 'tn-deal-time', type: 'time', min: d.window.from.replace('.', ':'), max: d.window.last.replace('.', ':'), step: 60, 'aria-label': 'Saat' });
    box.append(
      h('p', { class: 'tn-note', text: `Rakibinle anlaştığınız saati seç: ${d.days.map(x => dayKey(istToMs(x, '12:00'))).join(', ')} günlerinden birinde, ${d.window.from}–${d.window.last} arası istediğin dakika (ör. 19.34). Tek teklif hakkın var; rakibin kabul ederse saat kesinleşir. Teklifler maç saatinden 30 dakika öncesine kadar açık.` }),
      h('div', { class: 'tn-row' }, day, time),
      btn('Saat teklif et', async () => {
        if (!time.value) return showError(err, new Error('Bir saat seç.'));
        const ms = istToMs(day.value, time.value);
        if (!await confirmDialog(`Rakibine ${ms ? dealWhen(ms) : time.value} saatini teklif ediyorsun. Teklif hakkın bir kez; gönderilsin mi?`, 'Gönder')) return;
        try { await api.proposeTime(next.matchId, day.value, time.value); refresh(); } catch (e) { showError(err, e); }
      }, 'tn-btn tn-primary'));
  } else if (!d.awaitingMe && !(d.mine && d.mine.status === 'pending')) {
    box.append(h('p', { class: 'tn-note', text: 'Teklif hakları kullanıldı ya da süre doldu.' }));
  }
  box.append(h('p', { class: 'tn-note', text: next.startsAt ? `Anlaşamazsanız eşleşmedeki saat geçerli: ${dealWhen(next.startsAt)}.` : '' }), err);
  box.append(helpLink(next, refresh));
  return box;
}

async function card() {
  if (session.read()?.role !== 'player') return go('giris');
  let me;
  try { me = await api.me(); } catch (e) { if (e.status === 401) return go('giris'); return screen(h('p', { class: 'tn-error', text: e.message })); }
  const next = me.next;
  const nextBox = h('section', { class: `tn-card tn-next${next?.timeDeal?.awaitingMe ? ' tn-warn' : ''}` });
  if (me.status === 'final') {
    nextBox.append(h('h2', { text: 'Turnuva bitti' }), h('p', { text: `Sıralaman: ${me.final?.rank ?? '—'} · ${me.points} puan` }));
  } else if (next) {
    const when = next.startsAt ? `${dayKey(next.startsAt)} ${timeKey(next.startsAt)}` : 'Saat bekleniyor';
    const dealOpen = next.timeDeal && !next.timeDeal.agreed && next.phase === 'scheduled' && (next.timeDeal.canPropose || next.timeDeal.awaitingMe || next.timeDeal.mine?.status === 'pending');
    nextBox.append(
      h('h2', { text: `${when} · Masa ${next.table}` }),
      h('p', { class: 'tn-big-text', text: `${colorTr(next.color)} oynuyorsun` }),
      h('p', { text: `Rakibin: ${next.opponent}` }),
      next.opponentName ? h('p', { class: 'tn-big-text tn-oppname', text: `${next.opponentName} · ${next.opponentSection}` }) : '',
      h('p', { class: 'tn-note', text: next.slotLabel || '' }),
      dealOpen ? h('p', { class: 'tn-note', text: 'Bu saat eşleşmedeki saattir; rakibinle aşağıdan başka bir saatte anlaşabilirsiniz.' }) : '',
      next.timeDeal?.agreed ? '' : next.confirmed ? h('p', { class: 'tn-ok', text: 'Saati onayladın ✓' })
        : btn('Saati onayla', async () => { await api.confirmTime(next.matchId); card(); }, 'tn-btn'),
      btn('Maçıma gir', () => go(`mac-${next.matchId}`), 'tn-btn tn-primary tn-big'),
      next.timeDeal && next.phase === 'scheduled' ? timeDealBox(next, card) : '',
      '');
  } else {
    const last = me.history.at(-1);
    const nextNo = (last?.round || 0) + 1;
    const nextAvail = me.availability[nextNo];
    const step = !me.round.current ? 'Eşleşmeler yayınlanınca masan ve rengin burada görünecek.'
      : nextNo > (info.rules?.slotRounds ?? 5) ? `${nextNo}. turda önce eşleşirsin, sonra rakibinle maç saatini burada birlikte belirlersin. Öğretmen eşleşmeyi yayınlayınca masan, rengin ve rakibin burada görünecek.`
      : nextAvail && nextAvail.editable && !nextAvail.slots.length && !nextAvail.noneFit ? `${nextNo}. turun günleri açıldı. Önce aşağıdan oynayabileceğin saatleri seç; eşleşmen ondan sonra yayınlanır.`
      : nextAvail && (nextAvail.slots.length || nextAvail.noneFit) ? `${nextNo}. tur saatlerini seçtin ✓ Öğretmen eşleşmeyi yayınlayınca masan, rengin ve rakibin burada görünecek.`
      : `${nextNo}. turun günleri açılınca saatlerini seçeceksin; eşleşme ondan sonra yayınlanır.`;
    nextBox.append(h('h2', { text: 'Sıradaki adım' }),
      last?.result ? lastResultBox(last) : null,
      last?.bye ? h('p', { text: `${last.round}. turda bay geçtin: 1 puan aldın. Bay turu eşitlik hesabına rakip puanı eklemez.` })
        : last?.unpaired ? h('p', { text: `${last.round}. turda ortak saat bulunamadı. Öğretmenin yeni saat önerecek; puanın değişmedi.` }) : null,
      h('p', { class: 'tn-big-text', text: step }));
  }
  const missing = Object.entries(me.availability).filter(([, a]) => a.editable && !a.noneFit && !a.slots.length).map(([r]) => r);
  const redo = Object.entries(me.availability).filter(([, a]) => a.needsUpdate);
  const availBox = h('section', { class: `tn-card${missing.length || redo.length ? ' tn-warn' : ''}` }, h('h2', { text: 'Oyun saatlerim' }));
  if (missing.length) availBox.append(h('p', { class: 'tn-big-text', text: `${missing.join(', ')}. tur günleri açıldı! Oynayabileceğin ${info.rules?.slotPicks || 3} saati seç.` }));
  if (redo.length) {
    const fresh = [...new Set(redo.flatMap(([, a]) => a.newSlots || []))];
    availBox.append(h('div', { class: 'tn-notice', role: 'status' },
      h('p', { class: 'tn-big-text', text: `🔔 ${redo.map(([r]) => r).join(', ')}. tur saatlerini yeniden seç` }),
      h('p', { text: 'Artık saatlerini tercih sırasıyla seçiyorsun: 1. tercihin en çok istediğin saat olsun. Eşleşmen önce ikinizin de en üst sıraya koyduğu saate yapılır.' }),
      fresh.length ? h('p', { text: `Yeni açılan saat: ${fresh.join(', ')}` }) : null));
  }
  for (const [r, a] of Object.entries(me.availability)) {
    availBox.append(h('p', {}, h('b', { text: `${r}. tur: ` }), a.noneFit ? 'Hiçbiri uymuyor'
      : a.slots.map((s, k) => (a.ranked ? `${k + 1}. ${s.label}` : s.label)).join(' · ') || 'Henüz seçmedin'));
  }
  if (!Object.keys(me.availability).length) availBox.append(h('p', { class: 'tn-note', text: 'Öğretmen sonraki turun günlerini açınca saatlerini buradan seçeceksin.' }));
  const editable = Object.values(me.availability).some(a => a.editable);
  const urgent = missing.length || redo.length;
  if (editable) availBox.append(btn(redo.length && !missing.length ? 'Saatlerimi sırayla seç' : missing.length ? 'Saatlerimi seç' : 'Saatlerimi değiştir', () => editAvailability(me), urgent ? 'tn-btn tn-primary tn-big' : 'tn-btn tn-ghost'));
  // Hakem / öğretmen mesajları: yeni yanıt varsa kartın başında da duyurulur.
  let thread = [];
  try { thread = (await api.messages()).thread; } catch { /* kart yine açılır */ }
  const msgBox = h('section', { class: `tn-card${me.unreadMessages ? ' tn-warn' : ''}` }, h('h2', { text: 'Öğretmenine yaz' }),
    me.unreadMessages ? h('p', { class: 'tn-big-text', role: 'status', text: `🔔 Öğretmeninden ${me.unreadMessages} yeni yanıt var` }) : null,
    thread.length ? messageThread(thread.slice(-6)) : h('p', { class: 'tn-note', text: 'Maç saati, giriş ya da kurallarla ilgili bir sorun olursa buradan yaz.' }),
    btn('✉️ Öğretmenine yaz', async () => { if (await messageDialog()) card(); }, 'tn-btn'));
  if (me.unreadMessages) api.readMessages().catch(() => {});
  const hist = h('section', { class: 'tn-card' }, h('h2', { text: 'Turlar' }),
    me.history.length ? h('ol', { class: 'tn-history' }, me.history.map(x => h('li', {},
      x.bye ? `${x.round}. tur: bay, 1 puan` : x.unpaired ? `${x.round}. tur: eşleşme yok` :
        `${x.round}. tur: ${colorTr(x.color)}, rakip ${x.opponent}${x.opponentName ? ` (${x.opponentName})` : ''}${x.result ? ` — ${historyResult(x.result)}` : ` — ${phaseTr[x.phase] || ''}`}`,
      x.result && x.result.reason !== 'forfeit' ? btn('SGF indir', async ev => {
        try { const g = await api.gameSgf(x.matchId); saveText(g.sgf, g.file); } catch (e) { ev.target.after(h('span', { class: 'tn-error', text: ` ${e.message}` })); }
      }, 'tn-btn tn-small tn-ghost tn-sgfbtn') : null))) : h('p', { class: 'tn-note', text: 'Henüz oyun yok.' }),
    me.history.some(x => x.result && x.result.reason !== 'forfeit') ? h('p', { class: 'tn-note', text: 'Biten oyunlarını SGF olarak indirip bir Go programında inceleyebilirsin.' }) : null);
  screen(
    h('div', { class: 'tn-cardhead' },
      h('div', { class: 'tn-row' }, avatar(h, me.nickname, 'lg'),
        h('div', {}, h('h1', { text: myName.read() || me.nickname }), h('p', { class: 'tn-note', text: `${me.section} · turnuva adın: ${me.nickname}` }),
          me.avatarEditable ? btn('Avatarımı değiştir', () => changeAvatarView(me), 'tn-link') : null)),
      h('div', { class: 'tn-score' }, h('span', { text: `${me.round.current}/${me.round.total} tur` }), h('b', { text: `${me.points} puan` }),
        h('span', { class: 'tn-note', text: `${me.record?.wins ?? 0} galibiyet · ${me.record?.losses ?? 0} yenilgi${me.record?.byes ? ` · ${me.record.byes} bay` : ''}` }))),
    h('p', { class: 'tn-note tn-pointsnote', text: 'Puan nasıl hesaplanır? Her galibiyet 1 puan, yenilgi 0 puan. Bay geçen de 1 puan alır. Sıralama turnuva sonunda puana göre yapılır.' }),
    ...(me.unreadMessages ? [msgBox, nextBox, editable ? availBox : null, hist] : [nextBox, editable ? availBox : null, hist, msgBox]),
    btn('Çıkış yap', async () => { await api.logout(); go(''); }, 'tn-btn tn-ghost'),
    h('p', { class: 'tn-note', text: 'Ortak bir cihazdaysan çıkış yapmayı unutma.' }));
}

/** Turlar listesinde kısa sonuç. */
function historyResult(r) {
  if (r.bothLost) return 'ikiniz de kaybettiniz (ikiniz de gelmediniz)';
  if (r.won) return r.noShow ? 'kazandın (rakibin gelmedi) · +1 puan' : `kazandın (${reasonTr[r.reason] || r.reason}) · +1 puan`;
  return `kaybettin (${reasonTr[r.reason] || r.reason})`;
}

/** Turlar arasında kartın başında son maçın sonucu. */
function lastResultBox(x) {
  const r = x.result;
  const text = r.bothLost ? `${x.round}. tur: ikiniz de maça gelmediniz; iki taraf da puan almadı.`
    : r.won ? `${x.round}. tur: 🎉 Kazandın! ${r.noShow ? 'Rakibin maça gelmedi.' : `(${reasonTr[r.reason] || r.reason})`} 1 puan aldın.`
      : `${x.round}. tur: bu oyunu kaybettin (${reasonTr[r.reason] || r.reason}). Puanın değişmedi.`;
  return h('p', { class: `tn-lastresult ${r.won ? 'tn-ok' : ''}`, role: 'status', text });
}

function changeAvatarView(me) {
  let pick = String(me.nickname).split(' ')[1];
  const err = errorBox();
  const save = btn('Kaydet', async () => {
    save.disabled = true;
    try { await api.changeAvatar(pick); await card(); }
    catch (e) { showError(err, e); save.disabled = false; }
  }, 'tn-btn tn-primary');
  screen(h('h1', { text: 'Avatarını değiştir' }),
    h('p', { class: 'tn-note', text: 'Yeni hayvanına yeni bir renk verilir. İlk tur başlayınca avatar değişmez.' }),
    animalPicker(h, ANIMALS, pick, a => { pick = a; }), err,
    h('div', { class: 'tn-row' }, btn('Vazgeç', () => card(), 'tn-btn tn-ghost'), save));
}

async function editAvailability(me) {
  info = await api.info();
  const rounds = Object.keys(me.availability).map(Number).filter(r => me.availability[r]?.editable && (info.slots[r] || []).length);
  const earlier = {};
  for (const r of rounds) {
    const a = me.availability[r] || {};
    // Sırasız kaydedilmiş seçim baştan seçilir: öğrenci sırayı bilerek versin.
    if (a.ranked) draft.avail[r] = { slots: (a.slots || []).map(s => s.id), noneFit: Boolean(a.noneFit) };
    else { draft.avail[r] = { slots: [], noneFit: false }; if (a.slots?.length || a.noneFit) earlier[r] = a.noneFit ? 'Hiçbiri uymuyor' : a.slots.map(s => s.label).join(', '); }
  }
  const body = h('div', { class: 'tn-stack' });
  const err = errorBox();
  const paint = () => fill(body, ...rounds.flatMap(r => [
    earlier[r] ? h('p', { class: 'tn-note', text: `${r}. tur için önceki seçimin (sırasız): ${earlier[r]}` }) : null,
    slotPicker(r, availOf(r), paint)].filter(Boolean)));
  paint();
  screen(h('h1', { text: 'Oyun saatlerim' }),
    h('p', { text: `Her tur için oynayabileceğin ${info.rules?.slotPicks || 3} saati sırayla seç: önce en çok istediğin saate dokun.` }), body, err,
    h('div', { class: 'tn-row' }, btn('Vazgeç', () => card(), 'tn-btn tn-ghost'),
      btn('Kaydet', async () => {
        const e = pickError(rounds); if (e) return (err.textContent = e);
        try {
          for (const r of rounds) await api.saveAvailability(r, draft.avail[r].slots, draft.avail[r].noneFit);
          card();
        } catch (e) { showError(err, e); }
      }, 'tn-btn tn-primary')));
}

/* ── Maç ── */

function clockTicker(getView, els) {
  const paint = () => {
    const v = getView();
    if (!v?.clock) return;
    const elapsed = Date.now() - v.receivedAt;
    for (const c of ['black', 'white']) {
      const ms = v.clock[c] - (v.clock.running === c && !v.paused ? elapsed : 0);
      els[c].textContent = fmtClock(ms);
      els[c].classList.toggle('tn-low', ms < 60000);
      els[c].classList.toggle('tn-running', v.clock.running === c && !v.paused);
    }
  };
  const t = setInterval(paint, 250);
  disposers.push(() => clearInterval(t));
  return paint;
}

async function match(matchId) {
  if (!session.read()) return go('giris');
  if (session.read()?.role === 'teacher' && !(await ensureTeacherKey())) return go('ogretmen');
  const reviewState = { idx: null }; // öğretmenin yerel hamle incelemesi; null = canlı
  let view = null, unread = 0, chatOpen = window.matchMedia('(min-width: 900px)').matches, busy = false;
  const status = h('p', { class: 'tn-status', role: 'status' });
  const err = errorBox();
  const title = h('h1', { class: 'tn-matchtitle' });
  const turn = h('p', { class: 'tn-turn', 'aria-live': 'polite' });
  const clocks = { black: h('span', { class: 'tn-clock' }), white: h('span', { class: 'tn-clock' }) };
  const names = { black: h('span', { class: 'tn-pname' }), white: h('span', { class: 'tn-pname' }) };
  const avatars = { black: h('span', { class: 'tn-avatarslot' }), white: h('span', { class: 'tn-avatarslot' }) };
  const cards = {};
  const teacherHere = session.read()?.role === 'teacher';
  for (const c of ['black', 'white']) {
    // Öğretmen canlı izlerken oyuncu kartından o öğrenciye doğrudan mesaj başlatır.
    const write = teacherHere ? btn('✉ Mesaj yaz', async () => {
      const id = view?.[`${c}Id`];
      if (!id) return;
      if (await teacherMessageDialog(id, names[c].textContent)) status.textContent = `Mesaj ${names[c].textContent} adlı öğrenciye gitti.`;
    }, 'tn-btn tn-ghost tn-small tn-pmsg') : null;
    cards[c] = h('div', { class: `tn-pcard tn-pcard-${c}` }, avatars[c], names[c],
      h('span', { class: 'tn-pcolor' }, h('span', { class: `tn-dot tn-dot-${c === 'black' ? 'b' : 'w'}`, 'aria-hidden': 'true' }), c === 'black' ? 'Siyah' : 'Beyaz'),
      clocks[c], write);
  }
  const boardHost = h('div', { class: 'tn-boardhost' });
  const actions = h('div', { class: 'tn-actions' });
  const chat = h('aside', { class: 'tn-chat', 'aria-label': 'Sohbet' });
  // Oyuncular tahtanın iki yanında (telefonda üstünde), sohbet tahtanın altında.
  const layout = h('div', { class: 'tn-matchgrid' }, title, turn,
    h('div', { class: 'tn-arena' }, cards.black, boardHost, cards.white),
    actions, err, status, chat);
  fill(root, h('div', { class: 'tn-screen tn-wide' }, layout));
  const repliesSlot = h('div');
  status.after(repliesSlot);

  const isTeacher = teacherHere;
  let autoReady = false;
  // Öğretmenin sohbet taslağı: ekran her durumda yeniden çizilir, yazı kaybolmasın.
  const tInput = h('input', { class: 'tn-input', maxlength: '200', 'aria-label': 'Masaya ileti', placeholder: 'Masaya kısa ileti yaz' });
  const tSend = async text => {
    if (!String(text).trim()) return;
    err.textContent = '';
    try { await api.teacherChat(matchId, String(text).trim()); if (text === tInput.value) tInput.value = ''; }
    catch (e) { showError(err, e); }
  };
  tInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tSend(tInput.value); } });
  const cmd = async (type, args = {}) => {
    if (busy) return;
    busy = true; err.textContent = '';
    try { await api.command(matchId, type, { expectedVersion: view?.version, ...args }); }
    catch (e) { showError(err, e); }
    finally { busy = false; }
  };

  /* Hakem çağrısı = mesaj + masayı hakem listesine alma. Yanıtlar 15 sn'de bir okunur. */
  const replies = h('section', { class: 'tn-card tn-replies', role: 'status', 'aria-live': 'polite', hidden: true });
  async function askReferee() {
    if (!(await messageDialog({ matchId }))) return;
    if (!view?.refereeRequested && view?.phase !== 'finished') await cmd('callReferee');
    status.textContent = 'Mesajın hakeme gitti. Yanıt burada görünecek.';
    loadReplies();
  }
  async function loadReplies() {
    if (isTeacher) return;
    try {
      const d = await api.messages();
      const mine = d.thread.filter(m => m.from === 'teacher' || m.table);
      if (!mine.length) { replies.hidden = true; return; }
      fill(replies, h('h2', { text: 'Hakemle mesajların' }), messageThread(mine.slice(-4)));
      replies.hidden = false;
      if (d.unread) api.readMessages().catch(() => {});
    } catch { /* sessiz: maç sürer */ }
  }

  function draw() {
    const v = view;
    if (!v) return;
    const me = v.myColor;
    title.textContent = `Masa ${v.table} · ${v.round}. tur`;
    const teacherName = (name, section, nick) => [name, section].filter(Boolean).join(' · ') + (nick && nick !== name ? ` (${nick})` : '');
    names.black.textContent = v.black ? teacherName(v.black, v.blackSection, v.blackNick) : (me === 'black' ? `${v.me} (sen)` : v.opponent || 'Siyah');
    names.white.textContent = v.white ? teacherName(v.white, v.whiteSection, v.whiteNick) : (me === 'white' ? `${v.me} (sen)` : v.opponent || 'Beyaz');
    const nickOf = c => (v.blackNick || v.whiteNick ? (c === 'black' ? v.blackNick : v.whiteNick) : (me === c ? v.me : v.opponent));
    for (const c of ['black', 'white']) {
      const nick = nickOf(c) || '';
      if (avatars[c].dataset.nick !== nick) { avatars[c].dataset.nick = nick; avatars[c].replaceChildren(avatar(h, nick, 'lg')); }
      cards[c].classList.toggle('tn-active', v.phase === 'playing' && !v.paused && v.toPlay === c);
      cards[c].classList.toggle('tn-me', me === c);
    }
    const myTurn = v.phase === 'playing' && !v.paused && v.toPlay === me;
    turn.textContent = v.phase === 'scheduled' ? `Başlangıç: ${v.slotLabel || timeKey(v.scheduledAt)}`
      : v.phase === 'playing' ? (v.paused ? 'Öğretmen maçı duraklattı.' : myTurn ? `Sıra sende (${colorTr(me)}).` : turnTr(v.toPlay))
      : v.phase === 'counting' ? 'Sayım: ölü taşlara dokunarak işaretleyin, sonra ikiniz de onaylayın.'
      : v.phase === 'review' ? 'Hakem bekleniyor. Öğretmen aynı konumu görüyor.'
      : v.result ? (me && !isTeacher ? myResultTr(v, me) : `${resultTr(v.result)}${scoreTr(v.result.score)}.`) : 'Maç bitti.';
    const counting = v.counting;
    renderBoard(boardHost, {
      grid: v.grid, size: v.size, lastMove: v.lastMove,
      dead: counting?.dead, blackArea: counting?.blackArea, whiteArea: counting?.whiteArea,
      hints: counting?.issues && !counting.issues.complete ? [...counting.issues.open, ...counting.issues.atari.map(a => a.liberty)]
        : v.endHint ? [...v.endHint.open, ...v.endHint.atari.map(a => a.liberty)] : null,
      hoverColor: myTurn ? me : null,
      onTap: myTurn ? (x, y) => cmd('play', { x, y }) : v.phase === 'counting' && me ? (x, y) => cmd('markDead', { x, y }) : null,
      label: `Go tahtası, 9 × 9, ${v.moves.length} hamle${v.lastMove && !v.lastMove.pass ? `, son hamle ${colorTr(v.lastMove.color)} ${coordName(v.lastMove.x, v.lastMove.y)}` : ''}`,
    });
    const last = v.lastMove ? (v.lastMove.pass ? `Son hamle: ${colorTr(v.lastMove.color)} pas` : `Son hamle: ${colorTr(v.lastMove.color)} ${coordName(v.lastMove.x, v.lastMove.y)}`) : 'Henüz hamle yok';
    const items = [h('p', { class: 'tn-note', text: last })];
    if (isTeacher) items.push(...teacherMatchActions(v, cmd, matchId, reviewState));
    else if (v.phase === 'scheduled') {
      const mine = v.ready[me];
      const other = v.ready[me === 'black' ? 'white' : 'black'];
      items.push(mine ? h('p', { class: 'tn-ok', text: v.autoStart ? (other ? 'İkiniz de buradasınız. Saat randevu saatinde başlar.' : 'Hazırsın. Saat randevu saatinde başlar.') : (other ? 'İkiniz de hazırsınız. Saat başlıyor.' : 'Hazırsın. Rakibin bekleniyor.') })
        : btn('Hazırım', () => cmd('ready'), 'tn-btn tn-primary tn-big'),
      h('p', { class: 'tn-note', text: v.autoStart
        ? 'Saat randevu saatinde kendiliğinden başlar; gelmeyen oyuncunun süresi işler. Rakibin 10 dakika içinde gelmezse öğretmenine de haber verilir.'
        : 'Saat ikiniz de hazır olunca başlar. Rakibin 10 dakika içinde gelmezse öğretmenine haber verilir.' }));
    } else if (v.phase === 'playing') {
      // Ekranı açık olan oyuncu gelmiş sayılır: hamle sırası rakipteyse de "gelmeyen" yazılmaz.
      if (me && !v.ready[me] && !autoReady) { autoReady = true; api.command(matchId, 'ready', {}).catch(() => { autoReady = false; }); }
      const opp = otherColor(me);
      if (me && !v.ready[opp] && !v.moves.some(m => m.color === opp)) {
        items.push(h('section', { class: 'tn-card tn-notice tn-noshow', role: 'status' },
          h('b', { text: 'Rakibin henüz gelmedi.' }),
          h('p', { text: myTurn ? 'İlk hamleni yap: ondan sonra rakibinin süresi işler.' : 'Şu an rakibinin süresi işliyor.' }),
          h('p', { text: 'Süresi biterse sen kazanırsın. Beklemen yeterli; öğretmenine yazmana gerek yok, 10 dakika içinde gelmezse öğretmenin otomatik haber alır.' })));
      }
      if (me && v.endHint) items.push(endHintCard(v, me));
      items.push(h('div', { class: 'tn-row' },
        btn('Pas', async () => {
          const theyPassed = v.lastMove?.pass && v.lastMove.color !== me;
          const open = v.endHint && (v.endHint.open.length || v.endHint.atari.length);
          const text = theyPassed
            ? (open ? `Rakibin pas verdi ama tahtada hâlâ işaretli noktalar var (${[...v.endHint.open, ...v.endHint.atari.map(a => a.liberty)].map(p => coordName(p.x, p.y)).join(', ')}). Sen de pas verirsen oyun biter ve sayım başlar. Emin misin?`
              : 'Rakibin pas verdi. Sen de pas verirsen oyun biter ve sayım başlar; ölü taşları motor önerir, siz kontrol edersiniz. Emin misin?')
            : 'Pas vermek istediğine emin misin? Oyunun bittiğini düşünüyorsan pas ver. Rakibin de pas verirse sayım başlar; hamle yaparsa oyun sürer.';
          if (await confirmDialog(text, 'Pas ver')) cmd('pass');
        }, 'tn-btn', { disabled: !myTurn }),
        btn('Terk et', async () => { if (await confirmDialog('Oyunu terk etmek istediğine emin misin? Bu oyunu kaybedersin.', 'Terk et')) cmd('resign'); }, 'tn-btn tn-ghost'),
        btn(v.refereeRequested ? 'Hakeme yeniden yaz' : 'Hakem çağır', askReferee, 'tn-btn tn-ghost')));
    } else if (v.phase === 'counting' && counting) {
      const issues = counting.issues;
      const open = !!issues && !issues.complete;
      const pts = list => list.map(p => coordName(p.x, p.y)).join(', ');
      items.push(
        counting.suggested && counting.deadVersion === 0 ? h('section', { class: 'tn-card tn-notice', role: 'status' },
          h('b', { text: 'Sayım başladı.' }),
          h('p', { text: `Sayım motoru ${counting.suggested} ölü taş önerdi; tahtada çarpıyla görünüyor. Yanlışsa taşa dokunarak değiştir.` }),
          h('p', { text: 'Gölgeli noktalar kimin alanıysa onundur. Doğruysa "Sayımı onayla"ya dokun; ikiniz de onaylayınca maç biter.' }))
        : counting.deadVersion === 0 ? h('section', { class: 'tn-card tn-notice', role: 'status' },
          h('b', { text: 'Sayım başladı.' }),
          h('p', { text: 'Sayım motoru ölü taş bulmadı. Rakip alanında yaşayamayacak taş varsa dokunarak işaretle; doğruysa "Sayımı onayla"ya dokun.' })) : null,
        open ? h('section', { class: 'tn-card tn-warn tn-hints', role: 'status' },
          h('b', { text: 'Alanlar sayım için henüz tamamlanmadı.' }),
          issues.open.length ? h('p', { text: `Turuncu noktalarda sınır açık (${pts(issues.open)}). Bu noktalar iki renge de değiyor; böyle sayılırsa oradaki boşluklar kimsenin alanına yazılmaz.` }) : null,
          ...issues.atari.map(a => h('p', { text: `${colorTr(a.color)} ${pts(a.stones)} taş${a.stones.length > 1 ? 'larının' : 'ının'} tek nefesi kaldı (${coordName(a.liberty.x, a.liberty.y)}). Ölüyse dokunup işaretle, değilse oyuna devam edin.` })),
          h('p', { class: 'tn-note', text: '"Oyuna devam et" ile oyuna dönüp sınırları kapatabilirsiniz. Sıra son pas verenin rakibinde olur.' })) : null,
        h('p', { class: 'tn-big-text', text: `Siyah ${num(counting.preview.black)} · Beyaz ${num(counting.preview.white)} (${num(info.rules.komi)} komi dahil)` }),
        h('p', { class: 'tn-note', text: `Onay: Siyah ${counting.confirmed.black ? '✓' : '—'} · Beyaz ${counting.confirmed.white ? '✓' : '—'}` }),
        h('div', { class: 'tn-row' },
          btn('Oyuna devam et', async () => { if (await confirmDialog('Sayım iptal edilip oyun kaldığı yerden sürsün mü? İşaretler ve onaylar silinir.', 'Oyuna devam et')) cmd('resumePlay'); }, `tn-btn${open ? ' tn-primary' : ''}`),
          btn(counting.confirmed[me] ? 'Onayladın ✓' : 'Sayımı onayla', () => cmd('confirmScore', { deadVersion: counting.deadVersion }), `tn-btn${open ? '' : ' tn-primary'}`, { disabled: counting.confirmed[me] }),
          btn('Anlaşamadık, hakem', () => cmd('disputeScore'), 'tn-btn tn-ghost')));
    } else if (v.phase === 'finished') {
      items.push(btn('Oyuncu kartıma dön', () => go('kart'), 'tn-btn tn-primary tn-big'));
    }
    fill(actions, ...items);
    drawChat();
  }

  function drawChat() {
    const v = view;
    if (!v) { chat.hidden = true; return; }
    chat.hidden = false;
    const open = v.phase === 'playing' || v.phase === 'counting' || v.phase === 'review';
    const head = btn(`Sohbet${unread && !chatOpen ? ` · ${unread} yeni` : ''}`, () => { chatOpen = !chatOpen; if (chatOpen) unread = 0; drawChat(); }, 'tn-chattoggle', { 'aria-expanded': String(chatOpen) });
    const kids = [head];
    if (chatOpen) {
      if (!open) kids.push(h('p', { class: 'tn-note', text: v.phase === 'scheduled' ? 'Sohbet maç başlayınca açılır.' : 'Maç bitti; sohbet kapandı.' }));
      else if (v.chatDisabled) kids.push(h('p', { class: 'tn-note', text: isTeacher ? 'Öğrencilerin sohbeti kapalı; siz yine yazabilirsiniz.' : 'Öğretmen bu masanın sohbetini kapattı.' }));
      const who = m => (m.system ? 'Duyuru' : m.mine ? 'Sen' : m.teacher ? 'Öğretmen'
        : isTeacher ? `${m.color === 1 ? 'Siyah' : 'Beyaz'} · ${(m.color === 1 ? v.blackNick : v.whiteNick) || ''}` : v.opponent);
      const list = h('ol', { class: 'tn-msgs', 'aria-live': 'polite' }, (v.chat || []).map(m => h('li', { class: m.system ? 'tn-sys' : m.teacher && !m.mine ? 'tn-teacher' : m.mine ? 'tn-mine' : 'tn-theirs' },
        h('span', { class: 'tn-who', text: who(m) }),
        h('span', { text: m.text }),
        h('time', { text: timeKey(m.at) }),
        !isTeacher && !m.system && !m.mine && !m.teacher ? btn('Bildir', async () => { if (await confirmDialog('Bu iletiyi öğretmenine bildirmek istiyor musun? Rakibin bildirdiğini görmez.', 'Bildir')) { await api.report(matchId, m.seq, 'oyuncu bildirdi'); } }, 'tn-link') : null)));
      kids.push(list);
      if (isTeacher) {
        if (v.phase !== 'finished') kids.push(h('div', { class: 'tn-phrases' }, TEACHER_CHAT_PRESETS.map(p => btn(p, () => tSend(p), 'tn-chip'))),
          h('div', { class: 'tn-row' }, tInput, btn('Gönder', () => tSend(tInput.value), 'tn-btn tn-primary tn-small')),
          h('p', { class: 'tn-note', text: 'İki oyuncu da sizin iletinizi "Öğretmen" adıyla görür. Öğrenciler hazır ifadelerle yazar.' }));
        setTimeout(() => list.lastElementChild?.scrollIntoView({ block: 'nearest' }), 0);
        fill(chat, ...kids);
        return;
      }
      if (open && !v.chatDisabled && !v.paused) {
        const phase = v.phase === 'review' ? 'counting' : v.phase;
        kids.push(h('div', { class: 'tn-phrases' }, v.phrases.filter(p => p.phases.includes(phase)).map(p => btn(p.text, async () => {
          try { await api.chat(matchId, p.id); } catch (e) { showError(err, e); }
        }, 'tn-chip'))));
      }
      kids.push(h('div', { class: 'tn-row' },
        btn(v.chatMuted ? 'Sesi aç' : 'Sessize al', () => api.mute(matchId, !v.chatMuted), 'tn-btn tn-ghost tn-small'),
        btn('Hakem çağır', askReferee, 'tn-btn tn-ghost tn-small', { disabled: v.phase === 'finished' })));
      setTimeout(() => list.lastElementChild?.scrollIntoView({ block: 'nearest' }), 0);
    }
    fill(chat, ...kids);
  }

  const theirs = v => (v?.chat || []).filter(m => !m.mine && !m.system).length;
  let stateSeq = 0;
  const onState = raw => {
    const seq = ++stateSeq;
    (isTeacher ? reveal(raw) : Promise.resolve(raw)).then(v => { if (seq === stateSeq) applyState(v); });
  };
  const applyState = v => {
    const before = view ? theirs(view) : null;
    view = { ...v, receivedAt: Date.now() };
    if (!chatOpen && before !== null && theirs(view) > before) unread += theirs(view) - before; // odak değişmez
    draw();
    paintClocks();
  };
  api.matchView(matchId).then(onState).catch(e => { if (e.status === 401) go('giris'); else showError(err, e); });
  repliesSlot.append(replies);
  if (!isTeacher) { loadReplies(); const rt = setInterval(loadReplies, 15_000); disposers.push(() => clearInterval(rt)); }
  disposers.push(api.subscribe(`/api/match/${matchId}/ws`, onState, s => { status.textContent = s === 'reconnecting' ? 'Bağlantı yeniden kuruluyor… Saat sunucuda işlemeye devam eder.' : ''; }));
  const paintClocks = clockTicker(() => view, clocks);
}

/* ── İzleme ── */

async function watchList() {
  const list = h('div', { class: 'tn-stack' });
  const paint = async () => {
    try {
      const { tables } = await api.live();
      const active = tables.filter(t => t.phase !== 'finished');
      const done = tables.filter(t => t.phase === 'finished').slice(0, 12);
      const row = t => h('a', { class: 'tn-card tn-tablecard', href: `#izle-${t.publicId}` },
        h('b', { text: t.result ? resultTr(t.result) : `Masa ${t.table} · Siyah – Beyaz` }),
        h('span', { class: 'tn-note', text: `${t.round}. tur · Masa ${t.table} · ${t.moves} hamle${t.result ? '' : ` · ${phaseTr[t.phase]}`}` }),
        t.result ? null : h('span', { text: `Siyah ${fmtClock(t.clock.black)} · Beyaz ${fmtClock(t.clock.white)}` }));
      fill(list,
        h('h2', { text: 'Canlı maçlar' }),
        active.length ? h('div', { class: 'tn-stack' }, active.map(row)) : h('p', { class: 'tn-note', text: 'Şu an canlı maç yok.' }),
        done.length ? h('h2', { text: 'Tamamlanan maçlar' }) : null,
        done.length ? h('div', { class: 'tn-stack' }, done.map(row)) : null);
    } catch (e) { fill(list, h('p', { class: 'tn-error', text: e.message })); }
  };
  screen(h('h1', { text: 'Maçları izle' }), h('p', { class: 'tn-note', text: 'Yalnız başlamış masalar görünür. İzlemek için hesap gerekmez; oyuncuların adı gösterilmez.' }), list, btn('← Turnuvaya dön', () => go(''), 'tn-btn tn-ghost'));
  await paint();
  const t = setInterval(paint, 10000);
  disposers.push(() => clearInterval(t));
}

function watch(publicId) {
  let view = null;
  const title = h('h1');
  const turn = h('p', { class: 'tn-turn', 'aria-live': 'polite' });
  const clocks = { black: h('span', { class: 'tn-clock' }), white: h('span', { class: 'tn-clock' }) };
  const boardHost = h('div', { class: 'tn-boardhost' });
  const meta = h('p', { class: 'tn-note' });
  screen(title,
    h('div', { class: 'tn-players' },
      h('div', { class: 'tn-player' }, h('span', { class: 'tn-dot tn-dot-b', 'aria-hidden': 'true' }), h('span', { text: 'Siyah' }), clocks.black),
      h('div', { class: 'tn-player' }, h('span', { class: 'tn-dot tn-dot-w', 'aria-hidden': 'true' }), h('span', { text: 'Beyaz' }), clocks.white)),
    turn, boardHost, meta, btn('Diğer masalar', () => go('izle'), 'tn-btn tn-ghost'));
  const onState = v => {
    if (v.phase === 'scheduled') { title.textContent = 'Bu masa henüz başlamadı'; return; }
    view = { ...v, receivedAt: Date.now() };
    title.textContent = `Masa ${v.table} · Siyah – Beyaz`;
    turn.textContent = v.result ? `${resultTr(v.result)}${scoreTr(v.result.score)}` : v.phase === 'counting' ? 'Sayım yapılıyor.' : turnTr(v.toPlay);
    renderBoard(boardHost, { grid: v.grid, size: v.size, lastMove: v.lastMove });
    meta.textContent = `${v.moves.length} hamle${v.lastMove ? ` · son: ${colorTr(v.lastMove.color)} ${v.lastMove.pass ? 'pas' : coordName(v.lastMove.x, v.lastMove.y)}` : ''}`;
  };
  api.watch(publicId).then(onState).catch(() => { title.textContent = 'Masa bulunamadı'; });
  disposers.push(api.subscribe(`/api/watch/${publicId}/ws`, onState));
  clockTicker(() => view, clocks);
}

/* ── Öğretmen ── */

function teacherLogin() {
  const err = errorBox();
  const pw = h('input', { id: 'tn-tpw', class: 'tn-input', type: 'password', autocomplete: 'current-password', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false' });
  const code = h('input', { id: 'tn-tcode', class: 'tn-input', inputmode: 'numeric', pattern: '[0-9 ]*', maxlength: 7, autocomplete: 'one-time-code' });
  screen(h('h1', { text: 'Öğretmen girişi' }),
    h('label', { for: 'tn-tpw', text: 'Parola' }), withReveal(pw),
    h('label', { for: 'tn-tcode', text: 'Doğrulama uygulamasındaki 6 haneli kod' }), code, err,
    h('p', { class: 'tn-note', text: 'Her kod yalnız bir kez geçer. Başka cihazda girdiyseniz uygulamada yeni kodu bekleyin. Üç hatalı denemede giriş bir süre kilitlenir.' }),
    btn('Gir', async () => {
      // Telefonda yapıştırınca gelen boşluklar ve uzun tire/eksi benzerleri parolayı bozmasın.
      const password = pw.value.trim().replace(/[\u2010-\u2015\u2212]/g, '-');
      const otp = code.value.replace(/\D/g, '');
      try { await api.teacherLogin(password, otp); route(); } catch (e) { showError(err, e); }
    }, 'tn-btn tn-primary tn-big'),
    btn('Geri', () => go(''), 'tn-btn tn-ghost'));
}

/** Bu tarayıcıda açılmış anahtar sunucudakiyle aynıysa onu kullanır. */
let keyStatus = null;
async function ensureTeacherKey() {
  if (teacherKey) return teacherKey;
  keyStatus = await api.teacher.key();
  const local = await loadTeacherKey();
  if (local && keyStatus.publicKey && local.x === keyStatus.publicKey.x) teacherKey = local.key;
  else if (local) await clearTeacherKey();
  return teacherKey;
}

/** İlk girişte anahtar oluşturma; başka cihazda ya da yeniden girişte anahtarı açma. */
function teacherKeyScreen() {
  const err = errorBox();
  const st = keyStatus;
  const pw = id => h('input', { id, class: 'tn-input', type: 'password', autocomplete: 'new-password', minlength: MIN_PASSPHRASE });
  const busyBtn = (label, fn) => {
    const b = btn(label, async () => {
      b.disabled = true; const old = b.textContent; b.textContent = 'Hazırlanıyor…'; err.textContent = '';
      try { await fn(); } catch (e) { showError(err, e); } finally { b.disabled = false; b.textContent = old; }
    }, 'tn-btn tn-primary tn-big');
    return b;
  };
  const create = () => {
    const p1 = pw('tn-kp1'), p2 = pw('tn-kp2');
    screen(h('h1', { text: 'Ad şifreleme anahtarı' }),
      h('p', { text: 'Öğrencilerin adı ve okul numarası, kendi cihazlarında bu anahtarla şifrelenip gönderilir. Sunucu adları göremez; yalnız siz, bu parolayla açabilirsiniz.' }),
      h('p', { class: 'tn-error', text: 'Bu parolayı unutursanız öğrenci adları kurtarılamaz. Bir kâğıda yazıp güvenli bir yerde saklayın.' }),
      h('label', { for: 'tn-kp1', text: `Anahtar parolası (en az ${MIN_PASSPHRASE} karakter, giriş parolanızdan farklı)` }), withReveal(p1),
      h('label', { for: 'tn-kp2', text: 'Anahtar parolasını tekrar yazın' }), withReveal(p2), err,
      busyBtn('Anahtarı oluştur', async () => {
        if (p1.value.length < MIN_PASSPHRASE) { err.textContent = `Parola en az ${MIN_PASSPHRASE} karakter olmalı.`; return; }
        if (p1.value !== p2.value) { err.textContent = 'Parolalar aynı değil.'; return; }
        const keys = await generateTeacherKeys();
        const wrapped = await wrapPrivateKey(keys.privateKey, p1.value);
        await api.teacher.setKey(keys.publicJwk, wrapped);
        teacherKey = await unwrapPrivateKey(wrapped, p1.value);   // dışa aktarılamayan kopya
        await saveTeacherKey(teacherKey, keys.publicJwk);
        info = await api.info();
        route();
      }),
      btn('Çıkış', teacherLogout, 'tn-btn tn-ghost'));
  };
  if (!st.publicKey) return create();
  const p = h('input', { id: 'tn-kp', class: 'tn-input', type: 'password', autocomplete: 'current-password' });
  screen(h('h1', { text: 'Anahtarı açın' }),
    h('p', { text: 'Öğrenci adlarını görmek için ad şifreleme anahtarınızın parolasını yazın. Anahtar yalnız bu tarayıcıda açılır; çıkış yapınca silinir.' }),
    h('label', { for: 'tn-kp', text: 'Anahtar parolası' }), withReveal(p), err,
    busyBtn('Anahtarı aç', async () => {
      try { teacherKey = await unwrapPrivateKey(st.wrapped, p.value); }
      catch (e) { if (e.message === 'WRONG_PASSPHRASE') { err.textContent = 'Parola yanlış.'; return; } throw e; }
      await saveTeacherKey(teacherKey, st.publicKey);
      route();
    }),
    st.locked ? h('p', { class: 'tn-note', text: 'Parolayı unuttuysanız: kayıtlı öğrencilerin adları bu anahtar olmadan açılamaz.' })
      : btn('Parolayı unuttum: yeni anahtar oluştur (henüz kayıt yok)', create, 'tn-btn tn-ghost'),
    btn('Çıkış', teacherLogout, 'tn-btn tn-ghost'));
}

async function teacher(tab) {
  if (session.read()?.role !== 'teacher') return teacherLogin();
  try { if (!(await ensureTeacherKey())) return teacherKeyScreen(); }
  catch (e) { if (e.status === 401) return teacherLogin(); throw e; }
  const tabs = [['liste', 'Öğrenci listesi'], ['kayitlar', 'Kayıtlar'], ['tur', 'Tur yönetimi'], ['canli', 'Canlı masalar'], ['mesajlar', lastUnread ? `Mesajlar (${lastUnread})` : 'Mesajlar'], ['sonuclar', 'Sonuçlar']];
  const body = h('div', { class: 'tn-stack' });
  screen(h('div', { class: 'tn-row tn-between' }, h('h1', { text: 'Öğretmen' }), btn('Çıkış', teacherLogout, 'tn-btn tn-ghost tn-small')),
    h('nav', { class: 'tn-tabs', 'aria-label': 'Öğretmen bölümleri' }, tabs.map(([id, label]) => h('a', { href: `#ogretmen/${id}`, class: id === tab ? 'on' : '', 'aria-current': id === tab ? 'page' : null, text: label }))),
    body);
  try {
    await backfillNameChecks().catch(e => { if (e.status === 401) throw e; });
    await backfillShownNames().catch(e => { if (e.status === 401) throw e; });
    if (tab === 'liste') await teacherRoster(body);
    else if (tab === 'kayitlar') await teacherEntries(body);
    else if (tab === 'tur') await teacherRound(body);
    else if (tab === 'canli') await teacherLive(body);
    else if (tab === 'mesajlar') await teacherMessages(body);
    else await teacherResults(body);
  } catch (e) {
    if (e.status === 401) return teacherLogin();
    body.append(h('p', { class: 'tn-error', text: e.message }));
  }
}

/* Öğrenci listesi: yalnız listedeki okul numaraları kayıt olabilir. Liste bu
   tarayıcıda öğretmen anahtarıyla şifrelenir; sunucu adı ve numarayı açamaz. */
const rosterReason = { NO_NUMBER: 'okul numarası yok', MANY_NUMBERS: 'birden fazla numara', NO_NAME: 'ad ve soyad eksik', DUPLICATE: 'numara tekrar ediyor' };

async function readListFile(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1254').decode(buf); } // Türkçe Excel CSV'si
}

/* Ad kontrolünden önce yüklenen liste satırları: öğretmen paneli açıldığında
   adların sade biçimi bir kez sunucuya eklenir (kayıtta 2 harf paylı kontrol için). */
/** Rakibin kartında görünecek adlar: anahtar yalnız bu tarayıcıda olduğundan adları burada açıp gönderir. */
let shownDone = false;
async function backfillShownNames(force = false) {
  if (shownDone && !force) return;
  const d = await T.entries();
  const ok = v => typeof v === 'string' && v !== '(çözülemedi)' && !isSealed(v);
  const rows = d.entries.filter(e => e.active && !e.shown && (ok(e.listName) || ok(e.name))).map(e => ({ id: e.id, name: ok(e.listName) ? e.listName : e.name }));
  if (rows.length) await api.teacher.shownNames(rows);
  shownDone = true;
}

let nameChecksDone = false, nameChecksError = '';
async function backfillNameChecks(force = false) {
  if (nameChecksDone && !force) return;
  try {
    const d = await T.allowlist();
    const unchecked = d.entries.filter(e => !e.checked && typeof e.name === 'string' && e.name !== '(çözülemedi)' && !isSealed(e.name));
    if (unchecked.length) await api.teacher.addNameChecks(unchecked.map(e => ({ key: e.key, nameCheck: e.name })));
    nameChecksDone = true; nameChecksError = '';
  } catch (e) { nameChecksError = e.message || 'bağlantı hatası'; throw e; }
}

function nameCheckStatus(d, body) {
  const ready = d.entries.filter(e => e.checked).length, missing = d.total - ready;
  if (!missing) return h('p', { class: 'tn-ok', role: 'status', text: `✓ Ad kontrolü hazır: ${ready} / ${d.total}` });
  const err = errorBox();
  return h('div', { class: 'tn-stack', role: 'status' },
    h('p', { class: 'tn-error', text: `⚠ Ad kontrolü eksik: ${ready} / ${d.total}. ${missing} öğrenci için ad kontrolü yapılamıyor.` }),
    nameChecksError ? h('p', { class: 'tn-note', text: `Son deneme: ${nameChecksError}` }) : null,
    btn('Şimdi ekle', async () => {
      try { await backfillNameChecks(true); await teacherRoster(body); }
      catch (e) { showError(err, e); }
    }, 'tn-btn tn-primary'), err);
}

async function teacherRoster(body, show = 'all') {
  const d = await T.allowlist();
  const reg = d.entries.filter(e => e.registered).length;
  const list = d.entries.filter(e => show === 'all' || (show === 'missing' ? !e.registered : e.registered))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'tr'));
  const text = h('textarea', { id: 'tn-roster', class: 'tn-input tn-roster', rows: 8, spellcheck: 'false',
    placeholder: 'Her satıra bir öğrenci. Excel\'den yapıştırabilirsiniz:\nAyşe Kaya\t1234\nMert Yılmaz\t1235' });
  const file = h('input', { id: 'tn-rosterfile', type: 'file', accept: '.csv,.txt,text/csv,text/plain', class: 'tn-input' });
  file.addEventListener('change', async () => { if (file.files[0]) { text.value = await readListFile(file.files[0]); preview(); } });
  let mode = d.total ? 'add' : 'replace';
  const modeBox = h('div', { class: 'tn-chips' });
  const paintMode = () => fill(modeBox,
    btn('Listeye ekle', () => { mode = 'add'; paintMode(); }, `tn-chip${mode === 'add' ? ' on' : ''}`, { 'aria-pressed': String(mode === 'add'), disabled: !d.total }),
    btn('Listeyi baştan yükle', () => { mode = 'replace'; paintMode(); }, `tn-chip${mode === 'replace' ? ' on' : ''}`, { 'aria-pressed': String(mode === 'replace') }));
  paintMode();
  const out = h('div', { class: 'tn-stack' });
  const err = errorBox();
  let parsed = null;
  const preview = () => {
    parsed = parseRoster(text.value);
    const { rows, errors } = parsed;
    fill(out,
      h('p', { class: rows.length ? 'tn-ok' : 'tn-note', role: 'status', text: rows.length ? `${rows.length} öğrenci okundu.` : 'Okunacak satır yok.' }),
      errors.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `${errors.length} satır alınmayacak` }),
        h('ul', {}, errors.slice(0, 30).map(e => h('li', { text: `${e.line}. satır: ${rosterReason[e.reason]}${e.first ? ` (${e.first}. satırla aynı)` : ''} — "${e.text}"` })))) : null,
      rows.length ? h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
        h('thead', {}, h('tr', {}, ['Satır', 'Ad soyad', 'Okul no'].map(t => h('th', { text: t })))),
        h('tbody', {}, rows.slice(0, 12).map(r => h('tr', {}, h('td', { text: String(r.line) }), h('td', { text: r.name }), h('td', { text: r.schoolNo })))))) : null,
      rows.length > 12 ? h('p', { class: 'tn-note', text: `… ve ${rows.length - 12} öğrenci daha.` }) : null);
  };
  text.addEventListener('input', () => { parsed = null; });
  const save = btn('Listeyi kaydet', async () => {
    if (!parsed) preview();
    if (!parsed.rows.length) return (err.textContent = 'Önce listeyi yapıştırın ya da dosya seçin.');
    if (mode === 'replace' && d.total && !(await confirmDialog(`Liste baştan yüklensin mi? Eski listedeki, henüz kaydolmamış ${d.total - reg} öğrenci kayıt olamaz hâle gelir. Kaydolmuş öğrenciler etkilenmez.`, 'Baştan yükle'))) return;
    save.disabled = true; err.textContent = '';
    try {
      const pub = (await api.info()).teacherKey || (await T.key()).publicKey;
      const entries = [];
      for (const r of parsed.rows) entries.push({ schoolNo: r.schoolNo, schoolNoSealed: await seal(r.schoolNo, pub), name: await seal(r.name, pub), nameCheck: r.name });
      const res = await api.teacher.saveAllowlist(entries, mode);
      info = await api.info();
      await teacherRoster(body);
      body.prepend(h('p', { class: 'tn-ok', role: 'status', text: `Liste kaydedildi: toplam ${res.total} öğrenci.${info.registrationOpen ? ' Kayıt açık.' : ''}` }));
    } catch (e) { showError(err, e); save.disabled = false; }
  }, 'tn-btn tn-primary');
  fill(body,
    lateRegistrationBox(d, body),
    h('section', { class: `tn-card${d.total ? '' : ' tn-warn'}` },
      h('h2', { text: 'Öğrenci listesi' }),
      h('p', { class: 'tn-big-text', text: d.total ? `Listede ${d.total} öğrenci · ${reg} tanesi kayıt oldu` : 'Henüz liste yok. Liste yüklenmeden kayıt açılmaz.' }),
      d.total ? nameCheckStatus(d, body) : null,
      h('p', { class: 'tn-note', text: 'Yalnız bu listedeki okul numaraları kayıt olabilir; öğrencinin yazdığı ad listedekinden en çok 2 harf farklı olabilir. Adlar ve numaralar bu tarayıcıda öğretmen anahtarıyla şifrelenir; ad kontrolü için adın sade bir kopyası sunucu anahtarıyla saklanır.' })),
    h('section', { class: 'tn-card' },
      h('h2', { text: d.total ? 'Liste ekle ya da güncelle' : 'Listeyi yükle' }),
      h('label', { for: 'tn-roster', text: 'Excel\'den yapıştırın: ad, soyad ve okul numarası sütunları' }), text,
      h('label', { for: 'tn-rosterfile', text: 'ya da CSV / metin dosyası seçin' }), file,
      d.total ? modeBox : null,
      h('div', { class: 'tn-row' }, btn('Önizle', preview, 'tn-btn'), save), err, out),
    d.total ? h('section', { class: 'tn-card' },
      h('h2', { text: 'Listedekiler' }),
      h('div', { class: 'tn-chips' },
        [['all', `Tümü (${d.total})`], ['missing', `Kaydolmayan (${d.total - reg})`], ['done', `Kaydolan (${reg})`]].map(([k, l]) =>
          btn(l, () => teacherRoster(body, k), `tn-chip${show === k ? ' on' : ''}`, { 'aria-pressed': String(show === k) }))),
      h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
        h('thead', {}, h('tr', {}, ['Ad soyad', 'Okul no', 'Kayıt'].map(t => h('th', { text: t })))),
        h('tbody', {}, list.map(e => h('tr', {}, h('td', { text: e.name }), h('td', { text: e.schoolNo }), h('td', { text: e.registered ? (e.lateRound ? `✓ kayıtlı (${e.lateRound}. turdan)` : '✓ kayıtlı') : '—' }))))))) : null);
}

/**
 * Turlar arasında, listedeki ama kaydolmamış öğrencilere sonraki tur için
 * kayıt hakkı. Sonraki turun eşleşmesi yayınlanınca kayıt kendiliğinden kapanır.
 */
function lateRegistrationBox(d, body) {
  if (!d.rulesLocked || !d.total) return null;
  const missing = d.entries.filter(e => !e.registered).length;
  const late = d.entries.filter(e => e.lateRound && e.lateRound === d.lateRound).length;
  const err = errorBox();
  const toggle = async open => {
    try { await T.setLateRegistration(open); info = await api.info(); await teacherRoster(body); }
    catch (e) { showError(err, e); }
  };
  if (d.lateRound) {
    return h('section', { class: 'tn-card tn-ok-card tn-late' },
      h('h2', { text: `✓ ${d.lateRound}. tur için yeni kayıt açık` }),
      h('p', { text: `Listede olup henüz kaydolmamış ${missing} öğrenci kayıt olabilir.${late ? ` Şimdiye kadar ${late} öğrenci yeni kayıt oldu.` : ''}` }),
      h('p', { class: 'tn-note', text: `Yeni kaydolanlar ${d.lateRound}. turdan itibaren 0 puanla başlar. ${d.lateRound}. turun eşleşmesini yayınladığınızda kayıt kendiliğinden kapanır; eşleşmeyi kayıtlar bitince oluşturun.` }),
      h('div', { class: 'tn-row' }, btn('Yeni kaydı kapat', () => toggle(false), 'tn-btn')), err);
  }
  if (!d.lateCandidate) {
    return h('section', { class: 'tn-card tn-late' },
      h('h2', { text: 'Sonraki tur için yeni kayıt' }),
      h('p', { class: 'tn-note', text: 'Yeni kayıt yalnız bir tur kapandıktan sonra, sonraki turun eşleşmesi yayınlanmadan açılabilir.' }));
  }
  return h('section', { class: 'tn-card tn-late' },
    h('h2', { text: `${d.lateCandidate}. tur için yeni kayıt` }),
    h('p', { text: `Listede olup henüz kaydolmamış ${missing} öğrenci var. Kaydı açarsanız ${d.lateCandidate}. turdan itibaren 0 puanla katılabilirler.` }),
    h('p', { class: 'tn-note', text: `Yalnız listedeki okul numaraları kayıt olabilir. ${d.lateCandidate}. turun eşleşmesini yayınladığınızda kayıt kendiliğinden kapanır.` }),
    h('div', { class: 'tn-row' }, btn(`${d.lateCandidate}. tur için yeni kayıt aç`, async () => {
      if (!(await confirmDialog(`${d.lateCandidate}. tur için yeni kayıt açılsın mı? Kaydolmamış ${missing} öğrenci kayıt olabilecek.`, 'Kaydı aç'))) return;
      toggle(true);
    }, 'tn-btn tn-primary')), err);
}

async function teacherEntries(body, filter = '') {
  const d = await T.entries();
  const rows = d.entries.filter(e => !filter || e.section === filter);
  // Yalnız öğrencinin önceden saat seçtiği turlar; sonraki turlarda saati rakipler eşleşmeden sonra belirler.
  const slotRoundsOpen = Object.keys(d.slots || {}).map(Number).filter(r => (d.slots[r] || []).length && r <= (info.rules?.slotRounds ?? 5));
  const noSlot = d.entries.filter(e => e.active && slotRoundsOpen.some(r => !e.availability[r]?.count));
  const mismatch = d.entries.filter(e => e.listName && !sameName(e.listName, e.name));
  const unranked = d.entries.filter(e => e.active && slotRoundsOpen.some(r => e.availability[r]?.count && !e.availability[r]?.ranked));
  const status = h('p', { class: 'tn-note', role: 'status' });
  fill(body, 
    h('div', { class: 'tn-row tn-between' },
      h('p', { text: `${d.entries.filter(e => e.active).length} aktif kayıt` }),
      btn(d.registrationOpen ? 'Kaydı kapat' : 'Kaydı aç', async () => { await T.setRegistration(!d.registrationOpen); teacherEntries(body, filter); }, 'tn-btn tn-small', { disabled: d.rulesLocked })),
    h('div', { class: 'tn-chips' }, ['', ...d.sections].map(s => btn(s || 'Tümü', () => teacherEntries(body, s), `tn-chip${filter === s ? ' on' : ''}`, { 'aria-pressed': String(filter === s) }))),
    d.allowTotal ? null : h('section', { class: 'tn-card tn-warn' }, h('b', { text: 'Öğrenci listesi yüklenmedi; kayıt kapalı.' }), h('p', {}, h('a', { href: '#ogretmen/liste', text: 'Öğrenci listesini yükle →' }))),
    unranked.length ? h('section', { class: 'tn-card' }, h('b', { text: `Saatlerini henüz tercih sırasıyla seçmeyen: ${unranked.length} öğrenci` }),
      h('p', { class: 'tn-note', text: 'Kartlarında "saatlerini yeniden seç" bildirimi görünüyor. Seçmezlerse eski seçimleri, işaretledikleri sırayla kullanılır.' })) : null,
    mismatch.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `Listedeki adla uyuşmayan kayıt: ${mismatch.length}` }), h('p', { class: 'tn-note', text: 'Numara listede var ama yazılan ad farklı. Öğrenciyle konuşup doğrulayın.' })) : null,
    noSlot.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `Uygun saat bildirmeyen ya da "Hiçbiri uymuyor" diyen: ${noSlot.length}` }), h('p', { text: noSlot.map(e => `${e.name} (${e.section})`).join(', ') })) : null,
    h('p', { class: 'tn-note', text: 'İlk eşleştirmeden önce kayıtları sınıf listesiyle karşılaştırıp "Doğrulandı" işaretleyin. "✉ Mesaj" ile öğrenciye yazabilirsiniz; mesaj öğrencinin kartında görünür, yanıtı Mesajlar sekmesine gelir.' }),
    status,
    h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
      h('thead', {}, h('tr', {}, ['Ad soyad', 'No', 'Şube', 'Takma ad', 'Saatler', 'Doğrulandı', ''].map(t => h('th', { text: t })))),
      h('tbody', {}, rows.map(e => h('tr', { class: e.active ? '' : 'tn-off' },
        h('td', {}, e.name, e.listName && !sameName(e.listName, e.name) ? h('span', { class: 'tn-mismatch', text: ` ⚠ listede: ${e.listName}` }) : null), h('td', { text: e.schoolNo }), h('td', { text: e.section }), h('td', { text: e.nickname }),
        h('td', { text: slotRoundsOpen.map(r => `${r}: ${e.availability[r]?.noneFit ? 'yok' : String(e.availability[r]?.count ?? 0)}`).join(' · ') || '—' }),
        h('td', {}, h('input', { type: 'checkbox', checked: e.verified, 'aria-label': `${e.name} doğrulandı`, onchange: ev => T.verify(e.id, ev.target.checked) })),
        h('td', { class: 'tn-acts' }, e.active ? btn('✉ Mesaj', async () => {
          if (await teacherMessageDialog(e.id, e.name)) status.textContent = `Mesaj ${e.name} adlı öğrenciye gitti.`;
        }, 'tn-btn tn-small tn-emsg', { 'aria-label': `${e.name} adlı öğrenciye mesaj yaz` }) : null, btn(e.resetPending ? 'Sıfırlama açık' : 'Şifre sıfırla', async () => {
          if (await confirmDialog(`${e.name} için şifre sıfırlama başlatılsın mı? Öğrenciyi okulda tanıdığınızdan emin olun. Açık oturumları kapanır.`, 'Başlat')) { await T.resetPin(e.id); teacherEntries(body, filter); }
        }, 'tn-btn tn-small tn-ghost'))))))));
}

/** "16.30, 17.45" → Türkiye saatiyle epoch ms. */
function parseSlots(date, times) {
  return times.split(/[,\s]+/).filter(Boolean).map(t => {
    const m = t.match(/^(\d{1,2})[.:](\d{2})$/);
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
    return Date.parse(`${date}T${m[1].padStart(2, '0')}:${m[2]}:00+03:00`);
  }).filter(Number.isFinite);
}

async function teacherRound(body) {
  const live = await T.live();
  const entries = await T.entries();
  const done = live.status === 'final';
  // Yayındaki tur kapanmadan yeni eşleşme yapılamaz; kapanmış turdan sonra sıradaki tur gelir.
  const open = live.roundStatus === 'published';
  const nextRound = live.draftRound || (live.round ? live.round + (open ? 0 : 1) : 1);
  const err = errorBox();
  const out = h('div', { class: 'tn-stack' });
  // Saat açma: tur, gün ve saat dokunarak seçilir; elle saat de eklenebilir.
  const pick = teacherRound.pick ||= { round: Math.min(info.rules.rounds, nextRound), days: new Set(), times: new Set() };
  const slotHost = h('section', { class: 'tn-card tn-slotmaker' });
  // Hazır saatler: oyun aralığında (18.00–22.00) yalnız tam saatler; son başlangıç oyun bitişini aşmaz.
  const toMin = t => { const [a, b] = t.split('.').map(Number); return a * 60 + b; };
  const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`;
  const win = info.rules.slotWindow || { from: '18.00', to: '22.00' };
  const lastStart = toMin(win.to) - (info.rules.slotMinutes || 75);
  const PRESET = [];
  for (let m = Math.ceil(toMin(win.from) / 60) * 60; m <= lastStart; m += 60) PRESET.push(fromMin(m));
  const custom = h('input', { id: 'tn-stimes', class: 'tn-input', placeholder: 'Başka tam saat: 17.00', inputmode: 'decimal' });
  const paintSlots = () => {
    const today = Date.parse(ymd(Date.now()) + 'T12:00:00+03:00');
    const days = Array.from({ length: 21 }, (_, k) => today + k * 86400000);
    const chosen = [...pick.days].sort().flatMap(d => parseSlots(d, [...pick.times].join(',')));
    const prev = (entries.slots[pick.round] || []);
    const fresh = chosen.filter(ms => !prev.some(x => x.startsAt === ms));
    const published = live.round >= pick.round && live.tables.length > 0;
    fill(slotHost,
      h('h2', { text: 'Randevu saatleri' }),
      h('p', { class: 'tn-label', text: 'Adım 1 · Hangi tur?' }),
      h('div', { class: 'tn-chips' }, Array.from({ length: info.rules.rounds }, (_, k) => k + 1).map(r =>
        btn(`${r}. tur`, () => { pick.round = r; paintSlots(); }, `tn-chip${pick.round === r ? ' on' : ''}`, { 'aria-pressed': String(pick.round === r) }))),
      prev.length ? h('div', { class: 'tn-existing' }, h('p', { class: 'tn-label', text: `${pick.round}. turda açık saatler` }),
        h('div', { class: 'tn-chips' }, prev.map(x => btn(`${x.label} ✕`, async () => {
          if (!(await confirmDialog(`${x.label} saatini kaldırayım mı? Bu saati seçen öğrencilerin seçimi düşer.`, 'Kaldır'))) return;
          try { await T.slots(pick.round, prev.filter(y => y.id !== x.id).map(y => y.startsAt)); info = await api.info(); teacherRound(body); } catch (e) { showError(err, e); }
        }, 'tn-chip tn-chip-x', { 'aria-label': `${x.label} saatini kaldır`, disabled: published })))) : h('p', { class: 'tn-note', text: `${pick.round}. tur için henüz saat yok.` }),
      h('p', { class: 'tn-label', text: 'Adım 2 · Turun 2 günü' }),
      h('p', { class: 'tn-note', text: pick.round > info.rules.slotRounds
        ? `Bu turda öğrenciler önceden saat seçmez. Masalar açtığınız saatlere eşit dağıtılır (ör. cuma 20.00 ve cumartesi 20.00). Eşleşme yayınlanınca rakipler, yayının ertesi gününden turun son gününe kadar ${win.from} ile ${fromMin(lastStart)} arasında başka bir saat teklif edebilir; teklifler maç saatinden 30 dakika öncesine kadar açıktır.`
        : `Her tur 2 gün sürer. Öğrenciler bu günlerdeki saatlerden ${info.rules.slotPicks || 3} tanesini işaretler; eşleşme ortak saate göre yapılır.` }),
      h('div', { class: 'tn-dates' }, days.map(ms => {
        const k = ymd(ms), on = pick.days.has(k), dp = dayParts(ms);
        return btn('', () => { on ? pick.days.delete(k) : pick.days.add(k); paintSlots(); }, `tn-date${on ? ' on' : ''}`, { 'aria-pressed': String(on), 'aria-label': `${dp.day} ${dp.month} ${dp.weekday}` });
      }).map((b, k) => { const dp = dayParts(days[k]); b.replaceChildren(h('span', { text: dayRel(days[k]) || new Intl.DateTimeFormat('tr-TR', { ...tz, weekday: 'short' }).format(days[k]) }), h('b', { text: dp.day }), h('span', { text: new Intl.DateTimeFormat('tr-TR', { ...tz, month: 'short' }).format(days[k]) })); return b; })),
      h('p', { class: 'tn-label', text: pick.round > info.rules.slotRounds ? 'Adım 3 · Eşleşmedeki saatler (masalar bunlara eşit dağıtılır; anlaşamayan masa kendi saatinde oynar)' : `Adım 3 · Başlangıç saatleri (tam saatler, ${win.from}–${win.to})` }),
      h('div', { class: 'tn-chips' }, [...new Set([...PRESET, ...pick.times])].sort().map(t => {
        const on = pick.times.has(t);
        return btn(t, () => { on ? pick.times.delete(t) : pick.times.add(t); paintSlots(); }, `tn-chip${on ? ' on' : ''}`, { 'aria-pressed': String(on) });
      })),
      h('div', { class: 'tn-row' }, custom, btn('Saat ekle', () => {
        const t = custom.value.trim().replace(':', '.');
        if (!/^([01]?\d|2[0-3])\.00$/.test(t)) return (err.textContent = 'Yalnız tam saat ekleyebilirsin: 17.00 gibi.');
        pick.times.add(t.padStart(5, '0')); custom.value = ''; err.textContent = ''; paintSlots();
      }, 'tn-btn tn-small')),
      h('p', { class: 'tn-note', role: 'status', text: fresh.length ? `${pick.round}. tura ${fresh.length} yeni saat eklenecek: ${fresh.map(ms => `${dayKey(ms)} ${dayParts(ms).day} ${dayParts(ms).month} ${timeKey(ms)}`).join(', ')}` : 'Gün ve saat seçince eklenecek saatler burada görünür.' }),
      published ? h('p', { class: 'tn-error', text: 'Bu tur yayınlandı; saatleri artık değişmez.' }) : null,
      btn(fresh.length ? `${fresh.length} saati kaydet` : 'Saatleri kaydet', async () => {
        try {
          await T.slots(pick.round, [...prev.map(x => x.startsAt), ...fresh]);
          pick.days.clear(); pick.times.clear();
          info = await api.info(); teacherRound(body);
        } catch (e) { showError(err, e); }
      }, 'tn-btn tn-primary', { disabled: !fresh.length || published }), err);
  };
  paintSlots();
  fill(body, 
    done ? h('section', { class: 'tn-card' }, h('h2', { text: 'Turnuva tamamlandı' }), h('p', { text: 'Beşinci tur kapandı. Nihai sıralama Sonuçlar bölümünde.' })) : null,
    slotHost,
    done ? null : open ? h('section', { class: 'tn-card tn-notice' }, h('h2', { text: `${live.round}. tur yayında` }),
      h('p', { class: 'tn-big-text', text: `${live.tables.length} masa · ${live.tables.filter(t => t.summary?.phase === 'finished').length} biten` }),
      h('p', { text: live.tables.every(t => t.summary?.phase === 'finished')
        ? `Tüm masalar bitti. Turu Canlı masalar bölümünden kapatın; ${live.round + 1}. turun eşleşmesi ondan sonra yapılır.`
        : `${live.round + 1}. turun eşleşmesi bu tur kapanınca yapılır. Saatleri şimdiden açabilirsiniz.` }),
      h('a', { href: '#ogretmen/canli', text: 'Canlı masalara git →' }))
    : h('section', { class: 'tn-card' }, h('h2', { text: `${nextRound}. tur eşleşmesi` }),
      h('p', { class: 'tn-note', text: nextRound <= info.rules.slotRounds ? 'Yalnız aynı gün ve saati işaretlemiş öğrenciler eşleşir; puan ve daha önce karşılaşmamış olma da gözetilir.' : 'Bu turda önce puan ve tekrar kuralına göre eşleşir; öğrenciler önceden saat seçmez. Masalar açtığınız saatlere eşit dağıtılır; rakipler kartlarından maç saatinden 30 dakika öncesine kadar başka bir saatte anlaşabilir.' }),
      btn('Eşleşme oluştur', async () => { try { showDraft(out, (await T.draft()).round, body); } catch (e) { showError(err, e); } }, 'tn-btn tn-primary tn-big'),
      out));
}

function showDraft(out, d, body) {
  const err = errorBox();
  fill(out, 
    d.feasibility && !d.feasibility.ok ? h('p', { class: 'tn-error', text: `Beş tur tekrarsız oyun bu havuzda mümkün değil: en az ${d.feasibility.need} oyuncu gerekir.` }) : null,
    d.absent?.length ? h('section', { class: 'tn-card' }, h('b', { text: `${d.no - 1}. turda maçına gelmeyen ${d.absent.length} öğrenci önce kendi aralarında eşleştirildi.` }),
      h('p', { class: 'tn-note', text: `Ortak saati olan gelmeyenler birbiriyle eşleşir; kalanlar gelenlerle eşleşir. Bay aynı puanda önce maçına gelenlere verilir. Tabloda "gelmedi" etiketiyle görünürler. Eşleşen gelmeyen–gelmeyen masa: ${d.pairs.filter(p => p.blackAbsent && p.whiteAbsent).length}.` })) : null,
    h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
      h('thead', {}, h('tr', {}, ['Masa', 'Siyah', 'Beyaz', 'Saat', ''].map(t => h('th', { text: t })))),
      h('tbody', {}, d.pairs.map(p => h('tr', {},
        h('td', { text: String(p.table) }),
        h('td', {}, `${p.black.name} (${p.black.section})`, p.blackAbsent ? h('span', { class: 'tn-absent', text: 'gelmedi' }) : null),
        h('td', {}, `${p.white.name} (${p.white.section})`, p.whiteAbsent ? h('span', { class: 'tn-absent', text: 'gelmedi' }) : null),
        h('td', { text: p.slotLabel || 'saat yok' }),
        h('td', {}, btn('Renkleri değiştir', async () => { await T.swapColors(d.no, p.table, 'öğretmen değiştirdi'); showDraft(out, (await T.draft(d.seed)).round, body); }, 'tn-btn tn-small tn-ghost'))))))),
    d.bye ? h('p', { text: `Bay: ${d.bye.name} (${d.bye.section}) · 1 puan, rakip ve renk yok.` }) : null,
    d.unpaired.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: 'Eşleşemeyenler (bay ya da mağlubiyet sayılmaz)' }),
      h('p', { text: d.unpaired.map(u => `${u.name} (${u.section})`).join(', ') }),
      h('p', { class: 'tn-note', text: d.reasons.map(r => ({ NO_COMMON_SLOT: 'Ortak saat yok: ek saat açın ya da öğrenciden yeni saat isteyin.', NO_NEW_OPPONENT: 'Yeni rakip kalmadı.', NO_COMPLETE_MATCHING: 'Tam eşleşme bulunamadı.', REPEATED_BYE: 'Bay ikinci kez veriliyor.' }[r.code] || r.code)).join(' ') })) : null,
    err,
    btn(`${d.no}. turu yayınla`, async () => {
      try { await backfillShownNames(true).catch(() => {}); await T.publish(d.no, d.draftVersion); go('ogretmen/canli'); } catch (e) { showError(err, e); }
    }, 'tn-btn tn-primary tn-big'));
}

/** Okul panosu için eşleşme listesi: yalnız bu sayfa yazdırılır. */
function printPairings(d, withNames) {
  const rows = [...d.tables].sort((a, b) => (a.scheduledAt || 0) - (b.scheduledAt || 0) || a.table - b.table);
  const who = (name, section, nick) => (withNames ? `${name}${section ? ` (${section})` : ''}` : nick || '—');
  const sheet = h('div', { class: 'tn-print' },
    h('h1', { text: `Okul Go Turnuvası · ${d.round}. tur eşleşmeleri` }),
    h('p', { text: 'Maç saatinde antalyago.net → Okul Turnuvası → Oyuncu girişi. Okul numaran ve 4 haneli şifrenle gir, "Maçıma gir"e dokun.' }),
    h('table', {},
      h('thead', {}, h('tr', {}, ['Gün ve saat', 'Masa', 'Siyah ⚫', 'Beyaz ⚪'].map(t => h('th', { text: t })))),
      h('tbody', {}, rows.map(t => h('tr', {},
        h('td', { text: t.scheduledAt ? `${dateLabel(t.scheduledAt)} · ${timeKey(t.scheduledAt)}` : 'saat yok' }),
        h('td', { text: String(t.table) }),
        h('td', { text: who(t.black, t.blackSection, t.blackNick) }),
        h('td', { text: who(t.white, t.whiteSection, t.whiteNick) }))))),
    d.unpaired.length ? h('p', { text: `Bu tur eşleşemeyenler öğretmenle görüşsün: ${d.unpaired.map(u => (withNames ? u.name : u.nickname)).join(', ')}` }) : null,
    h('p', { class: 'tn-print-foot', text: 'İyi oyunlar! Sorun olursa turnuva öğretmenine haber ver.' }));
  document.body.append(sheet);
  document.body.classList.add('tn-printing');
  const done = () => { sheet.remove(); document.body.classList.remove('tn-printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

/* Öğrenci mesajları: en yeni yazan en üstte. Sekme açıkken gelen mesaj listeyi yeniler. */
async function teacherMessages(body) {
  const box = h('div', { class: 'tn-stack' });
  body.append(box);
  const drafts = {};
  async function paint() {
    if (!box.isConnected) { teacherMessagesRefresh = null; return; }
    const d = await T.messages();
    const unreadIds = d.threads.filter(t => t.unread).map(t => t.playerId);
    if (!d.threads.length) { fill(box, h('p', { class: 'tn-note', text: 'Henüz mesaj yok. Öğrenciler maç ekranındaki "Hakem çağır" ya da kartlarındaki "Öğretmenine yaz" ile yazar.' })); return; }
    fill(box, ...d.threads.map(t => {
      const input = h('input', { class: 'tn-input', maxlength: '200', 'aria-label': `${t.name} için yanıt`, placeholder: 'Kısa yanıt yaz', value: drafts[t.playerId] || '' });
      input.addEventListener('input', () => { drafts[t.playerId] = input.value; });
      const err = h('p', { class: 'tn-error', role: 'alert' });
      const send = async text => {
        if (!String(text).trim()) { err.textContent = 'Yanıt boş olamaz.'; return; }
        try { await T.reply(t.playerId, text); delete drafts[t.playerId]; await paint(); } catch (e) { err.textContent = e.message; }
      };
      const lastMatch = [...t.items].reverse().find(x => x.matchId);
      return h('section', { class: `tn-card${t.unread ? ' tn-warn' : ''}` },
        h('div', { class: 'tn-row tn-between' },
          h('h2', { text: `${t.name} · ${t.section}${t.nickname ? ` (${t.nickname})` : ''}` }),
          t.unread ? h('span', { class: 'tn-badge', text: `${t.unread} yeni` }) : null),
        messageThread(t.items.slice(-8), { mineLabel: 'Öğrenci', teacherLabel: 'Sen' }),
        lastMatch ? h('a', { href: `#mac-${lastMatch.matchId}`, text: `${lastMatch.table}. masaya git →` }) : null,
        h('div', { class: 'tn-phrases' }, d.presets.map(p => btn(p, () => send(p), 'tn-chip'))),
        h('div', { class: 'tn-row' }, input, btn('Gönder', () => send(input.value), 'tn-btn tn-primary tn-small')), err);
    }));
    // Ekranda görülen yeni mesajlar okundu sayılır.
    for (const id of unreadIds) await T.readThread(id).catch(() => {});
    lastUnread = 0;
  }
  teacherMessagesRefresh = () => paint().catch(() => {});
  await paint();
}

async function teacherLive(body) {
  const pushBox = h('section', { class: 'tn-card' });
  pushSetup(pushBox).catch(() => {});
  let clocks = [];
  const paint = async () => {
    const d = await T.live();
    const reports = await T.reports();
    const got = Date.now();
    const st = t => {
      const s = t.summary;
      const phase = s?.phase || 'scheduled';
      if (phase === 'finished') return 'done';
      if (s?.referee?.requested) return 'help';
      if (s?.noShow) return 'noshow';
      if (phase === 'scheduled') return 'wait';
      // Saat başladı ama iki oyuncu da ekranda değil: "oynanıyor" sayılmaz.
      const here = c => s.ready?.[c] || (s.moves && s.lastMove?.color === c);
      return phase === 'playing' && !(here('black') && here('white')) && !s.moves ? 'pending' : 'live';
    };
    const badge = { live: '● Oynanıyor', pending: '⏳ Oyuncu bekleniyor', wait: 'Bekliyor', help: '🔔 Yardım istiyor', noshow: '⚠ Gelmeyen var', done: '✓ Bitti' };
    const groups = { help: [], noshow: [], live: [], pending: [], wait: [], done: [] };
    for (const t of d.tables) groups[st(t)].push(t);
    const n = k => groups[k].length + (k === 'wait' ? groups.pending.length : 0);
    clocks = [];
    const presence = (t, c) => {
      const s = t.summary;
      const here = s?.ready?.[c] || s?.lastMove?.color === c;
      const missing = s?.noShow?.missing?.includes(c);
      return h('span', { class: `tn-presence ${here ? 'tn-here' : missing ? 'tn-away' : ''}`, text: `${c === 'black' ? '⚫' : '⚪'} ${here ? 'geldi ✓' : missing ? 'gelmedi' : 'henüz yok'}` });
    };
    const clockSpan = (s, c) => {
      const el = h('span', { class: `tn-clocksm${s.clock.running === c && !s.paused ? ' tn-run' : ''}` });
      clocks.push({ el, c, s, base: s.clock[c], at: got - Math.max(0, d.serverNow - (s.updatedAt || d.serverNow)) });
      return el;
    };
    const card = t => {
      const s = t.summary, k = st(t);
      const deal = t.deal?.agreed ? (t.deal.agreed === 'teacher' ? 'saati öğretmen atadı' : '🤝 oyuncular anlaştı') : t.deal?.pending ? 'saat teklifi bekliyor' : '';
      const reasons = k === 'help' ? s.referee.reasons.map(helpTr).join(', ') : '';
      return h('a', { class: `tn-card tn-tablecard tn-st-${k}`, href: `#mac-${t.matchId}` },
        h('div', { class: 'tn-row tn-between' }, h('b', { text: `Masa ${t.table}` }), h('span', { class: `tn-stbadge tn-stbadge-${k}`, text: badge[k] })),
        h('span', { class: 'tn-tablenames', text: `${t.black} – ${t.white}` }),
        h('span', { class: 'tn-note', text: [t.slotLabel, deal, reasons, s?.noShow && k !== 'done' ? `gelmeyen: ${s.noShow.missing.map(colorTr).join(', ')}` : ''].filter(Boolean).join(' · ') }),
        k === 'done' ? h('span', { class: 'tn-resultline', text: resultTr(s.result) })
          : k === 'wait' ? h('div', { class: 'tn-row' }, presence(t, 'black'), presence(t, 'white'))
          : h('div', { class: 'tn-row tn-liveline' }, presence(t, 'black'), clockSpan(s, 'black'), presence(t, 'white'), clockSpan(s, 'white'),
            h('span', { class: 'tn-note', text: s.moves ? `${s.moves} hamle${s.lastMove ? ` · son ${s.lastMove.pass ? 'pas' : coordName(s.lastMove.x, s.lastMove.y)}` : ''}` : 'henüz hamle yok' })));
    };
    const section = (title, list, note) => (list.length ? h('section', { class: 'tn-livegroup' }, h('h2', { text: `${title} (${list.length})` }), note ? h('p', { class: 'tn-note', text: note }) : null, ...list.map(card)) : null);
    const stat = (k, label) => h('div', { class: `tn-stat tn-stat-${k}${n(k) ? ' tn-on' : ''}` }, h('b', { text: String(n(k)) }), h('span', { text: label }));
    const allDone = d.tables.length > 0 && n('done') === d.tables.length;
    fill(body, pushBox,
      d.round ? h('div', { class: 'tn-roundhead' },
        h('h2', { text: `${d.round}. tur${d.roundStatus === 'closed' ? ' · kapandı' : d.roundStatus === 'published' ? ' · yayında' : ''}` }),
        h('div', { class: 'tn-stats' }, stat('live', 'oynanıyor'), stat('help', 'yardım'), stat('noshow', 'gelmeyen'), stat('wait', 'bekliyor'), stat('done', 'bitti'))) : h('p', { class: 'tn-note', text: 'Henüz yayınlanmış tur yok. Eşleşmeyi Tur yönetimi bölümünden oluşturun.' }),
      d.roundStatus === 'closed' ? h('section', { class: 'tn-card tn-ok-card' }, h('b', { text: `${d.round}. tur kapandı.` }),
        h('p', { text: d.status === 'final' ? 'Turnuva tamamlandı. Nihai sıralama Sonuçlar bölümünde.' : `${d.round + 1}. turun saatlerini açıp eşleşmeyi Tur yönetimi bölümünden yapın.` }),
        d.status === 'final' ? null : h('a', { href: '#ogretmen/tur', text: 'Tur yönetimine git →' })) : null,
      d.tables.length ? h('div', { class: 'tn-row' },
        btn('🖨 Panoya yazdır (adlarla)', () => printPairings(d, true), 'tn-btn tn-small'),
        btn('🖨 Takma adlarla', () => printPairings(d, false), 'tn-btn tn-small tn-ghost')) : null,
      section('Hemen bakın', [...groups.help, ...groups.noshow], 'Yardım çağrısı ya da gelmeyen oyuncu olan masalar.'),
      section('Şu an oynanan', groups.live),
      section('Saat başladı, oyuncu bekleniyor', groups.pending, 'Maç ekranını açan oyuncu "geldi" görünür. 10 dakika içinde gelmeyen burada işaretlenir.'),
      section('Bekleyen', groups.wait.sort((a, b) => (a.scheduledAt || 0) - (b.scheduledAt || 0) || a.table - b.table), 'Saat randevuda kendiliğinden başlar. Maç ekranını açan oyuncu "geldi" görünür.'),
      section('Biten', groups.done),
      d.unpaired.length ? h('p', { class: 'tn-note', text: `Eşleşemeyen: ${d.unpaired.map(u => u.name).join(', ')}` }) : null,
      reports.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `Bildirilen iletiler: ${reports.length}` }), h('ul', {}, reports.map(r => h('li', { text: `${r.matchId} · ${r.author}: "${({ hello: 'Merhaba!', goodGame: 'İyi oyunlar!', connection: 'Bağlantımda sorun var.', thanks: 'Teşekkür ederim.', countTogether: 'Sayımı birlikte kontrol edelim mi?', groupAlive: 'Bence bu grup canlı.' })[r.phraseId] || r.phraseId}" · bildiren ${r.reporter}` })))) : null,
      d.round && d.roundStatus === 'published' && d.status !== 'final' ? h('section', { class: `tn-card${allDone ? ' tn-notice' : ''}` },
        h('b', { text: allDone ? `Tüm masalar bitti: ${d.round}. turu kapatabilirsiniz.` : `${d.round}. turu kapat` }),
        allDone ? null : h('p', { class: 'tn-note', text: `${d.tables.length - n('done')} masa henüz bitmedi. Kapatırsanız bu masalar puan almaz.` }),
        btn(`${d.round}. turu kapat`, async () => {
          const unfinished = d.tables.filter(t => t.summary?.phase !== 'finished');
          if (unfinished.length) {
            if (!await confirmDialog(`Kesinleşmeyen masalar: ${unfinished.map(t => `Masa ${t.table}`).join(', ')}. Yine de kapatılsın mı? Bu masalar puan almaz.`, 'Kapat')) return;
            await T.close(d.round, true, 'Öğretmen kesinleşmeyen masalarla kapattı');
          } else {
            if (!await confirmDialog(`${d.round}. tur kapansın mı? Kapanınca sonraki turun eşleşmesi yapılabilir.`, 'Kapat')) return;
            await T.close(d.round, false, '');
          }
          paint();
        }, allDone ? 'tn-btn tn-primary' : 'tn-btn')) : null);
    tick();
  };
  const tick = () => {
    const now = Date.now();
    for (const k of clocks) {
      const left = k.s.clock.running === k.c && !k.s.paused ? k.base - (now - k.at) : k.base;
      k.el.textContent = `${k.c === 'black' ? 'S' : 'B'} ${fmtClock(left)}`;
    }
  };
  await paint();
  const t = setInterval(() => paint().catch(() => {}), 5000);
  const c = setInterval(tick, 1000);
  disposers.push(() => { clearInterval(t); clearInterval(c); });
}

/** Öğretmen başlamamış masanın saatini atar; oyuncuların teklifinden bağımsız ve kesindir. */
function teacherTimeBox(v, matchId) {
  const day = h('input', { class: 'tn-input', id: 'tn-mt-day', type: 'date', value: istDay(v.scheduledAt), 'aria-label': 'Gün' });
  const time = h('input', { class: 'tn-input', id: 'tn-mt-time', type: 'time', value: timeKey(v.scheduledAt).replace('.', ':'), step: 60, 'aria-label': 'Saat' });
  const err = errorBox();
  const done = h('p', { class: 'tn-ok', role: 'status' });
  return h('section', { class: 'tn-card' }, h('h2', { text: 'Maç saatini ata' }),
    h('p', { class: 'tn-note', text: 'Oyuncular anlaşamadıysa saati buradan belirleyin. Atanan saat kesindir; oyuncuların kartında görünür.' }),
    h('div', { class: 'tn-row' }, day, time),
    btn('Saati kaydet', async () => {
      try { const r = await T.matchTime(matchId, day.value, time.value); done.textContent = `Yeni saat: ${r.slotLabel}`; } catch (e) { showError(err, e); }
    }, 'tn-btn'), done, err);
}

/** Öğretmenin maç ekranındaki eylemleri: yerel geri gitme, duraklatma, karar. */
function teacherMatchActions(v, cmd, matchId, rs) {
  const review = h('div', { class: 'tn-card' });
  const live = () => rs.idx === null;
  const at = () => (live() ? v.moves.length : Math.min(rs.idx, v.moves.length));
  const host = h('div', { class: 'tn-boardhost tn-small-board' });
  const label = h('p', { class: 'tn-note' });
  const paintReview = () => {
    const idx = at();
    const board = rebuildBoard(v.moves.slice(0, idx).map(m => ({ ...m, color: m.color === 'black' ? 1 : 2 })), v.size);
    renderBoard(host, { grid: Array.from(board.grid), size: v.size, lastMove: v.moves[idx - 1] });
    label.textContent = live() ? 'Canlı konum' : `${idx}. hamledesiniz (yalnız sizin ekranınızda${v.phase === 'finished' ? '' : '; canlı oyun sürüyor'})`;
  };
  review.append(h('h2', { text: 'Hamle inceleme' }), host, label,
    h('div', { class: 'tn-row' },
      btn('◀ Geri', () => { rs.idx = Math.max(0, at() - 1); paintReview(); }, 'tn-btn tn-small'),
      btn('İleri ▶', () => { const n = at() + 1; rs.idx = n >= v.moves.length ? null : n; paintReview(); }, 'tn-btn tn-small'),
      btn('Canlıya dön', () => { rs.idx = null; paintReview(); }, 'tn-btn tn-small tn-ghost')));
  paintReview();
  const winner = h('select', { id: 'tn-win', class: 'tn-input' }, h('option', { value: '1', text: 'Siyah kazandı' }), h('option', { value: '2', text: 'Beyaz kazandı' }), h('option', { value: '0', text: 'İkisi de kaybetti (ikisi de gelmedi)' }));
  const reason = h('select', { id: 'tn-reason', class: 'tn-input' }, h('option', { value: 'referee', text: 'Hakem kararı' }), h('option', { value: 'forfeit', text: 'Hükmen (oynanmadı)' }), (v.phase === 'counting' || v.phase === 'review') ? h('option', { value: 'score', text: 'İşaretli sayımla' }) : null);
  const note = h('input', { id: 'tn-note', class: 'tn-input', placeholder: 'Gerekçe (zorunlu)' });
  const out = [
    v.referee?.requested ? h('p', { class: 'tn-error', text: `Yardım istendi: ${v.referee.reasons.map(helpTr).join(', ')}` }) : null,
    v.noShow ? h('p', { class: 'tn-error', text: `Gelmeyen: ${v.noShow.missing.map(colorTr).join(', ')}` }) : null,
    v.phase === 'scheduled' ? teacherTimeBox(v, matchId) : null,
    v.phase === 'playing' ? btn(v.paused ? 'Devam ettir' : 'Teknik nedenle duraklat', () => cmd(v.paused ? 'resume' : 'pause'), 'tn-btn') : null,
    v.counting?.estimate ? h('section', { class: 'tn-card tn-notice' },
      h('b', { text: `Sayım motoru: ${v.counting.estimate.winner === 'black' ? 'Siyah' : 'Beyaz'} ${num(v.counting.estimate.margin)} puan önde` }),
      h('p', { class: 'tn-note', text: `Tahmin, işaretli ölü taşlar ve açık sınırların sahipliğiyle hesaplanır (Siyah ${num(v.counting.estimate.black)} · Beyaz ${num(v.counting.estimate.white)}, komi dahil). Kararı yalnız kolaylaştırır; sonucu oyuncuların onayı ya da sizin kararınız belirler.` })) : null,
    v.phase === 'counting' || v.phase === 'review' ? btn('Oyuna devam ettir', async () => {
      if (await confirmDialog('Sayım iptal edilip oyuncular kaldıkları yerden oynamaya devam etsin mi?', 'Oyuna devam ettir')) cmd('resumeGame', { note: 'öğretmen oyuna döndürdü' });
    }, 'tn-btn') : null,
    v.phase !== 'finished' ? h('section', { class: 'tn-card' }, h('h2', { text: 'Karar ver' }), winner, reason, note,
      h('p', { class: 'tn-note', text: '"İkisi de kaybetti" hükmen kaydedilir: iki oyuncu da puan almaz.' }),
      btn('Kararı kaydet', () => cmd('resolve', { winner: Number(winner.value), reason: winner.value === '0' ? 'forfeit' : reason.value, note: note.value.trim(), deadPoints: v.counting?.dead }), 'tn-btn tn-danger')) : null,
    v.phase === 'finished' ? correctionBox(v, matchId) : null,
    v.phase !== 'finished' && !v.chatDisabled ? btn('Bu masanın sohbetini kapat', () => api.disableChat(matchId), 'tn-btn tn-ghost tn-small') : null,
    review,
    v.moves.length ? btn('Bu oyunun SGF\'sini indir', async () => { const g = (await T.games({ match: matchId })).games[0]; if (g) saveText(g.sgf, g.file); }, 'tn-btn tn-ghost') : null,
    btn('Canlı masalara dön', () => go('ogretmen/canli'), 'tn-btn tn-ghost'),
  ];
  return out;
}

/** Bitmiş masanın sonucunu düzeltme: kapanmış turda da çalışır, puan tablosu yeniden hesaplanır. */
function correctionBox(v, matchId) {
  const err = errorBox();
  const winner = h('select', { class: 'tn-input', 'aria-label': 'Doğru sonuç' },
    h('option', { value: 'black', text: 'Siyah kazandı' }), h('option', { value: 'white', text: 'Beyaz kazandı' }), h('option', { value: 'none', text: 'İkisi de kaybetti (ikisi de gelmedi)' }));
  const reason = h('select', { class: 'tn-input', 'aria-label': 'Karar türü' }, h('option', { value: 'referee', text: 'Hakem kararı' }), h('option', { value: 'forfeit', text: 'Hükmen (oynanmadı)' }));
  const note = h('input', { class: 'tn-input', placeholder: 'Düzeltme nedeni (zorunlu)', maxlength: '200' });
  const box = h('details', { class: 'tn-card tn-correct' }, h('summary', { text: 'Sonucu düzelt' }),
    h('p', { class: 'tn-note', text: `Şu anki sonuç: ${resultTr(v.result)}. Düzeltme puan tablosunu yeniden hesaplar; yayınlanmış eşleşmeler değişmez.` }),
    winner, reason, note, err,
    btn('Düzeltmeyi kaydet', async () => {
      const label = winner.selectedOptions[0].textContent;
      if (!note.value.trim()) { err.textContent = 'Düzeltmenin nedenini kısaca yazın.'; return; }
      if (!await confirmDialog(`Masa ${v.table} sonucu "${label}" olarak değişsin mi?`, 'Düzelt')) return;
      try { await T.correctResult(matchId, winner.value, winner.value === 'none' ? 'forfeit' : reason.value, note.value.trim()); err.textContent = ''; box.open = false; box.after(h('p', { class: 'tn-ok', role: 'status', text: '✓ Sonuç düzeltildi.' })); }
      catch (e) { showError(err, e); }
    }, 'tn-btn tn-danger'));
  return box;
}

/** Metni dosya olarak indirir. */
function saveText(text, name, type = 'application/x-go-sgf') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Oyun kayıtları: tur başına toplu dosya ve masa başına tek SGF. */
async function sgfSection() {
  const box = h('section', { class: 'tn-card', id: 'tn-sgf' }, h('h2', { text: 'Oyun kayıtları (SGF)' }));
  let games = [];
  try { games = (await T.games()).games.filter(g => g.moves > 0 || g.result); } catch (e) { box.append(h('p', { class: 'tn-error', text: e.message })); return box; }
  if (!games.length) { box.append(h('p', { class: 'tn-note', text: 'Henüz oynanmış oyun yok. Oyunlar başladıkça burada listelenir.' })); return box; }
  const resTr = g => (g.result ? resultTr(g.result) : phaseTr[g.phase] || 'sürüyor');
  box.append(h('p', { class: 'tn-note', text: 'Dosyalar öğrencilerin listedeki adlarını içerir; yalnız öğretmen indirebilir. Tur dosyası tüm oyunları tek SGF içinde toplar.' }));
  for (const r of [...new Set(games.map(g => g.round))]) {
    const list = games.filter(g => g.round === r);
    box.append(h('div', { class: 'tn-row tn-between' }, h('h3', { text: `${r}. tur · ${list.length} oyun` }),
      btn(`${r}. turun tümünü indir`, () => saveText(list.map(g => g.sgf).join(''), `turnuva-tur${r}-tum-oyunlar.sgf`), 'tn-btn tn-small')));
    box.append(h('ul', { class: 'tn-sgflist' }, list.map(g => h('li', {},
      h('span', { text: `Masa ${g.table} · ${g.black.name} – ${g.white.name} · ${resTr(g)}` }),
      btn('SGF', () => saveText(g.sgf, g.file), 'tn-btn tn-small tn-ghost')))));
  }
  return box;
}

async function teacherResults(body) {
  const d = await T.standings();
  const csvBtn = btn('CSV indir', async () => {
    const text = await T.csv();
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'turnuva-siralama.csv' });
    document.body.append(a); a.click(); a.remove();
  }, 'tn-btn');
  fill(body, 
    h('p', { text: d.status === 'final' ? 'Nihai sıralama (sabit).' : 'Güncel sıralama. Eşitlikte: puan, SOS, SODOS.' }),
    h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
      h('thead', {}, h('tr', {}, ['Sıra', 'Ad soyad', 'Şube', 'Puan', 'SOS', 'SODOS'].map(t => h('th', { text: t })))),
      h('tbody', {}, d.table.map(r => h('tr', {}, h('td', { text: r.shared ? `${r.rank}=` : String(r.rank) }), h('td', { text: r.name }), h('td', { text: r.section }), h('td', { text: String(r.points) }), h('td', { text: String(r.sos) }), h('td', { text: String(r.sodos) })))))),
    d.status === 'final' ? csvBtn : null,
    await sgfSection());
}

route();
