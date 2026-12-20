/**
 * views/tournament/app.js
 *
 * turnuva.html'in tüm ekranları. Telefon öncelikli: tek sütun, 48 px dokunma
 * alanı, ekran başına tek ana eylem. Sunucudan gelen her metin textContent
 * ile yazılır (takma ad, ad, etiket), HTML olarak değil.
 *
 * Ekranlar (adres #parçası):
 *   #            açılış: Turnuvaya katıl · Kartıma gir · Oyunları izle
 *   #kayit-1..3  kayıt sihirbazı          #giris   tekrar giriş
 *   #kart        katılımcı kartı          #mac-<id> maç
 *   #izle        canlı masalar            #izle-<publicId> masa izleme
 *   #ogretmen    öğretmen paneli (Kayıtlar · Tur · Canlı · Sonuçlar)
 *
 * Ad ve okul numarası öğrencinin tarayıcısında öğretmen anahtarıyla
 * şifrelenir (core/tournament/seal.js). Öğretmen paneli sunucudan gelen
 * jetonları kendi tarayıcısında çözer; sunucu adları hiç görmez.
 */
import { createClient, session, myName, ApiError } from '../../adapters/tournament/client.js?v=2026-12-20.2';
import { loadTeacherKey, saveTeacherKey, clearTeacherKey } from '../../adapters/tournament/keystore.js?v=2026-12-20.2';
import { seal, generateTeacherKeys, wrapPrivateKey, unwrapPrivateKey, revealDeep, revealText, MIN_PASSPHRASE } from '../../core/tournament/seal.js?v=2026-12-20.2';
import { validateIdentity } from '../../core/tournament/registration.js?v=2026-12-20.2';
import { renderBoard, coordName } from './board.js?v=2026-12-20.2';
import { avatar } from './avatar.js?v=2026-12-20.2';
import { rebuildBoard } from '../../core/tournament/match.js?v=2026-12-20.2';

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
const helpTr = r => ({ NO_SHOW_BOTH: 'iki oyuncu da gelmedi, saat durdu', REPETITION: 'tekrar eden konum' }[r]
  || (r.startsWith('DISPUTE_') ? `${colorTr(r.slice(8).toLowerCase())} sayıma itiraz etti` : r));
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
  if (hash.startsWith('ogretmen')) return teacher(hash.split('/')[1] || 'kayitlar');
  return home();
}
addEventListener('hashchange', route);

/* ── Açılış ── */

function home() {
  const s = session.read();
  const open = info.registrationOpen;
  screen(
    h('h1', { text: info.title }),
    h('p', { class: 'tn-lead', text: `${info.rules.rounds} tur · ${info.rules.boardSize}×${info.rules.boardSize} · her oyuncuya ${info.rules.clock.initialMs / 60000} dakika + ${info.rules.clock.incrementMs / 1000} saniye` }),
    h('div', { class: 'tn-stack' },
      btn('Turnuvaya katıl', () => go('kayit-1'), 'tn-btn tn-primary tn-big', { disabled: !open }),
      !open ? h('p', { class: 'tn-note', text: 'Kayıtlar şu an kapalı. Kartına girebilir ve oyunları izleyebilirsin.' }) : null,
      btn('Kartıma gir', () => go(s?.role === 'player' ? 'kart' : 'giris'), 'tn-btn tn-big'),
      btn('Oyunları izle', () => go('izle'), 'tn-btn tn-big')),
    h('details', { class: 'tn-rules' }, h('summary', { text: 'Kurallar' }), h('ul', {}, info.rulesSummary.map(t => h('li', { text: t })))),
    h('p', { class: 'tn-foot' }, h('a', { href: '#ogretmen', text: 'Öğretmen girişi' })));
}

/* ── Kayıt sihirbazı ── */

const DRAFT_KEY = 'antalyago-turnuva-kayit';
const draft = (() => {
  try { const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); if (d) return d; } catch { /* */ }
  return { name: '', schoolNo: '', section: '', avail: { 1: { slots: [], noneFit: false }, 2: { slots: [], noneFit: false } } };
})();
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
    const paint = () => fill(body, ...[1, 2].map(r => slotPicker(r, draft.avail[r], paint)));
    paint();
    screen(...stepHeader(2, 'Ne zaman oynayabilirsin?'),
      h('p', { text: 'Oynayabileceğin tüm saatlere dokun. Her oyun için 1 saat 15 dakika ayır.' }),
      h('p', { class: 'tn-note', text: 'Saatler Türkiye saatidir.' }),
      body,
      h('div', { class: 'tn-row' }, btn('Geri', () => go('kayit-1'), 'tn-btn tn-ghost'), btn('Devam', () => { saveDraft(); go('kayit-3'); }, 'tn-btn tn-primary')));
    return;
  }
  const err = errorBox();
  const pin = h('input', { id: 'tn-pin', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const pin2 = h('input', { id: 'tn-pin2', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const toggle = btn('Göster', () => { const show = pin.type === 'password'; pin.type = pin2.type = show ? 'text' : 'password'; toggle.textContent = show ? 'Gizle' : 'Göster'; toggle.setAttribute('aria-pressed', String(show)); }, 'tn-btn tn-ghost tn-small', { 'aria-pressed': 'false' });
  const submit = btn('Kartımı oluştur', async () => {
    if (!/^\d{4}$/.test(pin.value)) return (err.textContent = 'Dört rakam seç.');
    if (pin.value !== pin2.value) return (err.textContent = 'Şifreler aynı değil. Bir daha deneyelim.');
    if (!info.teacherKey) return (err.textContent = 'Kayıt şu an kapalı. Turnuva öğretmenine danış.');
    submit.disabled = true;
    try {
      const [sealedName, sealedNo] = await Promise.all([seal(draft.name, info.teacherKey), seal(draft.schoolNo, info.teacherKey)]);
      await api.register({ name: sealedName, schoolNoSealed: sealedNo, schoolNo: draft.schoolNo, section: draft.section, pin: pin.value, pinRepeat: pin2.value, availability: draft.avail }, draft.name);
      try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* */ }
      go('kart');
    } catch (e) { showError(err, e); submit.disabled = false; }
  }, 'tn-btn tn-primary tn-big');
  screen(...stepHeader(3, 'Şifreni oluştur'),
    h('label', { for: 'tn-pin', text: 'Dört rakam seç' }), pin,
    h('label', { for: 'tn-pin2', text: 'Şifreni tekrar yaz' }), pin2,
    h('div', { class: 'tn-row tn-end' }, toggle),
    h('p', { class: 'tn-note', text: 'Kartına bu şifre ve okul numaranla girersin. Unutursan turnuva öğretmenine söyle.' }),
    err,
    h('div', { class: 'tn-row' }, btn('Geri', () => go('kayit-2'), 'tn-btn tn-ghost'), submit));
}

/** Bir turun tarihli saatleri; 2. turda 1. turu kopyalama önerisi. */
function slotPicker(round, state, repaint, { onChange } = {}) {
  const slots = info.slots[round] || [];
  const changed = () => { saveDraft(); onChange?.(); repaint(); };
  const box = h('section', { class: 'tn-card' }, h('h2', { text: `${round}. tur` }));
  if (!slots.length) { box.append(h('p', { class: 'tn-note', text: 'Öğretmen bu tur için henüz saat açmadı.' })); return box; }
  const byDay = new Map();
  for (const s of slots) { const k = dateLabel(s.startsAt); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(s); }
  for (const [day, list] of byDay) {
    box.append(h('p', { class: 'tn-label', text: day }),
      h('div', { class: 'tn-chips' }, list.map(s => {
        const on = state.slots.includes(s.id);
        return btn(on ? `${timeKey(s.startsAt)} ✓` : timeKey(s.startsAt), () => {
          state.slots = on ? state.slots.filter(x => x !== s.id) : [...state.slots, s.id];
          if (!on) state.noneFit = false;
          changed();
        }, `tn-chip${on ? ' on' : ''}`, { 'aria-pressed': String(on) });
      })));
  }
  if (round === 2 && (info.slots[1] || []).length) {
    const prev = (info.slots[1] || []).filter(s => draft.avail[1].slots.includes(s.id)).map(s => `${dayKey(s.startsAt)} ${timeKey(s.startsAt)}`);
    const matchIds = slots.filter(s => prev.includes(`${dayKey(s.startsAt)} ${timeKey(s.startsAt)}`)).map(s => s.id);
    if (matchIds.length) {
      const labels = slots.filter(s => matchIds.includes(s.id)).map(s => `${dateLabel(s.startsAt)} ${timeKey(s.startsAt)}`).join(', ');
      box.append(btn(`1. turdaki gün ve saatleri kopyala: ${labels}`, () => { state.slots = [...new Set([...state.slots, ...matchIds])]; state.noneFit = false; changed(); }, 'tn-btn tn-ghost tn-wrap'));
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
  const reset = h('div', { class: 'tn-card', hidden: true },
    h('p', { text: 'Şifreni unuttuysan turnuva öğretmenine söyle. Öğretmen seni okulda tanıyıp sıfırlamayı başlatır; sonra burada yeni şifreni seçersin.' }));
  const newPin = h('input', { id: 'tn-npin', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const newPin2 = h('input', { id: 'tn-npin2', class: 'tn-input tn-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 4, autocomplete: 'new-password' });
  const rerr = errorBox();
  reset.append(h('label', { for: 'tn-npin', text: 'Yeni dört rakam' }), newPin, h('label', { for: 'tn-npin2', text: 'Yeni şifreni tekrar yaz' }), newPin2, rerr,
    btn('Yeni şifremi kaydet', async () => {
      try { await api.resetPin({ schoolNo: no.value.trim(), pin: newPin.value, pinRepeat: newPin2.value }); go('kart'); } catch (e) { showError(rerr, e); }
    }, 'tn-btn'));
  screen(h('h1', { text: 'Kartıma gir' }),
    h('label', { for: 'tn-lno', text: 'Okul numaran' }), no,
    h('label', { for: 'tn-lpin', text: 'Dört haneli şifren' }), pin,
    err,
    btn('Gir', async () => {
      try { await api.login(no.value.trim(), pin.value); go('kart'); } catch (e) { showError(err, e); }
    }, 'tn-btn tn-primary tn-big'),
    btn('Şifremi unuttum', () => { reset.hidden = !reset.hidden; }, 'tn-btn tn-ghost'),
    reset,
    btn('Geri', () => go(''), 'tn-btn tn-ghost'));
}

/* ── Katılımcı kartı ── */

async function card() {
  if (session.read()?.role !== 'player') return go('giris');
  let me;
  try { me = await api.me(); } catch (e) { if (e.status === 401) return go('giris'); return screen(h('p', { class: 'tn-error', text: e.message })); }
  const next = me.next;
  const nextBox = h('section', { class: 'tn-card tn-next' });
  if (me.status === 'final') {
    nextBox.append(h('h2', { text: 'Turnuva bitti' }), h('p', { text: `Sıralaman: ${me.final?.rank ?? '—'} · ${me.points} puan` }));
  } else if (next) {
    const when = next.startsAt ? `${dayKey(next.startsAt)} ${timeKey(next.startsAt)}` : 'Saat bekleniyor';
    nextBox.append(
      h('h2', { text: `${when} · Masa ${next.table}` }),
      h('p', { class: 'tn-big-text', text: `${colorTr(next.color)} oynuyorsun` }),
      h('p', { text: `Rakibin: ${next.opponent}` }),
      h('p', { class: 'tn-note', text: next.slotLabel || '' }),
      next.confirmed ? h('p', { class: 'tn-ok', text: 'Saati onayladın ✓' })
        : btn('Saati onayla', async () => { await api.confirmTime(next.matchId); card(); }, 'tn-btn'),
      btn('Maçıma git', () => go(`mac-${next.matchId}`), 'tn-btn tn-primary tn-big'),
      btn('Saat değişikliği iste', async () => { await api.requestReschedule(next.matchId, 'Öğrenci saat değişikliği istedi'); nextBox.append(h('p', { class: 'tn-ok', text: 'İsteğin öğretmenine iletildi.' })); }, 'tn-btn tn-ghost'));
  } else {
    const last = me.history.at(-1);
    nextBox.append(h('h2', { text: 'Sıradaki adım' }),
      h('p', { text: last?.bye ? `${last.round}. turda bay geçtin: 1 puan aldın. Bay turu eşitlik hesabına rakip puanı eklemez.`
        : last?.unpaired ? `${last.round}. turda ortak saat bulunamadı. Öğretmenin yeni saat önerecek; puanın değişmedi.`
        : me.round.current ? 'Sonraki turun eşleşmesi yayınlanınca burada görünecek.' : 'Eşleşmeler yayınlanınca masan ve rengin burada görünecek.' }));
  }
  const availBox = h('section', { class: 'tn-card' }, h('h2', { text: 'Seçtiğin saatler' }));
  for (const [r, a] of Object.entries(me.availability)) {
    availBox.append(h('p', {}, h('b', { text: `${r}. tur: ` }), a.noneFit ? 'Hiçbiri uymuyor' : a.slots.map(s => s.label).join(', ') || 'Saat seçilmedi'));
  }
  const editable = Object.values(me.availability).some(a => a.editable);
  if (editable) availBox.append(btn('Saatlerimi değiştir', () => editAvailability(me), 'tn-btn tn-ghost'));
  const hist = h('section', { class: 'tn-card' }, h('h2', { text: 'Turlar' }),
    me.history.length ? h('ol', { class: 'tn-history' }, me.history.map(x => h('li', {
      text: x.bye ? `${x.round}. tur: bay, 1 puan` : x.unpaired ? `${x.round}. tur: eşleşme yok` :
        `${x.round}. tur: ${colorTr(x.color)}, rakip ${x.opponent}${x.result ? ` — ${x.result.won ? 'kazandın' : 'kaybettin'} (${reasonTr[x.result.reason] || x.result.reason})` : ` — ${phaseTr[x.phase] || ''}`}`,
    }))) : h('p', { class: 'tn-note', text: 'Henüz oyun yok.' }));
  screen(
    h('div', { class: 'tn-cardhead' },
      h('div', {}, h('h1', { text: myName.read() || me.nickname }), h('p', { class: 'tn-note', text: `${me.section} · turnuva adın: ${me.nickname}` })),
      h('div', { class: 'tn-score' }, h('span', { text: `${me.round.current}/${me.round.total} tur` }), h('b', { text: `${me.points} puan` }))),
    nextBox, availBox, hist,
    btn('Çıkış yap', async () => { await api.logout(); go(''); }, 'tn-btn tn-ghost'),
    h('p', { class: 'tn-note', text: 'Ortak bir cihazdaysan çıkış yapmayı unutma.' }));
}

function editAvailability(me) {
  for (const r of [1, 2]) {
    draft.avail[r] = { slots: (me.availability[r]?.slots || []).map(s => s.id), noneFit: Boolean(me.availability[r]?.noneFit) };
  }
  const body = h('div', { class: 'tn-stack' });
  const err = errorBox();
  const paint = () => fill(body, ...[1, 2].filter(r => me.availability[r]?.editable).map(r => slotPicker(r, draft.avail[r], paint)));
  paint();
  screen(h('h1', { text: 'Saatlerimi değiştir' }), body, err,
    h('div', { class: 'tn-row' }, btn('Vazgeç', () => card(), 'tn-btn tn-ghost'),
      btn('Kaydet', async () => {
        try {
          for (const r of [1, 2]) if (me.availability[r]?.editable) await api.saveAvailability(r, draft.avail[r].slots, draft.avail[r].noneFit);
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
  for (const c of ['black', 'white']) {
    cards[c] = h('div', { class: `tn-pcard tn-pcard-${c}` }, avatars[c], names[c],
      h('span', { class: 'tn-pcolor' }, h('span', { class: `tn-dot tn-dot-${c === 'black' ? 'b' : 'w'}`, 'aria-hidden': 'true' }), c === 'black' ? 'Siyah' : 'Beyaz'),
      clocks[c]);
  }
  const boardHost = h('div', { class: 'tn-boardhost' });
  const actions = h('div', { class: 'tn-actions' });
  const chat = h('aside', { class: 'tn-chat', 'aria-label': 'Sohbet' });
  // Oyuncular tahtanın iki yanında (telefonda üstünde), sohbet tahtanın altında.
  const layout = h('div', { class: 'tn-matchgrid' }, title, turn,
    h('div', { class: 'tn-arena' }, cards.black, boardHost, cards.white),
    actions, err, status, chat);
  fill(root, h('div', { class: 'tn-screen tn-wide' }, layout));

  const isTeacher = session.read()?.role === 'teacher';
  const cmd = async (type, args = {}) => {
    if (busy) return;
    busy = true; err.textContent = '';
    try { await api.command(matchId, type, { expectedVersion: view?.version, ...args }); }
    catch (e) { showError(err, e); }
    finally { busy = false; }
  };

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
      : v.result ? `${colorTr(v.result.winner)} kazandı (${reasonTr[v.result.reason] || v.result.reason})${scoreTr(v.result.score)}.` : 'Maç bitti.';
    const counting = v.counting;
    renderBoard(boardHost, {
      grid: v.grid, size: v.size, lastMove: v.lastMove,
      dead: counting?.dead, blackArea: counting?.blackArea, whiteArea: counting?.whiteArea,
      hints: counting?.issues && !counting.issues.complete ? [...counting.issues.open, ...counting.issues.atari.map(a => a.liberty)] : null,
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
      items.push(h('div', { class: 'tn-row' },
        btn('Pas', async () => {
          const theyPassed = v.lastMove?.pass && v.lastMove.color !== me;
          if (await confirmDialog(theyPassed ? 'Rakibin pas verdi. Sen de pas verirsen oyun biter ve sayım başlar. Emin misin?' : 'Pas vermek istediğine emin misin? Sıra rakibine geçer.', 'Pas ver')) cmd('pass');
        }, 'tn-btn', { disabled: !myTurn }),
        btn('Terk et', async () => { if (await confirmDialog('Oyunu terk etmek istediğine emin misin? Bu oyunu kaybedersin.', 'Terk et')) cmd('resign'); }, 'tn-btn tn-ghost'),
        btn(v.refereeRequested ? 'Hakem çağrıldı' : 'Hakem çağır', () => cmd('callReferee'), 'tn-btn tn-ghost', { disabled: v.refereeRequested })));
    } else if (v.phase === 'counting' && counting) {
      const issues = counting.issues;
      const open = !!issues && !issues.complete;
      const pts = list => list.map(p => coordName(p.x, p.y)).join(', ');
      items.push(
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
      items.push(btn('Kartıma dön', () => go('kart'), 'tn-btn tn-primary tn-big'));
    }
    fill(actions, ...items);
    drawChat();
  }

  function drawChat() {
    const v = view;
    if (isTeacher || !v) { chat.hidden = true; return; }
    chat.hidden = false;
    const open = v.phase === 'playing' || v.phase === 'counting' || v.phase === 'review';
    const head = btn(`Sohbet${unread && !chatOpen ? ` · ${unread} yeni` : ''}`, () => { chatOpen = !chatOpen; if (chatOpen) unread = 0; drawChat(); }, 'tn-chattoggle', { 'aria-expanded': String(chatOpen) });
    const kids = [head];
    if (chatOpen) {
      if (!open) kids.push(h('p', { class: 'tn-note', text: v.phase === 'scheduled' ? 'Sohbet maç başlayınca açılır.' : 'Maç bitti; sohbet kapandı.' }));
      else if (v.chatDisabled) kids.push(h('p', { class: 'tn-note', text: 'Öğretmen bu masanın sohbetini kapattı.' }));
      const list = h('ol', { class: 'tn-msgs', 'aria-live': 'polite' }, (v.chat || []).map(m => h('li', { class: m.system ? 'tn-sys' : m.mine ? 'tn-mine' : 'tn-theirs' },
        h('span', { class: 'tn-who', text: m.system ? 'Duyuru' : m.mine ? 'Sen' : v.opponent }),
        h('span', { text: m.text }),
        h('time', { text: timeKey(m.at) }),
        !m.system && !m.mine ? btn('Bildir', async () => { if (await confirmDialog('Bu iletiyi öğretmenine bildirmek istiyor musun? Rakibin bildirdiğini görmez.', 'Bildir')) { await api.report(matchId, m.seq, 'oyuncu bildirdi'); } }, 'tn-link') : null)));
      kids.push(list);
      if (open && !v.chatDisabled && !v.paused) {
        const phase = v.phase === 'review' ? 'counting' : v.phase;
        kids.push(h('div', { class: 'tn-phrases' }, v.phrases.filter(p => p.phases.includes(phase)).map(p => btn(p.text, async () => {
          try { await api.chat(matchId, p.id); } catch (e) { showError(err, e); }
        }, 'tn-chip'))));
      }
      kids.push(h('div', { class: 'tn-row' },
        btn(v.chatMuted ? 'Sesi aç' : 'Sessize al', () => api.mute(matchId, !v.chatMuted), 'tn-btn tn-ghost tn-small'),
        btn('Hakem çağır', () => cmd('callReferee'), 'tn-btn tn-ghost tn-small', { disabled: v.phase === 'finished' })));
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
      fill(list, 
        active.length ? null : h('p', { class: 'tn-note', text: 'Şu an oynanan masa yok.' }),
        ...[...active, ...done].map(t => h('a', { class: 'tn-card tn-tablecard', href: `#izle-${t.publicId}` },
          h('b', { text: `Masa ${t.table} · Siyah – Beyaz` }),
          h('span', { class: 'tn-note', text: `${t.round}. tur · ${phaseTr[t.phase]} · ${t.moves} hamle` }),
          t.result ? h('span', { text: `${colorTr(t.result.winner)} kazandı (${reasonTr[t.result.reason] || ''})` })
            : h('span', { text: `Siyah ${fmtClock(t.clock.black)} · Beyaz ${fmtClock(t.clock.white)}` }))));
    } catch (e) { fill(list, h('p', { class: 'tn-error', text: e.message })); }
  };
  screen(h('h1', { text: 'Oyunları izle' }), h('p', { class: 'tn-note', text: 'Yalnız başlamış masalar görünür. İzlemek için hesap gerekmez.' }), list, btn('Geri', () => go(''), 'tn-btn tn-ghost'));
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
    turn.textContent = v.result ? `${colorTr(v.result.winner)} kazandı (${reasonTr[v.result.reason] || v.result.reason})${scoreTr(v.result.score)}` : v.phase === 'counting' ? 'Sayım yapılıyor.' : turnTr(v.toPlay);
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
  const tabs = [['kayitlar', 'Kayıtlar'], ['tur', 'Tur yönetimi'], ['canli', 'Canlı masalar'], ['sonuclar', 'Sonuçlar']];
  const body = h('div', { class: 'tn-stack' });
  screen(h('div', { class: 'tn-row tn-between' }, h('h1', { text: 'Öğretmen' }), btn('Çıkış', teacherLogout, 'tn-btn tn-ghost tn-small')),
    h('nav', { class: 'tn-tabs', 'aria-label': 'Öğretmen bölümleri' }, tabs.map(([id, label]) => h('a', { href: `#ogretmen/${id}`, class: id === tab ? 'on' : '', 'aria-current': id === tab ? 'page' : null, text: label }))),
    body);
  try {
    if (tab === 'kayitlar') await teacherEntries(body);
    else if (tab === 'tur') await teacherRound(body);
    else if (tab === 'canli') await teacherLive(body);
    else await teacherResults(body);
  } catch (e) {
    if (e.status === 401) return teacherLogin();
    body.append(h('p', { class: 'tn-error', text: e.message }));
  }
}

async function teacherEntries(body, filter = '') {
  const d = await T.entries();
  const rows = d.entries.filter(e => !filter || e.section === filter);
  const noSlot = d.entries.filter(e => e.active && [1, 2].some(r => !e.availability[r]?.count));
  fill(body, 
    h('div', { class: 'tn-row tn-between' },
      h('p', { text: `${d.entries.filter(e => e.active).length} aktif kayıt` }),
      btn(d.registrationOpen ? 'Kaydı kapat' : 'Kaydı aç', async () => { await T.setRegistration(!d.registrationOpen); teacherEntries(body, filter); }, 'tn-btn tn-small', { disabled: d.rulesLocked })),
    h('div', { class: 'tn-chips' }, ['', ...d.sections].map(s => btn(s || 'Tümü', () => teacherEntries(body, s), `tn-chip${filter === s ? ' on' : ''}`, { 'aria-pressed': String(filter === s) }))),
    noSlot.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `Uygun saat bildirmeyen ya da "Hiçbiri uymuyor" diyen: ${noSlot.length}` }), h('p', { text: noSlot.map(e => `${e.name} (${e.section})`).join(', ') })) : null,
    h('p', { class: 'tn-note', text: 'İlk eşleştirmeden önce kayıtları sınıf listesiyle karşılaştırıp "Doğrulandı" işaretleyin.' }),
    h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
      h('thead', {}, h('tr', {}, ['Ad soyad', 'No', 'Şube', 'Takma ad', 'Saat (1/2)', 'Doğrulandı', ''].map(t => h('th', { text: t })))),
      h('tbody', {}, rows.map(e => h('tr', { class: e.active ? '' : 'tn-off' },
        h('td', { text: e.name }), h('td', { text: e.schoolNo }), h('td', { text: e.section }), h('td', { text: e.nickname }),
        h('td', { text: [1, 2].map(r => (e.availability[r]?.noneFit ? 'yok' : String(e.availability[r]?.count ?? 0))).join(' / ') }),
        h('td', {}, h('input', { type: 'checkbox', checked: e.verified, 'aria-label': `${e.name} doğrulandı`, onchange: ev => T.verify(e.id, ev.target.checked) })),
        h('td', {}, btn(e.resetPending ? 'Sıfırlama açık' : 'Şifre sıfırla', async () => {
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
  const nextRound = live.round && live.tables.length ? live.round + (live.tables.every(t => t.summary?.phase === 'finished') ? 1 : 0) : 1;
  const slotDate = h('input', { id: 'tn-sdate', class: 'tn-input', type: 'date' });
  const slotTimes = h('input', { id: 'tn-stimes', class: 'tn-input', placeholder: '16.30, 17.45, 19.00' });
  const slotRound = h('input', { id: 'tn-sround', class: 'tn-input', type: 'number', min: 1, max: info.rules.rounds, value: Math.min(info.rules.rounds, nextRound) });
  const err = errorBox();
  const out = h('div', { class: 'tn-stack' });
  const existing = h('ul', {}, Object.entries(entries.slots).map(([r, list]) => h('li', { text: `${r}. tur: ${list.map(s => s.label).join(' · ')}` })));
  fill(body, 
    done ? h('section', { class: 'tn-card' }, h('h2', { text: 'Turnuva tamamlandı' }), h('p', { text: 'Beşinci tur kapandı. Nihai sıralama Sonuçlar bölümünde.' })) : null,
    h('section', { class: 'tn-card' }, h('h2', { text: 'Randevu saatleri' }), existing,
      h('label', { for: 'tn-sround', text: 'Tur' }), slotRound,
      h('label', { for: 'tn-sdate', text: 'Tarih' }), slotDate,
      h('label', { for: 'tn-stimes', text: 'Başlangıç saatleri (Türkiye saati, virgülle)' }), slotTimes,
      btn('Saatleri kaydet', async () => {
        try {
          const prev = (entries.slots[slotRound.value] || []).map(s => s.startsAt);
          await T.slots(Number(slotRound.value), [...prev, ...parseSlots(slotDate.value, slotTimes.value)]);
          info = await api.info(); teacherRound(body);
        } catch (e) { showError(err, e); }
      }, 'tn-btn'), err),
    done ? null : h('section', { class: 'tn-card' }, h('h2', { text: `${nextRound}. tur eşleşmesi` }),
      h('p', { class: 'tn-note', text: nextRound <= info.rules.slotRounds ? 'Bu turda yalnız aynı tarih ve saati seçmiş öğrenciler eşleşir.' : 'Bu turda önce puan ve tekrar kuralına göre eşleşir; öğretmenin açtığı ilk saat önerilir.' }),
      btn('Eşleşme oluştur', async () => { try { showDraft(out, (await T.draft()).round, body); } catch (e) { showError(err, e); } }, 'tn-btn tn-primary tn-big'),
      out));
}

function showDraft(out, d, body) {
  const err = errorBox();
  fill(out, 
    d.feasibility && !d.feasibility.ok ? h('p', { class: 'tn-error', text: `Beş tur tekrarsız oyun bu havuzda mümkün değil: en az ${d.feasibility.need} oyuncu gerekir.` }) : null,
    h('div', { class: 'tn-scroll' }, h('table', { class: 'tn-table' },
      h('thead', {}, h('tr', {}, ['Masa', 'Siyah', 'Beyaz', 'Saat', ''].map(t => h('th', { text: t })))),
      h('tbody', {}, d.pairs.map(p => h('tr', {},
        h('td', { text: String(p.table) }), h('td', { text: `${p.black.name} (${p.black.section})` }), h('td', { text: `${p.white.name} (${p.white.section})` }),
        h('td', { text: p.slotLabel || 'saat yok' }),
        h('td', {}, btn('Renkleri değiştir', async () => { await T.swapColors(d.no, p.table, 'öğretmen değiştirdi'); showDraft(out, (await T.draft(d.seed)).round, body); }, 'tn-btn tn-small tn-ghost'))))))),
    d.bye ? h('p', { text: `Bay: ${d.bye.name} (${d.bye.section}) · 1 puan, rakip ve renk yok.` }) : null,
    d.unpaired.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: 'Eşleşemeyenler (bay ya da mağlubiyet sayılmaz)' }),
      h('p', { text: d.unpaired.map(u => `${u.name} (${u.section})`).join(', ') }),
      h('p', { class: 'tn-note', text: d.reasons.map(r => ({ NO_COMMON_SLOT: 'Ortak saat yok: ek saat açın ya da öğrenciden yeni saat isteyin.', NO_NEW_OPPONENT: 'Yeni rakip kalmadı.', NO_COMPLETE_MATCHING: 'Tam eşleşme bulunamadı.', REPEATED_BYE: 'Bay ikinci kez veriliyor.' }[r.code] || r.code)).join(' ') })) : null,
    err,
    btn(`${d.no}. turu yayınla`, async () => {
      try { await T.publish(d.no, d.draftVersion); go('ogretmen/canli'); } catch (e) { showError(err, e); }
    }, 'tn-btn tn-primary tn-big'));
}

async function teacherLive(body) {
  const paint = async () => {
    const d = await T.live();
    const reports = await T.reports();
    const c = d.counts;
    fill(body, 
      h('p', { class: 'tn-counts', text: `${d.round || '—'}. tur · bekleyen ${c.waiting} · oynanan ${c.playing} · sayımda ${c.counting} · hakem ${c.referee} · biten ${c.finished}` }),
      ...d.tables.map(t => {
        const s = t.summary;
        const help = s?.referee?.requested && s.phase !== 'finished';
        return h('a', { class: `tn-card tn-tablecard${help ? ' tn-help' : ''}`, href: `#mac-${t.matchId}` },
          h('b', { text: `Masa ${t.table} · ${t.black} – ${t.white}` }),
          h('span', { class: 'tn-note', text: `${phaseTr[s?.phase || 'scheduled']} · ${t.slotLabel}${help ? ' · yardım istiyor' : ''}${s?.noShow && s.phase !== 'finished' ? ` · gelmeyen: ${s.noShow.missing.map(colorTr).join(', ')}` : ''}` }),
          s ? h('span', { text: s.result ? `${colorTr(s.result.winner)} kazandı (${reasonTr[s.result.reason] || ''})` : `Siyah ${fmtClock(s.clock.black)} · Beyaz ${fmtClock(s.clock.white)}${s.lastMove ? ` · son ${s.lastMove.pass ? 'pas' : coordName(s.lastMove.x, s.lastMove.y)}` : ''}` }) : null);
      }),
      d.unpaired.length ? h('p', { class: 'tn-note', text: `Eşleşemeyen: ${d.unpaired.map(u => u.name).join(', ')}` }) : null,
      reports.length ? h('section', { class: 'tn-card tn-warn' }, h('b', { text: `Bildirilen iletiler: ${reports.length}` }), h('ul', {}, reports.map(r => h('li', { text: `${r.matchId} · ${r.author}: "${({ hello: 'Merhaba!', goodGame: 'İyi oyunlar!', connection: 'Bağlantımda sorun var.', thanks: 'Teşekkür ederim.', countTogether: 'Sayımı birlikte kontrol edelim mi?', groupAlive: 'Bence bu grup canlı.' })[r.phraseId] || r.phraseId}" · bildiren ${r.reporter}` })))) : null,
      d.round && d.status !== 'final' ? btn(`${d.round}. turu kapat`, async () => {
        const unfinished = d.tables.filter(t => t.summary?.phase !== 'finished');
        if (unfinished.length) {
          if (!await confirmDialog(`Kesinleşmeyen masalar: ${unfinished.map(t => `Masa ${t.table}`).join(', ')}. Yine de kapatılsın mı? Bu masalar puan almaz.`, 'Kapat')) return;
          await T.close(d.round, true, 'Öğretmen kesinleşmeyen masalarla kapattı');
        } else await T.close(d.round, false, '');
        paint();
      }, 'tn-btn') : null);
  };
  await paint();
  const t = setInterval(() => paint().catch(() => {}), 5000);
  disposers.push(() => clearInterval(t));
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
  const winner = h('select', { id: 'tn-win', class: 'tn-input' }, h('option', { value: '1', text: 'Siyah kazandı' }), h('option', { value: '2', text: 'Beyaz kazandı' }));
  const reason = h('select', { id: 'tn-reason', class: 'tn-input' }, h('option', { value: 'referee', text: 'Hakem kararı' }), h('option', { value: 'forfeit', text: 'Hükmen (oynanmadı)' }), (v.phase === 'counting' || v.phase === 'review') ? h('option', { value: 'score', text: 'İşaretli sayımla' }) : null);
  const note = h('input', { id: 'tn-note', class: 'tn-input', placeholder: 'Gerekçe (zorunlu)' });
  const out = [
    v.referee?.requested ? h('p', { class: 'tn-error', text: `Yardım istendi: ${v.referee.reasons.map(helpTr).join(', ')}` }) : null,
    v.noShow ? h('p', { class: 'tn-error', text: `Gelmeyen: ${v.noShow.missing.map(colorTr).join(', ')}` }) : null,
    v.phase === 'playing' ? btn(v.paused ? 'Devam ettir' : 'Teknik nedenle duraklat', () => cmd(v.paused ? 'resume' : 'pause'), 'tn-btn') : null,
    v.phase === 'counting' || v.phase === 'review' ? btn('Oyuna devam ettir', async () => {
      if (await confirmDialog('Sayım iptal edilip oyuncular kaldıkları yerden oynamaya devam etsin mi?', 'Oyuna devam ettir')) cmd('resumeGame', { note: 'öğretmen oyuna döndürdü' });
    }, 'tn-btn') : null,
    v.phase !== 'finished' ? h('section', { class: 'tn-card' }, h('h2', { text: 'Karar ver' }), winner, reason, note,
      btn('Kararı kaydet', () => cmd('resolve', { winner: Number(winner.value), reason: reason.value, note: note.value.trim(), deadPoints: v.counting?.dead }), 'tn-btn tn-danger')) : null,
    v.phase !== 'finished' && !v.chatDisabled ? btn('Bu masanın sohbetini kapat', () => api.disableChat(matchId), 'tn-btn tn-ghost tn-small') : null,
    review,
    btn('Canlı masalara dön', () => go('ogretmen/canli'), 'tn-btn tn-ghost'),
  ];
  return out;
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
    d.status === 'final' ? csvBtn : null);
}

route();
