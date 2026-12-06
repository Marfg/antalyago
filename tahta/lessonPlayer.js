/**
 * tahta/lessonPlayer.js — Ders Defteri öğrenci modu.
 *
 * Ana yoldaki adımları sırayla oynatır:
 *   Anlatım → konum + işaretler + metin
 *   İzlet   → sonraki adıma kadar hamleler sırayla oynar
 *   Soru    → öğrenci doğru hamleyi bulur (TE doğru, BM yanlış + cezalandırma)
 *   Serbest → ağaca dokunmayan karalama tahtasında serbest oyun
 */

import {
  lessonSteps, stepTypeOf, watchSequence, judge, answersOf, ScratchBoard, STEP_LABELS,
} from '../core/lesson.js?v=2026-12-07.k3';

const RULE_TR = {
  OCCUPIED: 'Bu nokta dolu.',
  KO: 'Ko: bu taşı hemen geri alamazsın.',
  SUICIDE: 'İntihar hamlesi: taşın hiç nefesi kalmaz.',
  OUT_OF_BOUNDS: 'Tahta dışında.',
};
const NO_MARKS = { points: [], labels: [], lines: [], dimmed: [] };

export function createLessonPlayer({ board, els, onExit }) {
  const p = {
    active: false,
    tree: null,
    steps: [],
    index: 0,
    view: null,          // { node } ya da { scratch }
    phase: 'idle',       // idle | watching | solved | wrong | done
    timers: [],
    solved: new Set(),   // çözülen soru adımları (geri dönünce Devam açık kalsın)
  };

  function clearTimers() {
    for (const t of p.timers) clearTimeout(t);
    p.timers = [];
  }

  function later(ms, fn) {
    p.timers.push(setTimeout(fn, ms));
  }

  function feedback(text, tone = '') {
    els.feedback.textContent = text;
    els.feedback.className = `status-message tb-player-feedback${tone ? ` is-${tone}` : ''}`;
    els.feedback.hidden = !text;
  }

  function drawNode(node, { interactive = false } = {}) {
    const s = p.tree.stateAt(node);
    board.render({
      board: s.board,
      lastMove: s.lastMove,
      markers: p.tree.markersOf(node),
      numbers: null,
      variations: [],
      ghost: interactive ? { color: s.nextColor } : null,
      pending: null,
    });
  }

  function drawScratch() {
    const sc = p.view.scratch;
    board.render({
      board: sc.board, lastMove: sc.lastMove, markers: NO_MARKS, numbers: null, variations: [], ghost: { color: sc.nextColor }, pending: null,
    });
  }

  function step() {
    return p.steps[p.index];
  }

  function setButtons() {
    const type = stepTypeOf(step());
    const done = p.phase === 'done';
    els.prev.disabled = done ? false : p.index === 0;
    els.retry.hidden = done || !(type === 'izlet' || type === 'serbest' || (type === 'soru' && p.phase === 'wrong'));
    els.retry.textContent = type === 'izlet' ? 'Tekrar izle' : type === 'serbest' ? 'Baştan' : 'Tekrar dene';
    els.hintBtn.hidden = done || type !== 'soru' || p.phase === 'solved';
    const locked = type === 'soru' && !p.solved.has(step()) && !done;
    els.next.disabled = locked;
    els.next.textContent = done ? 'Baştan başla' : p.index === p.steps.length - 1 ? 'Dersi bitir' : 'Devam →';
  }

  function show(index) {
    clearTimers();
    p.index = index;
    p.phase = 'idle';
    const node = step();
    const type = stepTypeOf(node);
    const { name, comment } = p.tree.textOf(node);
    els.kicker.textContent = `Adım ${index + 1} / ${p.steps.length} · ${STEP_LABELS[type]}`;
    els.title.textContent = name || STEP_LABELS[type];
    els.text.textContent = comment;
    els.text.hidden = !comment;
    feedback('');
    els.progress.style.setProperty('--tb-progress', `${((index + 1) / p.steps.length) * 100}%`);
    p.view = { node };

    if (type === 'soru') {
      const color = p.tree.stateAt(node).nextColor === 'black' ? 'Siyah' : 'Beyaz';
      drawNode(node, { interactive: true });
      if (p.solved.has(node)) feedback('Bu soruyu çözdün. Devam edebilirsin.', 'success');
      else feedback(`${color} oynar. Doğru hamleyi tahtada bul.`);
    } else if (type === 'serbest') {
      const s = p.tree.stateAt(node);
      p.view = { node, scratch: new ScratchBoard(s.board, s.nextColor) };
      drawScratch();
      feedback(`Serbest oyun: ${s.nextColor === 'black' ? 'siyah' : 'beyaz'} başlar. İstediğin gibi dene, Devam ile geç.`);
    } else if (type === 'izlet') {
      drawNode(node);
      watch();
    } else {
      drawNode(node);
    }
    setButtons();
  }

  function watch() {
    clearTimers();
    const node = step();
    const seq = watchSequence(node);
    p.phase = 'watching';
    drawNode(node);
    feedback(seq.length ? 'İzle…' : '');
    seq.forEach((n, i) => later(900 * (i + 1), () => {
      p.view = { node: n };
      drawNode(n);
      const c = p.tree.textOf(n).comment;
      feedback(c || 'İzle…');
      if (i === seq.length - 1) {
        p.phase = 'idle';
        if (!c) feedback('');
        setButtons();
      }
    }));
    setButtons();
  }

  function finish() {
    clearTimers();
    p.phase = 'done';
    els.kicker.textContent = 'Ders bitti';
    els.title.textContent = 'Tebrikler!';
    const q = p.steps.filter(s => stepTypeOf(s) === 'soru').length;
    els.text.textContent = q ? `${p.steps.length} adımı ve ${q} soruyu tamamladın.` : `${p.steps.length} adımı tamamladın.`;
    els.text.hidden = false;
    feedback('');
    els.progress.style.setProperty('--tb-progress', '100%');
    setButtons();
  }

  function onPoint(x, y) {
    if (!p.active || p.phase === 'done') return;
    const node = step();
    const type = stepTypeOf(node);
    if (type === 'serbest') {
      const res = p.view.scratch.play(x, y);
      if (!res.ok) feedback(RULE_TR[res.reason] ?? res.reason, 'warning');
      else feedback('');
      drawScratch();
      return;
    }
    if (type !== 'soru' || p.phase === 'wrong' || p.phase === 'solved') return;
    const r = judge(p.tree, node, x, y);
    if (r.verdict === 'illegal') {
      feedback(RULE_TR[r.reason] ?? r.reason, 'warning');
      return;
    }
    if (r.verdict === 'correct') {
      p.phase = 'solved';
      p.solved.add(node);
      p.view = { node: r.answer.node };
      drawNode(r.answer.node);
      feedback(r.answer.feedback || 'Doğru!', 'success');
      setButtons();
      return;
    }
    // Yanlış
    p.phase = 'wrong';
    if (r.answer) {
      drawNode(r.answer.node);
      feedback(r.answer.feedback || 'Bu hamle değil.', 'danger');
      const reply = r.answer.node.children[0];
      if (reply) later(800, () => { drawNode(reply); const c = p.tree.textOf(reply).comment; if (c) feedback(c, 'danger'); });
    } else {
      feedback('Bu hamle değil. Tekrar dene.', 'danger');
      later(1400, () => { if (p.phase === 'wrong') retry(); });
    }
    setButtons();
  }

  function retry() {
    const type = stepTypeOf(step());
    if (type === 'izlet') { watch(); return; }
    if (type === 'serbest') { p.view.scratch.reset(); drawScratch(); feedback(''); return; }
    show(p.index);
  }

  function hint() {
    const correct = answersOf(p.tree, step()).find(a => a.verdict === 'correct');
    if (!correct || correct.move.pass) { feedback('Bu sorunun cevabı tanımlanmamış.', 'warning'); return; }
    const s = p.tree.stateAt(step());
    board.render({
      board: s.board, lastMove: s.lastMove, markers: p.tree.markersOf(step()), numbers: null,
      variations: [{ x: correct.move.x, y: correct.move.y, color: correct.move.color, label: '?' }],
      ghost: { color: s.nextColor }, pending: null,
    });
    feedback('İpucu: soru işaretli noktaya bak.');
  }

  els.prev.addEventListener('click', () => { if (p.phase === 'done') show(p.steps.length - 1); else if (p.index > 0) show(p.index - 1); });
  els.next.addEventListener('click', () => {
    if (p.phase === 'done') { p.solved.clear(); show(0); return; }
    if (p.index < p.steps.length - 1) show(p.index + 1); else finish();
  });
  els.retry.addEventListener('click', retry);
  els.hintBtn.addEventListener('click', hint);
  els.exit.addEventListener('click', () => { stop(); onExit(); });

  /** @returns {boolean} ders başladı mı (adım yoksa false) */
  function start(tree, fromNode) {
    const steps = lessonSteps(tree);
    if (!steps.length) return false;
    p.tree = tree;
    p.steps = steps;
    p.solved = new Set();
    p.active = true;
    els.root.hidden = false;
    const i = Math.max(0, steps.indexOf(fromNode));
    show(i);
    return true;
  }

  function stop() {
    clearTimers();
    p.active = false;
    els.root.hidden = true;
  }

  return {
    get active() { return p.active; },
    start, stop, onPoint,
    keydown(e) {
      if (!p.active) return false;
      if (e.key === 'ArrowRight' && !els.next.disabled) { els.next.click(); return true; }
      if (e.key === 'ArrowLeft' && !els.prev.disabled) { els.prev.click(); return true; }
      if (e.key === 'Escape') { els.exit.click(); return true; }
      return false;
    },
  };
}
