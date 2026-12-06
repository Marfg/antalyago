/**
 * tahta/tahtaPage.js — SGF Editörü sayfası.
 *
 * Kademe 1: boş tahta aç (9/13/19), taş diz (AB/AW/AE), hamle oyna,
 * varyasyonları hamle ağacında izle, SGF yükle / yapıştır / sürükle-bırak,
 * oynat ve indir.
 * Kademe 2: işaret araçları (TR/SQ/CR/MA/LB/AR/LN), yorum ve konum adı
 * yazma, oyun bilgisi, tarayıcıda otomatik kayıt, ders pozisyonları kütüphanesi.
 * Kademe 3: Ders Defteri — konumları ders adımı yap (Anlatım/İzlet/Soru/Serbest),
 * soru cevaplarını Doğru/Yanlış işaretle, dersi öğrenci gibi oyna.
 */

import { GameTree, moveOf, decodeSGFBytes, stringifySGF, SgfError } from '../core/gameTree.js?v=2026-12-07.k3';
import { BoardView, coordLabel } from './boardView.js?v=2026-12-07.k3';
import { TreeView } from './treeView.js?v=2026-12-07.k3';
import { LIBRARY } from './library.js?v=2026-12-07.k3';
import { createLessonPlayer } from './lessonPlayer.js?v=2026-12-07.k3';
import {
  stepTypeOf, setStepType, lessonSteps, answersOf, setVerdict, lessonIssues, STEP_LABELS, STEP_HINTS,
} from '../core/lesson.js?v=2026-12-07.k3';

const $ = id => document.getElementById(id);
const COLOR_TR = { black: 'Siyah', white: 'Beyaz' };
const ERROR_TR = {
  OCCUPIED: 'Bu nokta dolu.',
  KO: 'Ko: bu taşı hemen geri alamazsın; önce başka bir yere oyna.',
  SUICIDE: 'İntihar hamlesi: taş konunca hiç nefesi kalmaz.',
  OUT_OF_BOUNDS: 'Tahta dışında.',
};
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SHAPE_TOOLS = new Set(['triangle', 'square', 'circle', 'cross']);
const LINE_TOOLS = new Set(['arrow', 'line']);
const AUTOSAVE_KEY = 'antalyago-sgf-editor';
const AUTOSAVE_MAX = 2_500_000; // karakter; localStorage kotasının güvenli yarısı

const state = {
  games: [],
  gameIndex: 0,
  tree: null,
  current: null,
  pref: new WeakMap(),   // düğüm → ileri giderken seçilecek çocuk
  mode: 'play',          // 'play' (sırayla) | 'setup' (taş dizme) | 'mark' (işaret)
  tool: 'play',          // play | black | white | erase | triangle | square | circle | cross | letter | number | arrow | line
  pending: null,         // ok/çizgi aracında seçilen başlangıç noktası
  newSize: 19,
  numbers: false,
  variations: true,
  dirty: false,          // SGF olarak indirilmemiş değişiklik var
  autosaveOk: true,      // son otomatik kayıt başarılı mı
  ready: false,          // başlangıç yüklemesi bitti mi (öncesinde otomatik kayıt yazılmaz)
  fileName: '',
  timer: 0,
};

const board = new BoardView($('tb-board'), { onPoint: onBoardPoint });
const treeView = new TreeView($('tb-tree'), { onSelect: node => { stopAutoplay(); goTo(node); } });
const player = createLessonPlayer({
  board,
  els: {
    root: $('tb-player'), kicker: $('tb-player-kicker'), title: $('tb-player-title'), text: $('tb-player-text'),
    feedback: $('tb-player-feedback'), progress: $('tb-player-progress'),
    prev: $('tb-player-prev'), next: $('tb-player-next'), retry: $('tb-player-retry'), hintBtn: $('tb-player-hint'), exit: $('tb-player-exit'),
  },
  onExit: exitLesson,
});

// ── Yükleme ───────────────────────────────────────────────────────

function setGames(games, fileName = '') {
  if (player.active) { player.stop(); exitLesson(); }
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
  message(`${size}×${size} boş tahta hazır. Sırayla oyna ya da Siyah / Beyaz araçlarıyla pozisyon diz.`);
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
  const steps = lessonSteps(g).length;
  const tail = steps ? `Bu bir ders (${steps} adım): "Öğrenci gibi dene" ile oyna.` : "→ ile ilerle ya da Oynat'a bas.";
  message(`${fileName || 'SGF'} yüklendi: ${g.size}×${g.size}${games.length > 1 ? `, ${games.length} oyun` : ''}, ${count} düğüm. ${tail}`, 'success');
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
  return loadFromPath(raw, raw.split('/').pop());
}

/** Aynı sitedeki göreli bir .sgf yolunu açar (dış adres ya da üst dizin yok). */
async function loadFromPath(raw, fileName) {
  if (!/\.sgf$/i.test(raw) || /^[a-z]+:|^\/\/|\.\.|\\/i.test(raw)) {
    message('SGF yolu geçersiz.', 'danger');
    return false;
  }
  try {
    const res = await fetch(encodeURI(raw));
    if (!res.ok) throw new Error(String(res.status));
    return loadText(decodeSGFBytes(await res.arrayBuffer()), fileName);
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
  return window.confirm('SGF olarak indirmediğin değişiklikler var. Devam edersen tarayıcıdaki kayıt da yenisiyle değişecek ve bu çalışma kaybolacak. Devam edilsin mi?');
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
  scheduleAutosave();
}

// ── Otomatik kayıt (tarayıcı) ─────────────────────────────────────

let autosaveTimer = 0;

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosave, 500);
}

function pathOf(node) {
  const path = [];
  for (let n = node; n.parent; n = n.parent) path.push(n.parent.children.indexOf(n));
  return path.reverse();
}

function autosave() {
  clearTimeout(autosaveTimer);
  if (!state.tree) return;
  let text;
  try {
    text = stringifySGF(state.games.map(g => { g.toSGF(); return g.root; }));
  } catch { return; }
  const wasOk = state.autosaveOk;
  if (text.length > AUTOSAVE_MAX) {
    state.autosaveOk = false;
  } else {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({
        v: 1, sgf: text, fileName: state.fileName, gameIndex: state.gameIndex, path: pathOf(state.current), dirty: state.dirty, savedAt: Date.now(),
      }));
      state.autosaveOk = true;
    } catch {
      state.autosaveOk = false;
    }
  }
  if (wasOk && !state.autosaveOk) {
    message('Bu dosya tarayıcıya otomatik kaydedilemeyecek kadar büyük. Değişikliklerini kaybetmemek için SGF indir.', 'warning');
  }
}

/** Son çalışmayı geri yükler. @returns {boolean} */
function restoreAutosave() {
  let data;
  try { data = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) ?? 'null'); } catch { data = null; }
  if (!data?.sgf) return false;
  let games;
  try { games = GameTree.fromSGF(data.sgf); } catch { return false; }
  setGames(games, data.fileName || '');
  if (data.gameIndex > 0 && data.gameIndex < games.length) {
    $('tb-game').value = String(data.gameIndex);
    selectGame(data.gameIndex);
  }
  state.dirty = Boolean(data.dirty);
  let node = state.tree.root;
  for (const i of data.path ?? []) {
    if (!node.children[i]) break;
    node = node.children[i];
  }
  goTo(node);
  const when = new Date(data.savedAt || Date.now()).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
  message(`Son çalışman geri yüklendi (${when}). Boş tahta için "Yeni tahta"ya bas.`, 'success');
  return true;
}

const OPPOSITE = { black: 'white', white: 'black', erase: 'erase' };

function onMarkPoint(x, y) {
  const tree = state.tree;
  const node = state.current;
  const tool = state.tool;
  if (SHAPE_TOOLS.has(tool)) {
    tree.toggleMark(node, tool, x, y);
  } else if (tool === 'letter' || tool === 'number') {
    const at = tree.markAt(node, x, y);
    // Etiketli noktaya tıklamak etiketi siler; boş noktaya sıradakini yazar.
    tree.setLabel(node, x, y, at?.type === 'label' ? '' : tree.nextLabel(node, tool));
  } else if (LINE_TOOLS.has(tool)) {
    if (!state.pending) {
      state.pending = { x, y };
      render();
      return;
    }
    const from = state.pending;
    state.pending = null;
    if (from.x === x && from.y === y) { render(); return; } // aynı noktaya ikinci tık: vazgeç
    tree.toggleLine(node, tool, from, { x, y });
  }
  edited(node, false);
}

function onBoardPoint(x, y, { alt = false } = {}) {
  if (player.active) { if (!alt) player.onPoint(x, y); return; }
  stopAutoplay();
  const tree = state.tree;
  if (state.mode === 'mark') {
    if (alt) {
      // Sağ tık: noktadaki işareti sil.
      tree.setLabel(state.current, x, y, '');
      state.pending = null;
      edited(state.current, false);
      return;
    }
    onMarkPoint(x, y);
    return;
  }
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
  state.pending = null;
  state.mode = tool === 'play' ? 'play' : ['black', 'white', 'erase'].includes(tool) ? 'setup' : 'mark';
  document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tool === tool)));
  const markTail = ' İşaret bu konuma kaydedilir; sağ tık noktadaki işareti siler.';
  const hint = {
    play: 'Sırayla: siyah ve beyaz sırayla oynar, hamleler ağaca kaydedilir.',
    black: 'Siyah diz: her tıklama siyah taş koyar, sıra değişmez. Sağ tık beyaz koyar, aynı taşa tıklamak kaldırır.',
    white: 'Beyaz diz: her tıklama beyaz taş koyar, sıra değişmez. Sağ tık siyah koyar, aynı taşa tıklamak kaldırır.',
    erase: 'Sil: tıkladığın taşı kaldırır.',
    triangle: `Üçgen: tıkla koy, yeniden tıkla kaldır.${markTail}`,
    square: `Kare: tıkla koy, yeniden tıkla kaldır.${markTail}`,
    circle: `Daire: tıkla koy, yeniden tıkla kaldır.${markTail}`,
    cross: `Çarpı: tıkla koy, yeniden tıkla kaldır.${markTail}`,
    letter: `Harf: her tıklama sıradaki harfi yazar (A, B, C…). Harfe tıklamak siler.${markTail}`,
    number: `Sayı: her tıklama sıradaki sayıyı yazar (1, 2, 3…). Sayıya tıklamak siler.${markTail}`,
    arrow: 'Ok: önce başlangıç, sonra bitiş noktasına tıkla. Aynı oku yeniden çizmek siler. Esc vazgeçer.',
    line: 'Çizgi: iki noktaya tıkla. Aynı çizgiyi yeniden çizmek siler. Esc vazgeçer.',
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
  if (player.active) return;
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
  else if (state.mode === 'setup') ghost = { color: state.tool, replace: true };
  else if (SHAPE_TOOLS.has(state.tool)) ghost = { mark: state.tool };
  else if (LINE_TOOLS.has(state.tool)) ghost = { line: state.tool };
  else ghost = { label: tree.nextLabel(node, state.tool) };

  board.render({
    board: s.board,
    lastMove: s.lastMove,
    markers: tree.markersOf(node),
    numbers: state.numbers ? s.numbers : null,
    variations: state.mode === 'mark' ? [] : variations,
    ghost,
    pending: state.pending,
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

  // Yorum ve konum adı (yazılırken üzerine yazma)
  const { name, comment } = tree.textOf(node);
  const nameEl = $('tb-node-name');
  const commentEl = $('tb-comment-text');
  for (const [el, value] of [[nameEl, name], [commentEl, comment]]) {
    if (document.activeElement !== el || el.tbNode !== node) el.value = value;
    el.tbNode = node;
  }
  $('tb-clear-marks').disabled = !tree.hasMarks(node);

  // Düğmeler
  $('tb-prev').disabled = !node.parent;
  $('tb-first').disabled = !node.parent;
  $('tb-next').disabled = !node.children.length;
  $('tb-last').disabled = !node.children.length;
  $('tb-delete').disabled = !node.parent;
  $('tb-promote').disabled = !node.parent || isMainLine(node);
  $('tb-pass').disabled = state.mode !== 'play';

  renderLesson(node);

  treeView.setCurrent(node);
  // Konum da kaydedilsin ki sayfa yenilenince aynı hamleye dönülsün.
  if (state.ready) scheduleAutosave();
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

// Yorum ve konum adı: yazdıkça düğüme işlenir.
for (const [id, field] of [['tb-node-name', 'name'], ['tb-comment-text', 'comment']]) {
  $(id).addEventListener('input', e => {
    const node = e.target.tbNode ?? state.current;
    state.tree.setText(node, { [field]: e.target.value });
    state.dirty = true;
    treeView.updateFlags(node);
    scheduleAutosave();
  });
}

$('tb-clear-marks').addEventListener('click', () => {
  state.tree.clearMarks(state.current);
  state.pending = null;
  edited(state.current, false);
});

// Oyun bilgisi
const INFO_FIELDS = ['title', 'black', 'blackRank', 'white', 'whiteRank', 'komi', 'result', 'date', 'event', 'summary'];
$('tb-info-open').addEventListener('click', () => {
  const info = state.tree.info();
  const form = $('tb-info-dialog').querySelector('form');
  for (const f of INFO_FIELDS) form.elements[f].value = info[f] ?? '';
  $('tb-info-dialog').showModal();
});
$('tb-info-dialog').addEventListener('close', () => {
  if ($('tb-info-dialog').returnValue !== 'ok') return;
  const form = $('tb-info-dialog').querySelector('form');
  const fields = {};
  for (const f of INFO_FIELDS) fields[f] = form.elements[f].value;
  state.tree.setInfo(fields);
  renderInfo();
  edited(state.current, false);
});

// ── Ders Defteri ──────────────────────────────────────────────────

const LETTER_COLOR = { black: 'Siyah', white: 'Beyaz' };

function renderLesson(node) {
  const tree = state.tree;
  const type = stepTypeOf(node);
  const select = $('tb-step-type');
  select.value = type ?? '';
  $('tb-step-hint').textContent = type ? STEP_HINTS[type] : 'Bu konumu derse eklemek için bir adım türü seç. Adımlar ana yol sırasıyla oynatılır.';

  // Soru cevapları
  const answersWrap = $('tb-answers');
  const list = $('tb-answer-list');
  list.replaceChildren();
  answersWrap.hidden = type !== 'soru';
  if (type === 'soru') {
    const answers = answersOf(tree, node);
    if (!answers.length) {
      const li = document.createElement('li');
      li.className = 'tb-answer-empty';
      li.textContent = 'Henüz cevap yok. Sırayla aracıyla bu konumdan doğru hamleyi oyna, sonra buraya dön; yanlış cevapları da ayrı dal olarak oynayabilirsin.';
      list.appendChild(li);
    }
    for (const a of answers) list.appendChild(answerRow(a));
  }

  // Adım listesi
  const steps = lessonSteps(tree);
  const ol = $('tb-steps');
  ol.replaceChildren();
  ol.hidden = !steps.length;
  steps.forEach((s, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tb-step-card${s === node ? ' is-current' : ''}`;
    b.dataset.type = stepTypeOf(s);
    const num = document.createElement('span');
    num.className = 'tb-step-num';
    num.textContent = String(i + 1);
    const label = document.createElement('span');
    label.className = 'tb-step-label';
    label.textContent = tree.textOf(s).name || STEP_LABELS[stepTypeOf(s)];
    const kind = document.createElement('span');
    kind.className = 'tb-step-kind';
    kind.textContent = STEP_LABELS[stepTypeOf(s)];
    b.append(num, label, kind);
    b.addEventListener('click', () => { stopAutoplay(); goTo(s); });
    li.appendChild(b);
    ol.appendChild(li);
  });

  // Sorunlar
  const issues = lessonIssues(tree);
  const ul = $('tb-issues');
  ul.replaceChildren();
  ul.hidden = !issues.length;
  for (const is of issues) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tb-issue';
    b.textContent = is.text;
    b.addEventListener('click', () => goTo(is.node));
    li.appendChild(b);
    ul.appendChild(li);
  }
  $('tb-lesson-try').disabled = !steps.length;
}

function answerRow(a) {
  const li = document.createElement('li');
  li.className = `tb-answer is-${a.verdict}`;
  const head = document.createElement('div');
  head.className = 'tb-answer-head';
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'tb-answer-move';
  const dot = document.createElement('span');
  dot.className = `tb-dot tb-dot--${a.move.color}`;
  go.append(dot, `${LETTER_COLOR[a.move.color]} ${a.move.pass ? 'pas' : coordLabel(a.move.x, a.move.y, state.tree.size)}`);
  go.title = 'Bu cevaba git';
  go.addEventListener('click', () => goTo(a.node));
  const seg = document.createElement('div');
  seg.className = 'tb-seg tb-verdict';
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', 'Cevap değerlendirmesi');
  for (const [v, text] of [['correct', 'Doğru'], ['wrong', 'Yanlış']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.verdict = v;
    b.setAttribute('aria-checked', String(a.verdict === v));
    b.textContent = text;
    b.addEventListener('click', () => {
      setVerdict(a.node, v);
      edited(state.current);
    });
    seg.appendChild(b);
  }
  head.append(go, seg);
  if (!a.marked) {
    const auto = document.createElement('span');
    auto.className = 'tb-answer-auto';
    auto.textContent = 'varsayılan';
    auto.title = 'Henüz işaretlenmedi; ilk cevap doğru sayılıyor.';
    head.appendChild(auto);
  }
  const fb = document.createElement('input');
  fb.type = 'text';
  fb.className = 'tb-answer-feedback';
  fb.maxLength = 300;
  fb.value = a.feedback;
  fb.placeholder = a.verdict === 'correct' ? 'Doğru cevapta gösterilecek mesaj (ör. Aferin!)' : 'Yanlış cevapta gösterilecek mesaj';
  fb.setAttribute('aria-label', 'Geri bildirim');
  fb.addEventListener('input', () => {
    state.tree.setText(a.node, { comment: fb.value });
    state.dirty = true;
    treeView.updateFlags(a.node);
    scheduleAutosave();
  });
  li.append(head, fb);
  if (a.verdict === 'wrong' && !a.node.children.length) {
    const tip = document.createElement('p');
    tip.className = 'tb-answer-tip';
    tip.textContent = 'İstersen bu cevaba gidip rakibin cezalandıran hamlesini oyna; öğrenciye otomatik gösterilir.';
    li.appendChild(tip);
  }
  return li;
}

$('tb-step-type').addEventListener('change', e => {
  setStepType(state.current, e.target.value || null);
  edited(state.current);
});

function enterLesson(fromNode) {
  stopAutoplay();
  state.pending = null;
  const steps = lessonSteps(state.tree);
  const from = steps.includes(fromNode) ? fromNode : steps[0];
  if (!player.start(state.tree, from)) {
    message('Bu dosyada ders adımı yok. Önce bir konumu "Ders adımı" bölümünden adım yap.', 'warning');
    return false;
  }
  $('tb-drop').classList.add('is-lesson');
  document.body.classList.add('is-lesson');
  $('tb-panel').hidden = true;
  return true;
}

function exitLesson() {
  $('tb-drop').classList.remove('is-lesson');
  document.body.classList.remove('is-lesson');
  $('tb-panel').hidden = false;
  if (new URLSearchParams(location.search).get('mod') === 'ders') {
    const url = new URL(location.href);
    url.searchParams.delete('mod');
    history.replaceState(null, '', url);
  }
  render();
}

$('tb-lesson-try').addEventListener('click', () => {
  const steps = lessonSteps(state.tree);
  // Bulunduğun konum bir adımsa ya da bir adımın içindeyse oradan başla.
  let from = null;
  for (let n = state.current; n && !from; n = n.parent) if (steps.includes(n)) from = n;
  enterLesson(from);
});

// Kütüphane
function buildLibrary() {
  const list = $('tb-library-list');
  list.replaceChildren();
  for (const group of LIBRARY) {
    const h = document.createElement('h3');
    h.textContent = group.group;
    list.appendChild(h);
    const ul = document.createElement('ul');
    for (const item of group.items) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tb-library-item';
      const title = document.createElement('span');
      title.textContent = item.title;
      const size = document.createElement('span');
      size.className = 'tb-library-size';
      size.textContent = `${item.size}×${item.size}`;
      b.append(title, size);
      b.addEventListener('click', async () => {
        $('tb-library').close();
        await loadFromPath(item.path, `${item.title}.sgf`);
      });
      li.appendChild(b);
      ul.appendChild(li);
    }
    list.appendChild(ul);
  }
}
$('tb-library-open').addEventListener('click', () => { buildLibrary(); $('tb-library').showModal(); });

document.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select, dialog') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (player.active) { if (player.keydown(e)) e.preventDefault(); return; }
  const map = {
    ArrowLeft: back, ArrowRight: forward, Home: toStart, End: toEnd,
    ArrowUp: () => sibling(-1), ArrowDown: () => sibling(1),
  };
  if (e.key === 'Escape' && state.pending) {
    state.pending = null;
    render();
    return;
  }
  const toolKeys = {
    1: 'play', 2: 'black', 3: 'white', 4: 'erase',
    5: 'triangle', 6: 'square', 7: 'circle', 8: 'cross', 9: 'letter', 0: 'number',
  };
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
  // Çalışma tarayıcıya kaydedildiyse uyarmaya gerek yok; kaydedilemediyse uyar.
  if (state.ready && state.dirty) autosave();
  if (!state.dirty || state.autosaveOk) return;
  e.preventDefault();
  e.returnValue = '';
});

// ── Başlangıç ─────────────────────────────────────────────────────

async function start() {
  setGames([GameTree.empty(19)]);
  setTool('play');
  const hasQuery = new URLSearchParams(location.search).has('sgf');
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) ?? 'null'); } catch { saved = null; }

  if (hasQuery) {
    // Bağlantıyla gelen dosya, indirilmemiş son çalışmanın üzerine yazmasın.
    if (saved?.dirty && !window.confirm('Tarayıcıda SGF olarak indirmediğin bir çalışma var. Bağlantıdaki dosya açılırsa o çalışma silinecek. Devam edilsin mi?')) {
      restoreAutosave();
    } else {
      await loadFromQuery();
    }
  } else if (!restoreAutosave()) {
    message('19×19 boş tahta. Boyut seçip "Yeni tahta" de, ya da bir SGF aç, yapıştır, sürükleyip bırak ya da Kütüphane\'den seç.');
  }
  state.ready = true;
  // tahta.html?mod=ders&sgf=… dersi doğrudan öğrenci modunda açar.
  if (new URLSearchParams(location.search).get('mod') === 'ders' && lessonSteps(state.tree).length) enterLesson(null);
}

start();
