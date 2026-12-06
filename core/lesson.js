/**
 * core/lesson.js — SGF içinde adım adım ders (Ders Defteri, Kademe 3).
 *
 * Ders, sıradan bir SGF oyun ağacıdır; ek bilgi standart dışı tek bir
 * özellikle taşınır, gerisi standart SGF'dir. Başka programlar dersi normal
 * bir oyun kaydı gibi açar.
 *
 *   AGST[anlatim|izlet|soru|serbest]  düğüm bir ders adımıdır (AntalyaGo)
 *   N[...]                            adım başlığı
 *   C[...]                            adım metni / cevap geri bildirimi
 *   TE[1]                             (soru cevabı) doğru hamle
 *   BM[1]                             (soru cevabı) yanlış hamle
 *
 * Adım sırası ana yoldur (her dallanmada ilk çocuk). Sorunun doğru cevabı
 * ana yola alınır; yanlış cevaplar yan dalda kalır ve isteğe bağlı olarak
 * rakibin cezalandıran cevabını (cevabın ilk çocuğu) içerir.
 */

import { applyMove, isValidMove } from './ruleEngine.js?v=2026-11-05.robot';

export const STEP_TYPES = Object.freeze(['anlatim', 'izlet', 'soru', 'serbest']);
export const STEP_LABELS = Object.freeze({ anlatim: 'Anlatım', izlet: 'İzlet', soru: 'Soru', serbest: 'Serbest' });
export const STEP_HINTS = Object.freeze({
  anlatim: 'Öğrenci bu konumu, işaretleri ve metni görür; Devam ile geçer.',
  izlet: 'Bu konumdan sonraki hamleler (bir sonraki adıma kadar) öğrenciye sırayla oynatılır.',
  soru: 'Öğrenci doğru hamleyi bulmalı. Cevapları bu konumdan Sırayla aracıyla oyna, sonra aşağıda Doğru / Yanlış işaretle.',
  serbest: 'Öğrenci bu konumdan serbestçe oynar (kurallar geçerli); Devam ile sonraki adıma geçer.',
});

const KEY = 'AGST';

export function stepTypeOf(node) {
  const v = node?.props?.[KEY]?.[0];
  return STEP_TYPES.includes(v) ? v : null;
}

/** Düğümü ders adımı yapar ya da (type=null) adım olmaktan çıkarır. */
export function setStepType(node, type) {
  if (type && !STEP_TYPES.includes(type)) throw new Error(`Bilinmeyen adım türü: ${type}`);
  if (type) node.props[KEY] = [type];
  else delete node.props[KEY];
}

export function isOnMainLine(node) {
  for (let n = node; n.parent; n = n.parent) if (n.parent.children[0] !== n) return false;
  return true;
}

/** Ana yoldaki adımlar, sırayla. */
export function lessonSteps(tree) {
  const steps = [];
  for (let n = tree.root; n; n = n.children[0]) if (stepTypeOf(n)) steps.push(n);
  return steps;
}

/** Ana yol dışında kalmış adımlar (uyarı için). */
export function offMainSteps(tree) {
  const out = [];
  const stack = [tree.root];
  while (stack.length) {
    const n = stack.pop();
    if (stepTypeOf(n) && !isOnMainLine(n)) out.push(n);
    for (const c of n.children) stack.push(c);
  }
  return out;
}

/** node'dan sonra ana yol üzerinde gelen ilk adım (node hariç). */
export function nextStepAfter(node) {
  for (let n = node.children[0]; n; n = n.children[0]) if (stepTypeOf(n)) return n;
  return null;
}

/** from'dan to'ya giden düğümler (from hariç, to dahil); to from'un torunu olmalı. */
export function pathBetween(from, to) {
  const path = [];
  for (let n = to; n && n !== from; n = n.parent) path.push(n);
  return path.reverse();
}

/** İzlet adımında oynatılacak düğümler: adımdan sonraki ana yol, sonraki adıma kadar. */
export function watchSequence(step) {
  const seq = [];
  for (let n = step.children[0]; n && !stepTypeOf(n); n = n.children[0]) seq.push(n);
  return seq;
}

function verdictOf(node) {
  if (node.props.TE) return 'correct';
  if (node.props.BM) return 'wrong';
  return null;
}

/**
 * Soru adımının cevapları (hamle içeren çocuklar).
 * Hiç işaretlenmemişse ilk çocuk doğru sayılır (öğretmen önce doğruyu oynar).
 * @returns {{node:object, move:object, verdict:'correct'|'wrong', marked:boolean, feedback:string}[]}
 */
export function answersOf(tree, step) {
  const kids = step.children.filter(c => tree.moveAt(c));
  const anyMarked = kids.some(c => verdictOf(c));
  return kids.map((c, i) => {
    const v = verdictOf(c);
    const verdict = v ?? (anyMarked ? 'wrong' : i === 0 ? 'correct' : 'wrong');
    return { node: c, move: tree.moveAt(c), verdict, marked: Boolean(v), feedback: c.props.C?.join('\n') ?? '' };
  });
}

/**
 * Cevabı doğru/yanlış işaretler. Doğru cevap ana yola (ilk sıraya) alınır;
 * ana yolda zaten doğru işaretli bir cevap varsa (dersin devamı onda) yerinde
 * kalır: birden fazla doğru cevap olabilir.
 */
export function setVerdict(answer, verdict) {
  delete answer.props.TE;
  delete answer.props.BM;
  if (verdict === 'correct') answer.props.TE = ['1'];
  else if (verdict === 'wrong') answer.props.BM = ['1'];
  const parent = answer.parent;
  const first = parent?.children[0];
  if (verdict === 'correct' && parent && first !== answer && !first.props.TE) {
    parent.children.splice(parent.children.indexOf(answer), 1);
    parent.children.unshift(answer);
  }
}

/**
 * Öğrencinin soru adımındaki hamlesini değerlendirir.
 * @returns {{verdict:'correct'|'wrong'|'illegal', answer?:object, reason?:string}}
 */
export function judge(tree, step, x, y) {
  const state = tree.stateAt(step);
  const color = state.nextColor;
  const check = isValidMove(state.board, x, y, color);
  if (!check.valid) return { verdict: 'illegal', reason: check.reason };
  const answer = answersOf(tree, step).find(a => !a.move.pass && a.move.x === x && a.move.y === y && a.move.color === color);
  if (!answer) return { verdict: 'wrong' };
  return { verdict: answer.verdict, answer };
}

/** Serbest adım için ağaca dokunmayan karalama tahtası. */
export class ScratchBoard {
  constructor(board, nextColor) {
    this.start = { board: board.clone(), nextColor };
    this.reset();
  }

  reset() {
    this.board = this.start.board.clone();
    this.board.koPoint = this.start.board.koPoint ? { ...this.start.board.koPoint } : null;
    this.nextColor = this.start.nextColor;
    this.lastMove = null;
    this.numbers = new Map();
    this.moveNumber = 0;
  }

  /** @returns {{ok:boolean, reason?:string, captured?:object[]}} */
  play(x, y) {
    const color = this.nextColor;
    const check = isValidMove(this.board, x, y, color);
    if (!check.valid) return { ok: false, reason: check.reason };
    const res = applyMove(this.board, x, y, color);
    this.board = res.newState;
    for (const c of res.captured) this.numbers.delete(`${c.x},${c.y}`);
    this.moveNumber++;
    this.numbers.set(`${x},${y}`, this.moveNumber);
    this.lastMove = { color, x, y };
    this.nextColor = color === 'black' ? 'white' : 'black';
    return { ok: true, captured: res.captured };
  }
}

/** Ders sorunları (editörde uyarı olarak gösterilir). */
export function lessonIssues(tree) {
  const issues = [];
  const steps = lessonSteps(tree);
  for (const [i, s] of steps.entries()) {
    const label = `${i + 1}. adım`;
    if (stepTypeOf(s) === 'soru') {
      const answers = answersOf(tree, s);
      if (!answers.length) issues.push({ node: s, text: `${label} (Soru): henüz cevap yok. Bu konumdan doğru hamleyi oyna.` });
      else if (!answers.some(a => a.verdict === 'correct')) issues.push({ node: s, text: `${label} (Soru): doğru cevap işaretlenmemiş.` });
    }
    if (stepTypeOf(s) === 'izlet' && !watchSequence(s).length) {
      issues.push({ node: s, text: `${label} (İzlet): oynatılacak hamle yok. Bu konumdan sonra hamleleri oyna.` });
    }
  }
  for (const s of offMainSteps(tree)) {
    issues.push({ node: s, text: `Ana yolda olmayan bir adım var (${STEP_LABELS[stepTypeOf(s)]}); öğrenci bu adımı görmez. "Ana yol yap" ile düzelt.` });
  }
  return issues;
}

