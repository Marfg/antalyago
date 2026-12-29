/**
 * core/tournament/timeDeal.js
 *
 * Rakipler arası ortak maç saati teklifi. Saf; sunucu ve sayfa aynı kuralları kullanır.
 *
 * - Her oyuncunun tur başına TEK teklif hakkı vardır.
 * - Teklif, turun açık günlerinden birinde ve oyun aralığında (18.00–21.00) belirli
 *   bir dakikadır (ör. 19.34). En az PROPOSAL_LEAD_MS sonrası için verilir.
 * - Teklif ve yanıt, masanın o anki maç saatinden PROPOSAL_LEAD_MS öncesine kadar açıktır.
 * - Eşleşmeden sonra saat belirlenen turlarda (dealDays) günler, eşleşmenin yayınlandığı
 *   günün ertesinden turun son gününe kadardır.
 * - Rakip kabul ederse saat kilitlenir; bir daha değişmez (yalnız öğretmen atayabilir).
 * - Rakip reddederse sıra ona geçer: o da kendi tek teklifini yapabilir.
 * - İki hak da tükenirse eşleşmedeki saat geçerli kalır.
 * - Saati geçen bekleyen teklif düşer (reddedilmiş sayılır).
 */

export const PROPOSAL_LEAD_MS = 30 * 60 * 1000;
const TZ_OFFSET_MIN = 180; // Europe/Istanbul: 2016'dan beri sabit UTC+3

const pad = n => String(n).padStart(2, '0');

/** İstanbul saatine göre gün anahtarı: "2026-12-24". */
export function istDay(ms) {
  const d = new Date(ms + TZ_OFFSET_MIN * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** İstanbul saatine göre günün dakikası. */
export const istMinutes = ms => { const d = new Date(ms + TZ_OFFSET_MIN * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

/** "2026-12-24" + "19:34" → epoch ms (İstanbul saati). Geçersizse null. */
export function istToMs(day, hhmm) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  const tm = /^(\d{1,2})[:.](\d{2})$/.exec(String(hhmm || ''));
  if (!dm || !tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) return null;
  return Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2])) - TZ_OFFSET_MIN * 60000;
}

const toMin = s => { const [h, m] = String(s).split(/[.:]/).map(Number); return h * 60 + m; };
export const minLabel = min => `${pad(Math.floor(min / 60))}.${pad(min % 60)}`;

/** Oyun aralığı: ilk ve son başlangıç dakikası. Son başlangıç = bitiş − slotMinutes. */
export function windowOf(rules) {
  const from = toMin(rules.slotWindow?.from || '18.00');
  const last = toMin(rules.slotWindow?.to || '22.15') - (rules.slotMinutes || 75);
  return { from, last, fromLabel: minLabel(from), lastLabel: minLabel(last) };
}

/** Turun teklif verilebilecek günleri: öğretmenin o tur için açtığı saatlerin günleri. */
export const allowedDays = slots => [...new Set((slots || []).map(s => istDay(s.startsAt)))].sort();

/**
 * Eşleşmeden sonra saat belirlenen turun teklif günleri: yayın gününün ertesinden
 * turun son açık gününe kadar her gün (ör. salı yayın, cuma–cumartesi saatler → çarşamba–cumartesi).
 */
export function dealDays(slots, publishedAt) {
  const own = allowedDays(slots);
  if (!own.length || !Number.isFinite(publishedAt)) return own;
  const last = own.at(-1), out = [];
  for (let ms = istToMs(istDay(publishedAt), '12:00') + 86400000; istDay(ms) <= last; ms += 86400000) out.push(istDay(ms));
  return [...new Set([...out, ...own])].sort();
}

/** Teklif ve yanıtın kapandığı an: masanın maç saatinden PROPOSAL_LEAD_MS önce. */
export const dealClosesAt = scheduledAt => scheduledAt - PROPOSAL_LEAD_MS;

export const emptyDeal = () => ({ proposals: [], agreed: null });

const no = (code, message) => ({ ok: false, code, message });

/** Bekleyen teklifin saati geçtiyse düşer; reddedilmiş gibi sayılır. */
export function settle(deal, now) {
  for (const p of deal.proposals) if (p.status === 'pending' && p.startsAt <= now) { p.status = 'expired'; p.decidedAt = now; }
  return deal;
}

/** Saatin kurallara uyup uymadığı. */
export function checkTime(startsAt, { days, rules, now }) {
  if (!Number.isFinite(startsAt) || startsAt % 60000 !== 0) return no('BAD_TIME', 'Geçerli bir saat seç.');
  if (!days.includes(istDay(startsAt))) return no('BAD_DAY', 'Yalnız turun oyun günlerinden birini seçebilirsin.');
  const w = windowOf(rules);
  const min = istMinutes(startsAt);
  if (min < w.from || min > w.last) return no('OUT_OF_WINDOW', `Başlangıç saati ${w.fromLabel} ile ${w.lastLabel} arasında olmalı.`);
  if (startsAt < now + PROPOSAL_LEAD_MS) return no('TOO_SOON', 'Teklif ettiğin saat en az 30 dakika sonrası olmalı.');
  return { ok: true };
}

/**
 * Teklif gönder. `open`: maç henüz başlamadı ve eşleşmedeki saat gelmedi.
 * @returns {{ok:true, proposal} | {ok:false, code, message}}
 */
export function propose(deal, color, startsAt, { days, rules, now, open = true }) {
  settle(deal, now);
  if (deal.agreed) return no('LOCKED', 'Maç saatiniz kesinleşti; artık değiştirilemez.');
  if (!open) return no('CLOSED', 'Maç saati geldi; artık teklif gönderilemez.');
  if (deal.proposals.some(p => p.status === 'pending')) return no('PENDING', 'Bekleyen bir teklif var; önce yanıtlanmalı.');
  if (deal.proposals.some(p => p.by === color)) return no('USED', 'Saat teklifi hakkını kullandın.');
  const t = checkTime(startsAt, { days, rules, now });
  if (!t.ok) return t;
  const proposal = { by: color, startsAt, sentAt: now, status: 'pending', decidedAt: null };
  deal.proposals.push(proposal);
  return { ok: true, proposal };
}

/** Rakibin teklifini kabul ya da reddet. Kabulde saat kilitlenir. */
export function respond(deal, color, accept, { now, open = true }) {
  settle(deal, now);
  if (deal.agreed) return no('LOCKED', 'Maç saatiniz kesinleşti; artık değiştirilemez.');
  const p = deal.proposals.find(x => x.status === 'pending');
  if (!p) return no('NO_PENDING', 'Yanıtlanacak bir teklif yok.');
  if (p.by === color) return no('OWN_PROPOSAL', 'Kendi teklifini yanıtlayamazsın.');
  if (!open) return no('CLOSED', 'Maç saati geldi; artık teklif yanıtlanamaz.');
  p.status = accept ? 'accepted' : 'rejected';
  p.decidedAt = now;
  if (accept) deal.agreed = { startsAt: p.startsAt, by: 'players', at: now };
  return { ok: true, accepted: Boolean(accept), startsAt: p.startsAt };
}

/** Öğretmenin saat ataması: kilitli olsa da geçerlidir; bekleyen teklif düşer. */
export function teacherSet(deal, startsAt, now) {
  for (const p of deal.proposals) if (p.status === 'pending') { p.status = 'expired'; p.decidedAt = now; }
  deal.agreed = { startsAt, by: 'teacher', at: now };
  return { ok: true };
}

/** Oyuncuya gösterilecek özet. */
export function dealView(deal, color, { now, open = true }) {
  settle(deal, now);
  const opp = color === 'black' ? 'white' : 'black';
  const pending = deal.proposals.find(p => p.status === 'pending') || null;
  const mine = deal.proposals.find(p => p.by === color) || null;
  const theirs = deal.proposals.find(p => p.by === opp) || null;
  const strip = p => (p ? { startsAt: p.startsAt, status: p.status } : null);
  return {
    agreed: deal.agreed ? { startsAt: deal.agreed.startsAt, by: deal.agreed.by } : null,
    mine: strip(mine),
    theirs: strip(theirs),
    awaitingMe: Boolean(open && !deal.agreed && pending && pending.by === opp),
    canPropose: Boolean(open && !deal.agreed && !pending && !mine),
  };
}
