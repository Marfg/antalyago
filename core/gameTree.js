/**
 * core/gameTree.js
 *
 * SGF düğüm ağacı üzerinde oyun modeli: konum hesaplama (yeniden oynatma),
 * hamle ekleme, taş dizme, dal silme / ana yol yapma. Ağacın kendisi SGF'nin
 * kayıpsız düğüm biçimidir (core/sgf.js); burada yalnızca parent bağı eklenir.
 */

import { BoardState } from './boardState.js?v=2026-11-05.robot';
import { applyMove, isValidMove, getGroup, getLiberties } from './ruleEngine.js?v=2026-11-05.robot';
import {
  parseSGF, stringifySGF, boardSizeOf, expandPointList, pointToSgf, sgfToPoint,
} from './sgf.js';

// Sayfa tek bir modül örneği kullansın diye SGF yardımcıları buradan da verilir.
export { decodeSGFBytes, stringifySGF, SgfError } from './sgf.js';

const COLOR_KEY = { black: 'B', white: 'W' };
const POINT_MARK_KEYS = { triangle: 'TR', square: 'SQ', circle: 'CR', cross: 'MA' };
const INFO_KEYS = {
  title: 'GN', event: 'EV', date: 'DT', result: 'RE', komi: 'KM', handicap: 'HA', rules: 'RU', place: 'PC',
  black: 'PB', white: 'PW', blackRank: 'BR', whiteRank: 'WR', summary: 'GC',
};
const other = color => (color === 'black' ? 'white' : 'black');
const keyOf = (x, y) => `${x},${y}`;

function linkParents(node, parent) {
  // Derin oyunlarda özyineleme taşmasın diye yığınla gezilir.
  const stack = [[node, parent]];
  while (stack.length) {
    const [n, p] = stack.pop();
    Object.defineProperty(n, 'parent', { value: p, writable: true, configurable: true, enumerable: false });
    for (const c of n.children) stack.push([c, n]);
  }
}

/** Düğümün hamlesi: {color, x, y} | {color, pass:true} | null */
export function moveOf(node, size) {
  for (const [color, key] of Object.entries(COLOR_KEY)) {
    const v = node.props[key];
    if (!v) continue;
    const p = sgfToPoint(v[0], size);
    return p ? { color, x: p.x, y: p.y } : { color, pass: true };
  }
  return null;
}

export function hasSetup(node) {
  return Boolean(node.props.AB || node.props.AW || node.props.AE);
}

export class GameTree {
  /** @param {{props:object, children:Array}} root */
  constructor(root) {
    this.root = root;
    this.size = boardSizeOf(root);
    linkParents(root, null);
    this._cache = new Map();
  }

  static empty(size = 19) {
    const root = { props: { GM: ['1'], FF: ['4'], CA: ['UTF-8'], AP: ['AntalyaGo:1'], SZ: [String(size)] }, children: [] };
    return new GameTree(root);
  }

  /** Bir SGF metnindeki bütün oyunlar. */
  static fromSGF(text) {
    return parseSGF(text).map(root => new GameTree(root));
  }

  toSGF() {
    const p = this.root.props;
    p.CA = ['UTF-8'];
    if (!p.FF) p.FF = ['4'];
    if (!p.GM) p.GM = ['1'];
    return stringifySGF(this.root);
  }

  invalidate() {
    this._cache.clear();
  }

  pathTo(node) {
    const path = [];
    for (let n = node; n; n = n.parent) path.push(n);
    return path.reverse();
  }

  depthOf(node) {
    let d = 0;
    for (let n = node.parent; n; n = n.parent) d++;
    return d;
  }

  info() {
    const p = this.root.props;
    const get = k => (p[k] ? p[k].join(', ') : '');
    return {
      title: get('GN'), event: get('EV'), date: get('DT'), result: get('RE'),
      komi: get('KM'), handicap: get('HA'), rules: get('RU'), place: get('PC'),
      black: get('PB'), white: get('PW'), blackRank: get('BR'), whiteRank: get('WR'),
      summary: get('GC'),
    };
  }

  /**
   * Düğümdeki konum.
   * @returns {{board:BoardState, captures:{black:number,white:number}, moveNumber:number,
   *   lastMove:object|null, nextColor:'black'|'white', numbers:Map<string,number>}}
   */
  stateAt(node) {
    const cached = this._cache.get(node);
    if (cached) return cached;
    // Önbellekteki en yakın ataya kadar geri git, oradan ileri oyna.
    const chain = [];
    let base = null;
    for (let n = node; n; n = n.parent) {
      const c = this._cache.get(n);
      if (c) { base = c; break; }
      chain.push(n);
    }
    let state = base;
    for (let k = chain.length - 1; k >= 0; k--) {
      state = this._applyNode(state, chain[k]);
      this._cache.set(chain[k], state);
    }
    return state;
  }

  _initialState() {
    const handicap = parseInt(this.root.props.HA?.[0] ?? '0', 10);
    const board = new BoardState(this.size);
    return {
      board,
      captures: { black: 0, white: 0 },
      moveNumber: 0,
      lastMove: null,
      nextColor: handicap >= 2 && this.root.props.AB ? 'white' : 'black',
      numbers: new Map(),
    };
  }

  _applyNode(prev, node) {
    const start = prev ?? this._initialState();
    let board = start.board.clone();
    const captures = { ...start.captures };
    const numbers = new Map(start.numbers);
    let moveNumber = start.moveNumber;
    let lastMove = null;
    let nextColor = start.nextColor;
    const size = this.size;

    const remove = (x, y) => { board.removeStone(x, y); numbers.delete(keyOf(x, y)); };

    if (hasSetup(node)) {
      for (const p of expandPointList(node.props.AE, size)) remove(p.x, p.y);
      for (const [key, color] of [['AB', 'black'], ['AW', 'white']]) {
        for (const p of expandPointList(node.props[key], size)) {
          remove(p.x, p.y);
          board.placeStone(p.x, p.y, color);
        }
      }
      board.koPoint = null;
    }

    const move = moveOf(node, size);
    if (move) {
      moveNumber++;
      if (move.pass) {
        board.koPoint = null;
        lastMove = move;
      } else {
        if (board.isOccupied(move.x, move.y)) remove(move.x, move.y); // bozuk kayıt
        const res = applyMove(board, move.x, move.y, move.color);
        board = res.newState;
        for (const c of res.captured) numbers.delete(keyOf(c.x, c.y));
        captures[move.color] += res.captured.length;
        // Bazı kurallar intihara izin verir; kayıtta varsa kendi grubunu kaldır.
        const own = getGroup(board, move.x, move.y);
        if (getLiberties(board, own).size === 0) {
          for (const k of own) {
            const [x, y] = k.split(',').map(Number);
            remove(x, y);
          }
          captures[other(move.color)] += own.size;
          board.koPoint = null;
        }
        numbers.set(keyOf(move.x, move.y), moveNumber);
        lastMove = { ...move, captured: res.captured };
      }
      nextColor = other(move.color);
    }

    const pl = node.props.PL?.[0]?.toUpperCase();
    if (pl === 'B') nextColor = 'black';
    else if (pl === 'W') nextColor = 'white';
    board.turn = nextColor;

    return { board, captures, moveNumber, lastMove, nextColor, numbers };
  }

  // ── Düzenleme ────────────────────────────────────────────────────

  /**
   * node konumunda hamle oynar. Aynı hamle zaten bir dal ise ona gider.
   * @returns {{node?:object, error?:'OCCUPIED'|'KO'|'SUICIDE'|'OUT_OF_BOUNDS'}}
   */
  play(node, x, y, color = this.stateAt(node).nextColor) {
    const existing = node.children.find(c => {
      const m = moveOf(c, this.size);
      return m && !m.pass && m.color === color && m.x === x && m.y === y;
    });
    if (existing) return { node: existing };
    const st = this.stateAt(node);
    let board = st.board;
    // Ko yalnız rakibi bağlar: aynı renk (PL ile) yeniden oynuyorsa ko noktası serbest.
    if (board.koPoint && st.lastMove?.color === color) {
      board = board.clone();
      board.koPoint = null;
    }
    const check = isValidMove(board, x, y, color);
    if (!check.valid) return { error: check.reason };
    return { node: this._addChild(node, { [COLOR_KEY[color]]: [pointToSgf(x, y)] }) };
  }

  pass(node, color = this.stateAt(node).nextColor) {
    const existing = node.children.find(c => {
      const m = moveOf(c, this.size);
      return m && m.pass && m.color === color;
    });
    if (existing) return { node: existing };
    return { node: this._addChild(node, { [COLOR_KEY[color]]: [''] }) };
  }

  _addChild(parent, props) {
    const child = { props, children: [] };
    Object.defineProperty(child, 'parent', { value: parent, writable: true, configurable: true, enumerable: false });
    parent.children.push(child);
    return child;
  }

  /**
   * Diz modu: (x,y) noktasına renk koyar ya da (color=null) boşaltır.
   * Düğümde hamle ya da devam varsa ayrı bir diz düğümü açılır.
   * @returns {object} düzenlenen düğüm
   */
  setStone(node, x, y, color) {
    let target = node;
    if (moveOf(node, this.size) || node.children.length) target = this._addChild(node, {});
    const point = pointToSgf(x, y);
    const p = target.props;
    // Bu noktayı düğümün diz listelerinden çıkar (sıkıştırılmış listeler açılır).
    for (const key of ['AB', 'AW', 'AE']) {
      if (!p[key]) continue;
      const kept = expandPointList(p[key], this.size).filter(q => q.x !== x || q.y !== y).map(q => pointToSgf(q.x, q.y));
      if (kept.length) p[key] = kept; else delete p[key];
    }
    this.invalidate();
    const before = target.parent ? this.stateAt(target.parent).board.colorAt(x, y) : null;
    if (before !== color) {
      const key = color === 'black' ? 'AB' : color === 'white' ? 'AW' : 'AE';
      (p[key] ??= []).push(point);
    }
    this.invalidate();
    return target;
  }

  /**
   * Diz modunda kurala uygun taş koyma: (x,y)'ye `color` konur (taş varsa rengi
   * değişir). Son nefesini kaybeden rakip gruplar tahtadan alınır (AE olarak
   * yazılır); konan taşın grubu nefessiz kalıyorsa ve hiçbir şey alınmıyorsa
   * işlem reddedilir. Ağaç ancak işlem geçerliyse değişir.
   * @returns {{node?:object, captured?:{x:number,y:number}[], error?:'SUICIDE'|'OUT_OF_BOUNDS'}}
   */
  placeSetupStone(node, x, y, color) {
    const board = this.stateAt(node).board.clone();
    if (!board.isInBounds(x, y)) return { error: 'OUT_OF_BOUNDS' };
    board.removeStone(x, y);
    board.placeStone(x, y, color);
    const opponent = other(color);
    const captured = [];
    const seen = new Set();
    for (const n of board.neighbors(x, y)) {
      if (board.colorAt(n.x, n.y) !== opponent || seen.has(keyOf(n.x, n.y))) continue;
      const group = getGroup(board, n.x, n.y);
      for (const k of group) seen.add(k);
      if (getLiberties(board, group).size) continue;
      for (const k of group) {
        const [cx, cy] = k.split(',').map(Number);
        captured.push({ x: cx, y: cy });
      }
    }
    for (const c of captured) board.removeStone(c.x, c.y);
    if (getLiberties(board, getGroup(board, x, y)).size === 0) return { error: 'SUICIDE' };

    const target = this.setStone(node, x, y, color);
    for (const c of captured) this.setStone(target, c.x, c.y, null);
    return { node: target, captured };
  }

  /** Sıradaki oyuncuyu PL ile belirler. */
  setTurn(node, color) {
    node.props.PL = [color === 'white' ? 'W' : 'B'];
    this.invalidate();
  }

  /** Düğümü ve altındakileri siler; ebeveyni döndürür. Kök silinemez. */
  remove(node) {
    const parent = node.parent;
    if (!parent) return null;
    parent.children.splice(parent.children.indexOf(node), 1);
    this.invalidate();
    return parent;
  }

  /** Düğüme giden yolu her dallanmada ilk sıraya alır (ana yol). */
  promote(node) {
    for (let n = node; n.parent; n = n.parent) {
      const sibs = n.parent.children;
      const i = sibs.indexOf(n);
      if (i > 0) { sibs.splice(i, 1); sibs.unshift(n); }
    }
  }

  /** Bir düğümdeki işaretler (gösterim için). */
  markersOf(node) {
    const p = node.props;
    const size = this.size;
    const points = [];
    for (const [key, type] of [['TR', 'triangle'], ['SQ', 'square'], ['CR', 'circle'], ['MA', 'cross'], ['SL', 'selected']]) {
      for (const q of expandPointList(p[key], size)) points.push({ type, x: q.x, y: q.y });
    }
    const labels = [];
    for (const raw of p.LB ?? []) {
      const i = raw.indexOf(':');
      if (i === -1) continue;
      const q = sgfToPoint(raw.slice(0, i), size);
      if (q) labels.push({ x: q.x, y: q.y, text: raw.slice(i + 1) });
    }
    const lines = [];
    for (const [key, type] of [['AR', 'arrow'], ['LN', 'line']]) {
      for (const raw of p[key] ?? []) {
        const [a, b] = raw.split(':');
        const from = sgfToPoint(a, size);
        const to = sgfToPoint(b, size);
        if (from && to) lines.push({ type, from, to });
      }
    }
    const dimmed = expandPointList(p.DD, size);
    return { points, labels, lines, dimmed };
  }

  /** Düğümün hamlesi (moveOf ile aynı; tahta boyutu ağaçtan gelir). */
  moveAt(node) {
    return moveOf(node, this.size);
  }

  /** Düğümün metin bilgisi: ad (N) ve yorum (C). */
  textOf(node) {
    return { name: node.props.N?.join(' ') ?? '', comment: node.props.C?.join('\n') ?? '' };
  }

  // ── İşaret ve metin düzenleme (Kademe 2) ─────────────────────────
  // İşaretler SGF'de düğüme aittir; yeni düğüm açılmaz, konum değişmez.

  /** Noktadaki nokta işaretlerini (TR/SQ/CR/MA) ve etiketi (LB) kaldırır. */
  _clearPoint(node, x, y) {
    const p = node.props;
    for (const key of Object.values(POINT_MARK_KEYS)) {
      if (!p[key]) continue;
      const kept = expandPointList(p[key], this.size).filter(q => q.x !== x || q.y !== y).map(q => pointToSgf(q.x, q.y));
      if (kept.length) p[key] = kept; else delete p[key];
    }
    if (p.LB) {
      const at = pointToSgf(x, y);
      const kept = p.LB.filter(v => v.slice(0, v.indexOf(':')) !== at);
      if (kept.length) p.LB = kept; else delete p.LB;
    }
  }

  /** Noktadaki işaret: {type, text?} | null */
  markAt(node, x, y) {
    const m = this.markersOf(node);
    const pt = m.points.find(q => q.x === x && q.y === y && q.type !== 'selected');
    if (pt) return { type: pt.type };
    const lb = m.labels.find(q => q.x === x && q.y === y);
    return lb ? { type: 'label', text: lb.text } : null;
  }

  /**
   * Üçgen / kare / daire / çarpı işaretini aç-kapa. Aynı türde işaret varsa
   * kaldırır; başka işaret varsa onun yerine koyar.
   * @param {'triangle'|'square'|'circle'|'cross'} type
   * @returns {boolean} işaret kondu mu
   */
  toggleMark(node, type, x, y) {
    const key = POINT_MARK_KEYS[type];
    if (!key) throw new Error(`Bilinmeyen işaret: ${type}`);
    const had = this.markAt(node, x, y);
    this._clearPoint(node, x, y);
    if (had?.type === type) return false;
    (node.props[key] ??= []).push(pointToSgf(x, y));
    return true;
  }

  /** Noktaya etiket (LB) yazar; text boşsa noktayı temizler. */
  setLabel(node, x, y, text) {
    this._clearPoint(node, x, y);
    const t = String(text ?? '').trim();
    if (t) (node.props.LB ??= []).push(`${pointToSgf(x, y)}:${t}`);
  }

  /** Düğümde kullanılmayan ilk harf (A, B, …) ya da sayı (1, 2, …). */
  nextLabel(node, kind = 'letter') {
    const used = new Set(this.markersOf(node).labels.map(l => l.text));
    if (kind === 'number') {
      for (let i = 1; ; i++) if (!used.has(String(i))) return String(i);
    }
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!used.has(ch)) return ch;
    for (let i = 1; ; i++) if (!used.has(`A${i}`)) return `A${i}`;
  }

  /**
   * Ok (AR) ya da çizgi (LN) aç-kapa. Çizgi yönsüzdür; ok yönlüdür.
   * @returns {boolean} eklendi mi
   */
  toggleLine(node, type, from, to) {
    if (from.x === to.x && from.y === to.y) return false;
    const key = type === 'arrow' ? 'AR' : 'LN';
    const a = pointToSgf(from.x, from.y);
    const b = pointToSgf(to.x, to.y);
    const list = node.props[key] ?? [];
    const same = v => v === `${a}:${b}` || (key === 'LN' && v === `${b}:${a}`);
    if (list.some(same)) {
      const kept = list.filter(v => !same(v));
      if (kept.length) node.props[key] = kept; else delete node.props[key];
      return false;
    }
    node.props[key] = [...list, `${a}:${b}`];
    return true;
  }

  /** Düğümdeki bütün işaretleri siler. */
  clearMarks(node) {
    for (const key of ['TR', 'SQ', 'CR', 'MA', 'LB', 'AR', 'LN', 'SL', 'DD']) delete node.props[key];
  }

  hasMarks(node) {
    return ['TR', 'SQ', 'CR', 'MA', 'LB', 'AR', 'LN', 'SL', 'DD'].some(k => node.props[k]);
  }

  /** Düğüm adı (N) ve yorum (C); boş değer özelliği siler. */
  setText(node, { name, comment } = {}) {
    for (const [key, value] of [['N', name], ['C', comment]]) {
      if (value === undefined) continue;
      if (String(value).trim()) node.props[key] = [String(value)];
      else delete node.props[key];
    }
  }

  /** Oyun bilgisi (kök düğüm). Alan adları info() ile aynıdır. */
  setInfo(fields) {
    const p = this.root.props;
    for (const [field, key] of Object.entries(INFO_KEYS)) {
      if (!(field in fields)) continue;
      const v = String(fields[field] ?? '').trim();
      if (v) p[key] = [v]; else delete p[key];
    }
  }
}
