/**
 * core/tournament/sgf.js
 *
 * Turnuva oyununu SGF (FF[4]) metnine çevirir. Saf; sunucu ve testler kullanır.
 * Koordinatlar motordakiyle aynı: x sütun (soldan), y satır (üstten); a=0.
 */

import { istDay } from './timeDeal.js?v=2026-12-21.11';

/** SGF değerinde `]` ve `\` kaçırılır; denetim karakterleri boşluk olur. */
export const sgfText = s => String(s ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').replace(/([\]\\])/g, '\\$1');

const pt = (x, y) => String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
const side = c => (c === 'black' || c === 1 ? 'B' : 'W');
const REASON = { resign: 'R', timeout: 'T', forfeit: 'F' };
const REASON_TR = { score: 'Sayım', resign: 'Terk', timeout: 'Süre bitti', forfeit: 'Hükmen', referee: 'Hakem kararı' };

/** SGF sonucu: "B+4.5", "W+R", "B+T", "W+F"; hakem kararında sayı yoksa yalnız kazanan ("B+"). */
export function sgfResult(result) {
  if (!result) return null;
  if (!result.winner) return 'Void';
  const w = side(result.winner);
  if (REASON[result.reason]) return `${w}+${REASON[result.reason]}`;
  if (result.score && Number.isFinite(result.score.margin)) return `${w}+${result.score.margin}`;
  return `${w}+`;
}

/**
 * @param {object} g
 * @param {Array<{color, x?, y?, pass?}>} g.moves
 * @param {{winner, reason, score?}|null} g.result
 * @param {{name, section}} g.black / g.white
 * @param {object} g.rules  boardSize, komi, clock
 * @param {number} g.round, g.table, g.date (ms)
 */
export function toSgf({ moves = [], result = null, black = {}, white = {}, rules = {}, round, table, date, event = 'Okul Go Turnuvası' }) {
  const props = [
    ['GM', '1'], ['FF', '4'], ['CA', 'UTF-8'], ['AP', 'AntalyaGo Turnuva'],
    ['SZ', String(rules.boardSize || 9)], ['KM', String(rules.komi ?? 3.5)], ['RU', 'Chinese'],
    ['EV', event], ['RO', String(round ?? '')], ['GN', `${round}. tur, masa ${table}`],
    date ? ['DT', istDay(date)] : null,
    ['PB', black.name || ''], black.section ? ['BT', black.section] : null,
    ['PW', white.name || ''], white.section ? ['WT', white.section] : null,
    rules.clock ? ['TM', String(Math.round(rules.clock.initialMs / 1000))] : null,
    rules.clock?.incrementMs ? ['OT', `Her hamlede +${Math.round(rules.clock.incrementMs / 1000)} sn`] : null,
    sgfResult(result) ? ['RE', sgfResult(result)] : null,
    result ? ['C', `Sonuç: ${REASON_TR[result.reason] || result.reason}${result.score ? ` (Siyah ${result.score.black}, Beyaz ${result.score.white})` : ''}`] : ['C', 'Oyun tamamlanmadı.'],
  ].filter(Boolean);
  const head = ';' + props.map(([k, v]) => `${k}[${sgfText(v)}]`).join('');
  const body = moves.map(m => `;${side(m.color)}[${m.pass ? '' : pt(m.x, m.y)}]`).join('');
  return `(${head}${body})\n`;
}

/** Dosya adı için güvenli parça: Türkçe harfler sadeleşir. */
export function fileSlug(s) {
  const map = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', İ: 'i', Ö: 'o', Ş: 's', Ü: 'u' };
  return String(s ?? '').replace(/[çğıöşüÇĞİÖŞÜ]/g, c => map[c]).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'oyun';
}
