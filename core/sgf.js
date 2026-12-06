/**
 * core/sgf.js
 *
 * Kayıpsız SGF (FF[4]) okuyucu ve yazıcı. DOM yok; Node ve tarayıcıda çalışır.
 *
 * Düğüm biçimi: { props: { KEY: [değer, ...] }, children: [düğüm, ...] }
 * - Bütün özellikler (bilinmeyenler dahil) okunduğu sırayla saklanır.
 * - Değerler kaçış karakterlerinden arındırılmış metindir; yazarken yeniden
 *   kaçırılır. parse → stringify → parse aynı ağacı verir.
 * - Bir dosyada birden fazla oyun olabilir: parseSGF kök düğüm dizisi döndürür.
 */

export class SgfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SgfError';
  }
}

function isSpace(ch) {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f' || ch === '\v';
}

function isUpper(ch) {
  return ch >= 'A' && ch <= 'Z';
}

function isLetter(ch) {
  return isUpper(ch) || (ch >= 'a' && ch <= 'z');
}

/**
 * SGF metnini oyun ağaçlarına çevirir.
 * @param {string} text
 * @returns {{props:Object<string,string[]>, children:Array}[]} kök düğümler
 */
export function parseSGF(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const roots = [];
  const top = { parent: null, last: null };
  const stack = [top];
  let node = null;       // özellik eklenen düğüm
  let started = false;   // ilk '(' görüldü mü
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];

    if (!started) {
      // İlk '(' öncesindeki her şey (e-posta başlığı, açıklama…) atlanır.
      if (ch === '(' && src.slice(i + 1).trimStart().startsWith(';')) started = true;
      else { i++; continue; }
    }

    if (isSpace(ch)) { i++; continue; }

    if (ch === '(') {
      const ctx = stack[stack.length - 1];
      stack.push({ parent: ctx.last ?? ctx.parent, last: null });
      node = null;
      i++;
      continue;
    }

    if (ch === ')') {
      if (stack.length > 1) stack.pop();
      node = null;
      i++;
      if (stack.length === 1) {
        // Bir oyun bitti; sonraki '(' yeni oyun olabilir, aradaki çöp atlanır.
        started = false;
      }
      continue;
    }

    if (ch === ';') {
      const ctx = stack[stack.length - 1];
      node = { props: {}, children: [] };
      if (ctx.last) ctx.last.children.push(node);
      else if (ctx.parent) ctx.parent.children.push(node);
      else roots.push(node);
      ctx.last = node;
      i++;
      continue;
    }

    if (isLetter(ch)) {
      let ident = '';
      while (i < n && isLetter(src[i])) {
        // FF[3] uzun adları ("AddBlack") — yalnızca büyük harfler anahtardır.
        if (isUpper(src[i])) ident += src[i];
        i++;
      }
      const values = [];
      for (;;) {
        while (i < n && isSpace(src[i])) i++;
        if (src[i] !== '[') break;
        i++;
        let value = '';
        while (i < n && src[i] !== ']') {
          if (src[i] === '\\') {
            i++;
            if (i >= n) break;
            // Yumuşak satır sonu: "\" + satır sonu metinden çıkarılır.
            if (src[i] === '\r') { i++; if (src[i] === '\n') i++; continue; }
            if (src[i] === '\n') { i++; if (src[i] === '\r') i++; continue; }
          }
          value += src[i];
          i++;
        }
        if (i >= n) throw new SgfError('SGF bozuk: kapanmamış değer ( ] eksik ).');
        i++; // ']'
        values.push(value);
      }
      if (!node) throw new SgfError(`SGF bozuk: "${ident}" özelliği bir düğüme ait değil.`);
      if (!ident) continue;
      if (node.props[ident]) node.props[ident].push(...values);
      else node.props[ident] = values;
      continue;
    }

    // Tanınmayan karakter (ör. değer dışı çöp) — atla.
    i++;
  }

  if (!roots.length) throw new SgfError('Metinde SGF oyunu bulunamadı.');
  return roots;
}

function escapeValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

function nodeToString(node) {
  let out = ';';
  for (const [key, values] of Object.entries(node.props)) {
    if (!Array.isArray(values) || values.length === 0) continue;
    out += key;
    for (const v of values) out += '[' + escapeValue(v) + ']';
  }
  return out;
}

/**
 * Oyun ağaçlarını SGF metnine çevirir.
 * @param {Array|object} roots tek kök ya da kök dizisi
 * @returns {string}
 */
export function stringifySGF(roots) {
  const list = Array.isArray(roots) ? roots : [roots];
  const parts = [];

  // Özyineleme yalnızca dallanmada derinleşir; düz hamle zinciri döngüyle yazılır.
  function writeTree(start, depth) {
    let out = '(';
    let node = start;
    let count = 0;
    for (;;) {
      out += nodeToString(node);
      count++;
      if (count === 1 || count % 10 === 0) out += '\n';
      if (node.children.length === 1) { node = node.children[0]; continue; }
      break;
    }
    if (node.children.length > 1) {
      for (const child of node.children) out += '\n' + writeTree(child, depth + 1);
    }
    return out + ')';
  }

  for (const root of list) parts.push(writeTree(root, 0));
  return parts.join('\n') + '\n';
}

// ── Koordinatlar ───────────────────────────────────────────────────

const A = 97;

/** {x,y} → "dd" */
export function pointToSgf(x, y) {
  return String.fromCharCode(A + x) + String.fromCharCode(A + y);
}

/**
 * "dd" → {x,y}; pas ("" ya da 19×19'a kadar "tt") için null.
 */
export function sgfToPoint(value, size = 19) {
  const v = String(value ?? '').trim();
  if (v === '' || (v === 'tt' && size <= 19)) return null;
  if (v.length < 2) return null;
  const x = v.charCodeAt(0) - A;
  const y = v.charCodeAt(1) - A;
  if (x < 0 || y < 0 || x >= size || y >= size) return null;
  return { x, y };
}

/**
 * Nokta listesi değerlerini açar; sıkıştırılmış "aa:cc" dikdörtgenlerini destekler.
 */
export function expandPointList(values, size = 19) {
  const out = [];
  for (const raw of values ?? []) {
    const v = String(raw).trim();
    const colon = v.indexOf(':');
    if (colon === -1) {
      const p = sgfToPoint(v, size);
      if (p) out.push(p);
      continue;
    }
    const a = sgfToPoint(v.slice(0, colon), size);
    const b = sgfToPoint(v.slice(colon + 1), size);
    if (!a || !b) continue;
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) {
      for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) out.push({ x, y });
    }
  }
  return out;
}

/**
 * SZ değerinden kare tahta boyutu. "19" ya da "19:19". Yoksa 19.
 */
export function boardSizeOf(root) {
  const raw = root?.props?.SZ?.[0];
  if (raw === undefined) return 19;
  const [a, b] = String(raw).split(':').map(s => parseInt(s, 10));
  if (!Number.isInteger(a) || a < 2 || a > 25) throw new SgfError(`Desteklenmeyen tahta boyutu: ${raw}`);
  if (b !== undefined && b !== a) throw new SgfError(`Kare olmayan tahta desteklenmiyor: ${raw}`);
  return a;
}

// ── Karakter kodlaması ─────────────────────────────────────────────

/**
 * Dosya baytlarını metne çevirir. Önce UTF-8 denenir; olmazsa dosyadaki CA[]
 * değeri, o da yoksa Türkçe Windows kodlaması (windows-1254) kullanılır.
 * @param {ArrayBuffer|Uint8Array} bytes
 */
export function decodeSGFBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^﻿/, '');
  } catch { /* UTF-8 değil */ }
  const latin = new TextDecoder('latin1').decode(data);
  const ca = /CA\s*\[([^\]]*)\]/i.exec(latin)?.[1]?.trim();
  for (const label of [ca, 'windows-1254']) {
    if (!label) continue;
    try { return new TextDecoder(label).decode(data); } catch { /* bilinmeyen etiket */ }
  }
  return latin;
}
