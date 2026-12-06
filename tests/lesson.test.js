/**
 * tests/lesson.test.js — SGF içinde adım adım ders modeli (core/lesson.js).
 * Çalıştır: node tests/lesson.test.js
 */

import { readFileSync } from 'node:fs';
import { parseSGF } from '../core/sgf.js';
import { GameTree } from '../core/gameTree.js';
import {
  stepTypeOf, setStepType, lessonSteps, offMainSteps, nextStepAfter, watchSequence, pathBetween,
  answersOf, setVerdict, judge, ScratchBoard, lessonIssues, STEP_TYPES,
} from '../core/lesson.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'eşit değil'}: beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)}`); }

// Küçük bir ders: anlatım (kök) → izlet (2 hamle) → soru (doğru/yanlış) → serbest
const SGF = `(;GM[1]FF[4]SZ[9]AGST[anlatim]N[Giriş]C[Merkezdeki taşa bak.]AB[ee]
;W[gc]AGST[izlet]N[İzle]
;B[cg]
;W[gg]AGST[soru]N[Soru]C[Siyah nereye oynamalı?]
(;B[cc]TE[1]C[Doğru! Köşeyi aldın.];W[dd]AGST[serbest]N[Serbest])
(;B[dc]BM[1]C[Bu hamle zayıf.];W[cc]))`;

function lesson() {
  return new GameTree(parseSGF(SGF)[0]);
}

console.log('\n▶ Ders adımları');

test('adım türleri ve sırası', () => {
  const g = lesson();
  const steps = lessonSteps(g);
  eq(steps.map(stepTypeOf).join(), 'anlatim,izlet,soru,serbest');
  eq(steps[0], g.root);
  eq(STEP_TYPES.length, 4);
});

test('adım türü ata / kaldır, geçersiz tür reddedilir', () => {
  const g = GameTree.empty(9);
  setStepType(g.root, 'soru');
  eq(g.root.props.AGST[0], 'soru');
  setStepType(g.root, null);
  eq(g.root.props.AGST, undefined);
  let err = null;
  try { setStepType(g.root, 'quiz'); } catch (e) { err = e; }
  assert(err);
});

test('AGST SGF gidiş-dönüşte korunur', () => {
  const g = lesson();
  const back = new GameTree(parseSGF(g.toSGF())[0]);
  eq(lessonSteps(back).map(stepTypeOf).join(), 'anlatim,izlet,soru,serbest');
});

test('izlet dizisi sonraki adımda durur', () => {
  const g = lesson();
  const [, izlet, soru] = lessonSteps(g);
  const seq = watchSequence(izlet);
  eq(seq.length, 1, 'izlet adımından sonra yalnızca B[cg]');
  eq(seq[0].props.B[0], 'cg');
  eq(nextStepAfter(izlet), soru);
  eq(pathBetween(izlet, soru).length, 2);
});

console.log('\n▶ Soru');

test('cevaplar: işaretli doğru ve yanlış, geri bildirim', () => {
  const g = lesson();
  const soru = lessonSteps(g)[2];
  const answers = answersOf(g, soru);
  eq(answers.length, 2);
  eq(answers[0].verdict, 'correct');
  eq(answers[0].feedback, 'Doğru! Köşeyi aldın.');
  eq(answers[1].verdict, 'wrong');
  eq(answers[1].marked, true);
});

test('hiç işaret yoksa ilk cevap doğru sayılır', () => {
  const g = GameTree.empty(9);
  setStepType(g.root, 'soru');
  const a = g.play(g.root, 2, 2).node;
  g.play(g.root, 6, 6);
  const answers = answersOf(g, g.root);
  eq(answers[0].node, a);
  eq(answers[0].verdict, 'correct');
  eq(answers[0].marked, false);
  eq(answers[1].verdict, 'wrong');
});

test('doğru işaretlenen cevap ana yola alınır', () => {
  const g = GameTree.empty(9);
  setStepType(g.root, 'soru');
  const a = g.play(g.root, 2, 2).node;
  const b = g.play(g.root, 6, 6).node;
  setVerdict(b, 'correct');
  eq(g.root.children[0], b);
  eq(b.props.TE[0], '1');
  setVerdict(a, 'wrong');
  eq(a.props.BM[0], '1');
  setVerdict(a, null);
  eq(a.props.BM, undefined);
  eq(answersOf(g, g.root).find(x => x.node === a).verdict, 'wrong', 'başka işaret varken işaretsiz cevap yanlış');
  setVerdict(a, 'correct');
  eq(g.root.children[0], b, 'ana yolda doğru cevap varken ikinci doğru cevap yerinde kalır');
  eq(judge(g, g.root, 2, 2).verdict, 'correct', 'iki doğru cevap da kabul edilir');
});

test('judge: doğru, yanlış, listede olmayan ve kural dışı hamle', () => {
  const g = lesson();
  const soru = lessonSteps(g)[2];
  eq(judge(g, soru, 2, 2).verdict, 'correct');
  const wrong = judge(g, soru, 3, 2);
  eq(wrong.verdict, 'wrong');
  eq(wrong.answer.feedback, 'Bu hamle zayıf.');
  eq(judge(g, soru, 0, 0).verdict, 'wrong', 'listede olmayan hamle');
  eq(judge(g, soru, 4, 4).verdict, 'illegal', 'dolu nokta');
});

test('doğru cevaptan sonraki adım bulunur', () => {
  const g = lesson();
  const soru = lessonSteps(g)[2];
  const correct = answersOf(g, soru)[0].node;
  eq(stepTypeOf(nextStepAfter(correct)), 'serbest');
});

console.log('\n▶ Serbest ve denetim');

test('karalama tahtası ağaca dokunmaz, sıfırlanır', () => {
  const g = lesson();
  const serbest = lessonSteps(g)[3];
  const s = g.stateAt(serbest);
  const scratch = new ScratchBoard(s.board, s.nextColor);
  const before = JSON.stringify(serbest.children.length);
  assert(scratch.play(4, 6).ok);
  eq(scratch.board.colorAt(4, 6), 'black');
  eq(scratch.play(4, 6).reason, 'OCCUPIED');
  eq(g.stateAt(serbest).board.colorAt(4, 6), null, 'ağaçtaki konum değişmedi');
  eq(JSON.stringify(serbest.children.length), before);
  scratch.reset();
  eq(scratch.board.colorAt(4, 6), null);
  eq(scratch.nextColor, s.nextColor);
});

test('sorunlar: cevapsız soru, hamlesiz izlet, ana yol dışı adım', () => {
  const g = GameTree.empty(9);
  setStepType(g.root, 'soru');
  let issues = lessonIssues(g);
  assert(issues.some(i => i.text.includes('henüz cevap yok')));
  const a = g.play(g.root, 2, 2).node;
  setStepType(a, 'izlet');
  issues = lessonIssues(g);
  assert(issues.some(i => i.text.includes('oynatılacak hamle yok')));
  const b = g.play(g.root, 6, 6).node;
  setStepType(b, 'anlatim');
  eq(offMainSteps(g)[0], b);
  assert(lessonIssues(g).some(i => i.text.includes('Ana yolda olmayan')));
  eq(lessonIssues(lesson()).length, 0, 'örnek derste sorun yok');
});

test('örnek ders dosyası: sorunsuz, sorular doğru cevapla çözülür', () => {
  const text = readFileSync(new URL('../tahta/dersler/atari-ve-tas-alma.sgf', import.meta.url), 'utf8');
  const g = new GameTree(parseSGF(text)[0]);
  const steps = lessonSteps(g);
  eq(steps.map(stepTypeOf).join(), 'anlatim,soru,izlet,soru,serbest');
  eq(lessonIssues(g).length, 0);
  // Her hamle kurala uygun: oynanan taş tahtada kalır (intihar yok).
  const stack = [g.root];
  while (stack.length) {
    const n = stack.pop();
    const m = g.moveAt(n);
    if (m && !m.pass) eq(g.stateAt(n).board.colorAt(m.x, m.y), m.color, `kural dışı hamle ${JSON.stringify(m)}`);
    stack.push(...n.children);
  }
  eq(judge(g, steps[1], 4, 5).verdict, 'correct');
  eq(judge(g, steps[1], 5, 5).verdict, 'wrong');
  eq(judge(g, steps[3], 2, 1).verdict, 'correct');
  eq(g.stateAt(answersOf(g, steps[3])[0].node).board.colorAt(2, 2), null, 'köşedeki beyaz taş alındı');
  eq(g.stateAt(answersOf(g, steps[1])[0].node).board.colorAt(4, 4), null, 'merkezdeki beyaz taş alındı');
});

console.log(`\n${passed} geçti, ${failed} başarısız`);
if (failed) process.exit(1);
