/**
 * tahta/tahtaPage.js — Tahta sayfası (Kademe 1).
 *
 * Boş tahta aç (9/13/19), taş diz (AB/AW/AE), hamle oyna, varyasyonları hamle
 * ağacında izle, SGF yükle / yapıştır / sürükle-bırak, oynat ve indir.
 * İşaretler ve yorumlar bu kademede yalnızca gösterilir.
 */

import { GameTree, moveOf, decodeSGFBytes, stringifySGF, SgfError } from '../core/gameTree.js?v=2026-12-06.tahta';
import { BoardView, coordLabel } from './boardView.js?v=2026-12-06.tahta';
import { TreeView } from './treeView.js?v=2026-12-06.tahta';

const $ = id => document.getElementById(id);
const COLOR_TR = { black: 'Siyah', white: 'Beyaz' };
const ERROR_TR = {
  OCCUPIED: 'Bu nokta dolu.',
  KO: 'Ko: bu taşı hemen geri alamazsın; önce başka bir yere oyna.',
  SUICIDE: 'İntihar hamlesi: taş konunca hiç nefesi kalmaz.',
  OUT_OF_BOUNDS: 'Tahta dışında.',
};
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const state = {
  games: [],
  gameIndex: 0,
  tree: null,
  current: null,
  pref: new WeakMap(),   // düğüm → ileri giderken seçilecek çocuk
  mode: 'play',          // 'play' (sırayla) | 'setup' (taş dizme)
  tool: 'play',          // 'play' | 'black' | 'white' | 'erase'
  newSize: 19,
  numbers: false,
  variations: true,
  dirty: false,
  fileName: '',
  timer: 0,
};

const board = new BoardView($('tb-board'), { onPoint: onBoardPoint });
const treeView = new TreeView($('tb-tree'), { onSelect: node => { stopAutoplay(); goTo(node); } });

// ── Yükleme ───────────────────────────────────────────────────────

function setGames(games, fileName = '') {
  state.games = games;
  state.fileName = fileName;
  state.dirty = false;
  selectGame(0);
  const wrap = $('tb-game-wrap');
  const select = $('tb-game');
  select.replaceChildren();
  games.forEach((g, i) => {
    const info = g.info();
    const opt = document.createElement('option');
    opt.value = String(i);
    const who = info.black || info.white ? `${info.black || '?'} – ${info.white || '?'}` : '';
    opt.textContent = `${i + 1}. ${info.title || who || `${g.size}×${g.size} oyun`}`;
    select.appendChild(opt);
  });
  wrap.hidden = games.length < 2;
}

function selectGame(i) {
  stopAutoplay();
  state.gameIndex = i;
  state.tree = state.games[i];
  state.pref = new WeakMap();
  state.current = state.tree.root;
  if ([9, 13, 19].includes(state.tree.size)) state.newSize = state.tree.size;
  treeView.setTree(state.tree);
  renderInfo();
  render();
}

function newBoard(size) {
  if (!confirmDiscard()) return;
  setGames([GameTree.empty(size)]);
  message(`${size}×${size} boş tahta hazır. Hamle modunda sırayla oyna, Diz modunda pozisyon kur.`);
}

function loadText(text, fileName = '') {
  let games;
  try {
    games = GameTree.fromSGF(text);
  } catch (e) {
    message(e instanceof SgfError ? e.message : `SGF okunamadı: ${e.message}`, 'danger');
    return false;
  }
  if (!confirmDiscard()) return false;
  setGames(games, fileName);
  const g = state.tree;
  const count = countNodes(g.root);
  message(`${fileName || 'SGF'} yüklendi: ${g.size}×${g.size}${games.length > 1 ? `, ${games.length} oyun` : ''}, ${count} düğüm. → ile ilerle ya da Oynat'a bas.`, 'success');
  return true;
}

async function loadFile(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { message('Dosya çok büyük (20 MB sınırı).', 'danger'); return; }
  const bytes = await file.arrayBuffer();
  loadText(decodeSGFBytes(bytes), file.name);
}

async function loadFromQuery() {
  const raw = new URLSearchParams(location.search).get('sgf');
  if (!raw) return false;
  // Yalnızca aynı sitedeki göreli .sgf yolları (dış adres ya da üst dizin yok).
  if (!/\.sgf$/i.test(raw) || /^[a-z]+:|^\/\/|\.\.|\\/i.test(raw)) {
    message('Bağlantıdaki SGF yolu geçersiz.', 'danger');
    return false;
  }
  try {
    const res = await fetch(encodeURI(raw));
    if (!res.ok) throw new Error(String(res.status));
    return loadText(decodeSGFBytes(await res.arrayBuffer()), raw.split('/').pop());
  } catch (e) {
    message(`SGF indirilemedi (${e.message}).`, 'danger');
    return false;
  }
}

function countNodes(root) {
  let c = 0;
  const st = [root];
  while (st.length) { const n = st.pop(); c++; for (const k of n.children) st.push(k); }
  return c;
}

function confirmDiscard() {
  if (!state.dirty) return true;
  return window.confirm('Kaydedilmemiş değişiklikler var. SGF indirmeden devam edersen kaybolacak. Devam edilsin mi?');
}

function save() {
  if (!state.tree) return;
  const roots = state.games.map(g => { g.toSGF(); return g.root; });
  const text = stringifySGF(roots);
  const info = state.tree.info();
  let name = state.fileName;
  if (!name) {
    const base = info.title || (info.black || info.white ? `${info.black || 'siyah'}-${info.white || 'beyaz'}` : `antalyago-tahta-${new Date().toISOString().slice(0, 10)}`);
    name = `${base.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'antalyago-tahta'}.sgf`;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-go-sgf;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  state.dirty = false;
  message(`${name} indirildi.`, 'success');
}

// ── Gezinme ───────────────────────────────────────────────────────

// Bilgi ve başarı mesajları gezinmeye başlayınca kalkar; uyarılar kalır.
function clearInfo() {
  const el = $('tb-message');
  if (!el.className.includes('is-warning') && !el.className.includes('is-danger')) message('');
}

function goTo(node) {
  if (!node) return;
  clearInfo();
  // İleri gidişte bu yolun hatırlanması için atalara tercih yaz.
  for (let n = node; n.parent; n = n.parent) state.pref.set(n.parent, n);
  state.current = node;
  render();
}

function nextOf(node) {
  const p = state.pref.get(node);
  return p && node.children.includes(p) ? p : node.children[0] ?? null;
}

function forward() {
  const n = nextOf(state.current);
  if (n) goTo(n);
  return Boolean(n);
}

function back() {
  clearInfo();
  if (state.current.parent) {
    state.pref.set(state.current.parent, state.current);
    state.current = state.current.parent;
    render();
  }
}

function toStart() { state.current = state.tree.root; render(); }

function toEnd() {
  let n = state.current;
  for (let next = nextOf(n); next; next = nextOf(n)) n = next;
  goTo(n);
}

function sibling(step) {
  const n = state.current;
  if (!n.parent) return;
  const sibs = n.parent.children;
  const i = sibs.indexOf(n) + step;
  if (i < 0 || i >= sibs.length) return;
  goTo(sibs[i]);
}

function startAutoplay() {
  if (state.timer) return;
  if (!nextOf(state.current)) toStart();
  const tick = () => { if (!forward()) stopAutoplay(); };
  state.timer = setInterval(tick, Number($('tb-speed').value));
  $('tb-play').setAttribute('aria-pressed', 'true');
  $('tb-play').setAttribute('aria-label', 'Durdur');
}

function stopAutoplay() {
  if (!state.timer) return;
  clearInterval(state.timer);
  state.timer = 0;
  $('tb-play').setAttribute('aria-pressed', 'false');
  $('tb-play').setAttribute('aria-label', 'Oynat');
}

// ── Düzenleme ─────────────────────────────────────────────────────

function edited(node, structure = true) {
  state.dirty = true;
  if (structure) treeView.setTree(state.tree);
  goTo(node);
}

const OPPOSITE = { black: 'white', white: 'black', erase: 'erase' };

function onBoardPoint(x, y, { alt = false } = {}) {
  stopAutoplay();
  const tree = state.tree;
  if (state.mode === 'setup') {
    // Sağ tık karşı rengi koyar (CGoban'daki gibi); silgide de siler.
    const tool = alt ? OPPOSITE[state.tool] : state.tool;
    const before = tree.stateAt(state.current).board.colorAt(x, y);
    const color = tool === 'erase' ? null : tool;
    if (before === color) {
      // Aynı renkli taşa tıklamak taşı kaldırır (hızlı düzeltme).
      if (color === null) return;
      edited(tree.setStone(state.current, x, y, null));
    } else {
      edited(tree.setStone(state.current, x, y, color));
    }
    message('');
    return;
  }
  if (alt) return;
  const res = tree.play(state.current, x, y);
  if (res.error) { message(ERROR_TR[res.error] ?? res.error, 'warning'); return; }
  const isNew = !treeHas(res.node);
  message('');
  if (isNew) edited(res.node); else goTo(res.node);
}

function treeHas(node) {
  return treeView.pos?.has(node);
}

/**
 * Araç: 'play' sırayla hamle oynar (B, W, B…); 'black' / 'white' aynı renkten
 * ard arda taş dizer (AB/AW, problem kurmak için); 'erase' taş kaldırır.
 */
function setTool(tool) {
  state.tool = tool;
  state.mode = tool === 'play' ? 'play' : 'setup';
  document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tool === tool)));
  const hint = {
    play: 'Sırayla: siyah ve beyaz sırayla oynar, hamleler ağaca kaydedilir.',
    black: 'Siyah diz: her tıklama siyah taş koyar, sıra değişmez. Sağ tık beyaz koyar, aynı taşa tıklamak kaldırır.',
    white: 'Beyaz diz: her tıklama beyaz taş koyar, sıra değişmez. Sağ tık siyah koyar, aynı taşa tıklamak kaldırır.',
    erase: 'Sil: tıkladığın taşı kaldırır.',
  }[tool];
  $('tb-tool-hint').textContent = hint;
  render();
}

// ── Görünüm ───────────────────────────────────────────────────────

function message(text, tone = '') {
  const el = $('tb-message');
  el.textContent = text;
  el.className = `status-message tb-message${tone ? ` is-${tone}` : ''}`;
  el.hidden = !text;
}

function renderInfo() {
  const info = state.tree.info();
  const hasPlayers = info.black || info.white;
  $('tb-kicker').textContent = state.fileName ? state.fileName : `${state.tree.size}×${state.tree.size} tahta`;
  $('tb-title').textContent = info.title || info.event || (hasPlayers ? 'Oyun kaydı' : state.fileName ? 'SGF' : 'Boş tahta');
  const players = $('tb-players');
  players.hidden = !hasPlayers;
  if (hasPlayers) {
    players.replaceChildren();
    const add = (color, name, rank) => {
      const span = document.createElement('span');
      span.className = 'tb-player';
      const dot = document.createElement('span');
      dot.className = `tb-dot tb-dot--${color}`;
      span.append(dot, `${name || '?'}${rank ? ` (${rank})` : ''}`);
      players.appendChild(span);
    };
    add('black', info.black, info.blackRank);
    add('white', info.white, info.whiteRank);
  }
  const meta = [info.date, info.komi && `Komi ${info.komi}`, info.handicap && `Handikap ${info.handicap}`, info.result && formatResult(info.result)].filter(Boolean);
  $('tb-meta').hidden = !meta.length;
  $('tb-meta').textContent = meta.join(' · ');
  document.querySelectorAll('[data-size]').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.size) === state.newSize)));
}

/** SGF RE[] değerini okunur Türkçeye çevirir: B+R, W+3.5, B+T, 0, Draw… */
function formatResult(raw) {
  const v = raw.trim();
  if (/^(0|draw|jigo)$/i.test(v)) return 'Sonuç: berabere';
  const m = /^([BW])\+(.*)$/i.exec(v);
  if (!m) return `Sonuç: ${v}`;
  const who = m[1].toUpperCase() === 'B' ? 'Siyah' : 'Beyaz';
  const how = m[2].trim();
  if (!how) return `Sonuç: ${who} kazandı`;
  if (/^(r|resign)$/i.test(how)) return `Sonuç: ${who} kazandı (teslim)`;
  if (/^(t|time)$/i.test(how)) return `Sonuç: ${who} kazandı (süre)`;
  if (/^(f|forfeit)$/i.test(how)) return `Sonuç: ${who} kazandı (hükmen)`;
  if (/^\d+(\.\d+)?$/.test(how)) return `Sonuç: ${who} ${how} puanla kazandı`;
  return `Sonuç: ${who} kazandı (${how})`;
}

function render() {
  const tree = state.tree;
  const node = state.current;
  const s = tree.stateAt(node);

  // Varyasyon ipuçları: birden fazla devam varsa harflerle göster.
  let variations = [];
  if (state.variations && node.children.length > 1) {
    node.children.forEach((c, i) => {
      const m = moveOf(c, tree.size);
      if (m && !m.pass) variations.push({ x: m.x, y: m.y, color: m.color, label: LETTERS[i] ?? '' });
    });
  }

  let ghost = null;
  if (state.mode === 'play') ghost = { color: s.nextColor };
  else ghost = { color: state.tool, replace: true };

  board.render({
    board: s.board,
    lastMove: s.lastMove,
    markers: tree.markersOf(node),
    numbers: state.numbers ? s.numbers : null,
    variations,
    ghost,
  });

  // Durum satırı
  const parts = [];
  const m = s.lastMove;
  if (m) parts.push(`${s.moveNumber}. hamle: ${COLOR_TR[m.color]} ${m.pass ? 'pas' : coordLabel(m.x, m.y, tree.size)}`);
  else parts.push(node.parent ? 'Diz düğümü' : 'Başlangıç');
  parts.push(`Sıra: ${COLOR_TR[s.nextColor]}`);
  parts.push(`Esir ● ${s.captures.black} ○ ${s.captures.white}`);
  const sibs = node.parent?.children.length ?? 1;
  if (sibs > 1) parts.push(`Dal ${node.parent.children.indexOf(node) + 1}/${sibs}`);
  if (node.children.length > 1) parts.push(`${node.children.length} devam`);
  $('tb-turnline').textContent = parts.join(' · ');

  // Yorum
  const { name, comment } = tree.textOf(node);
  $('tb-comment').hidden = !name && !comment;
  $('tb-node-name').hidden = !name;
  $('tb-node-name').textContent = name;
  $('tb-comment-text').textContent = comment;

  // Düğmeler
  $('tb-prev').disabled = !node.parent;
  $('tb-first').disabled = !node.parent;
  $('tb-next').disabled = !node.children.length;
  $('tb-last').disabled = !node.children.length;
  $('tb-delete').disabled = !node.parent;
  $('tb-promote').disabled = !node.parent || isMainLine(node);
  $('tb-pass').disabled = state.mode !== 'play';

  treeView.setCurrent(node);
}

function isMainLine(node) {
  for (let n = node; n.parent; n = n.parent) if (n.parent.children[0] !== n) return false;
  return true;
}

// ── Olaylar ───────────────────────────────────────────────────────

$('tb-first').addEventListener('click', () => { stopAutoplay(); toStart(); });
$('tb-prev').addEventListener('click', () => { stopAutoplay(); back(); });
$('tb-next').addEventListener('click', () => { stopAutoplay(); forward(); });
$('tb-last').addEventListener('click', () => { stopAutoplay(); toEnd(); });
$('tb-play').addEventListener('click', () => (state.timer ? stopAutoplay() : startAutoplay()));
$('tb-speed').addEventListener('change', () => { if (state.timer) { stopAutoplay(); startAutoplay(); } });

document.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', () => {
  state.newSize = Number(b.dataset.size);
  document.querySelectorAll('[data-size]').forEach(o => o.setAttribute('aria-checked', String(o === b)));
}));
$('tb-new').addEventListener('click', () => newBoard(state.newSize));
document.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));

$('tb-open').addEventListener('click', () => $('tb-file').click());
$('tb-file').addEventListener('change', e => { loadFile(e.target.files[0]); e.target.value = ''; });
$('tb-save').addEventListener('click', save);
$('tb-game').addEventListener('change', e => selectGame(Number(e.target.value)));

$('tb-paste-open').addEventListener('click', () => { $('tb-paste-text').value = ''; $('tb-paste').showModal(); });
$('tb-paste').addEventListener('close', () => {
  if ($('tb-paste').returnValue === 'ok') loadText($('tb-paste-text').value, '');
});

$('tb-turn').addEventListener('click', () => {
  const s = state.tree.stateAt(state.current);
  state.tree.setTurn(state.current, s.nextColor === 'black' ? 'white' : 'black');
  edited(state.current, false);
});
$('tb-pass').addEventListener('click', () => {
  stopAutoplay();
  const res = state.tree.pass(state.current);
  const isNew = !treeHas(res.node);
  if (isNew) edited(res.node); else goTo(res.node);
});
$('tb-promote').addEventListener('click', () => {
  state.tree.promote(state.current);
  edited(state.current);
});
$('tb-delete').addEventListener('click', () => {
  const node = state.current;
  const count = countNodes(node);
  if (count > 1 && !window.confirm(`Bu hamle ve sonrasındaki ${count - 1} düğüm silinecek. Emin misin?`)) return;
  const parent = state.tree.remove(node);
  if (parent) edited(parent);
});
$('tb-numbers').addEventListener('change', e => { state.numbers = e.target.checked; render(); });
$('tb-vars').addEventListener('change', e => { state.variations = e.target.checked; render(); });

document.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select, dialog') || e.altKey || e.ctrlKey || e.metaKey) return;
  const map = {
    ArrowLeft: back, ArrowRight: forward, Home: toStart, End: toEnd,
    ArrowUp: () => sibling(-1), ArrowDown: () => sibling(1),
  };
  const toolKeys = { 1: 'play', 2: 'black', 3: 'white', 4: 'erase' };
  if (toolKeys[e.key]) {
    e.preventDefault();
    setTool(toolKeys[e.key]);
    return;
  }
  if (map[e.key]) {
    e.preventDefault();
    stopAutoplay();
    map[e.key]();
  } else if (e.key === ' ' && !e.target.closest?.('button')) {
    e.preventDefault();
    if (state.timer) stopAutoplay(); else startAutoplay();
  }
});

// Sürükle-bırak
const drop = $('tb-drop');
let dragDepth = 0;
document.addEventListener('dragenter', e => {
  if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
  dragDepth++;
  drop.classList.add('is-dragging');
});
document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) drop.classList.remove('is-dragging'); });
document.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', e => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  dragDepth = 0;
  drop.classList.remove('is-dragging');
  loadFile(e.dataTransfer.files[0]);
});

// Sayfaya doğrudan SGF metni yapıştırma
document.addEventListener('paste', e => {
  if (e.target.closest?.('input, textarea')) return;
  const text = e.clipboardData?.getData('text') ?? '';
  if (!text.includes('(;')) return;
  e.preventDefault();
  loadText(text, '');
});

window.addEventListener('beforeunload', e => {
  if (!state.dirty) return;
  e.preventDefault();
  e.returnValue = '';
});

// ── Başlangıç ─────────────────────────────────────────────────────

setGames([GameTree.empty(19)]);
setTool('play');
message('19×19 boş tahta. Boyut seçip "Yeni tahta" de, ya da bir SGF aç, yapıştır veya sürükleyip bırak.');
loadFromQuery();
