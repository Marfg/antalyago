/**
 * tests/sgf.test.js — kayıpsız SGF okuyucu/yazıcı ve oyun ağacı modeli.
 * Çalıştır: node tests/sgf.test.js
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSGF, stringifySGF, expandPointList, sgfToPoint, pointToSgf, decodeSGFBytes, boardSizeOf, SgfError,
} from '../core/sgf.js';
import { GameTree, moveOf } from '../core/gameTree.js';
import { LIBRARY } from '../tahta/library.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;

function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'eşit değil'}: beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)}`); }

// parent bağı enumerable olmadığından JSON karşılaştırması yalnızca props/children görür.
const shape = nodes => JSON.stringify(nodes);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.toLowerCase().endsWith('.sgf')) out.push(p);
  }
  return out;
}

console.log('\n▶ SGF okuma / yazma');

test('basit oyun ve özellik sırası', () => {
  const [r] = parseSGF('(;GM[1]FF[4]SZ[9]PB[Ali]PW[Ayşe];B[ee];W[gc])');
  eq(Object.keys(r.props).join(','), 'GM,FF,SZ,PB,PW');
  eq(r.props.PW[0], 'Ayşe');
  eq(r.children[0].props.B[0], 'ee');
  eq(r.children[0].children[0].props.W[0], 'gc');
});

test('varyasyonlar ağaç olarak okunur', () => {
  const [r] = parseSGF('(;SZ[9];B[ee](;W[gc];B[cg])(;W[cc]))');
  const b = r.children[0];
  eq(b.children.length, 2);
  eq(b.children[0].props.W[0], 'gc');
  eq(b.children[0].children[0].props.B[0], 'cg');
  eq(b.children[1].props.W[0], 'cc');
});

test('kaçış karakterleri ve yumuşak satır sonu', () => {
  const [r] = parseSGF('(;C[a\\]b \\\\ c\\\nd]GN[x])');
  eq(r.props.C[0], 'a]b \\ cd');
  const again = parseSGF(stringifySGF(r));
  eq(again[0].props.C[0], 'a]b \\ cd');
});

test('çok satırlı yorum korunur', () => {
  const [r] = parseSGF('(;C[satır 1\nsatır 2])');
  eq(r.props.C[0], 'satır 1\nsatır 2');
});

test('bilinmeyen ve FF[3] uzun adlı özellikler', () => {
  const [r] = parseSGF('(;AddBlack[aa][bb]XY[özel]AGST[soru])');
  eq(r.props.AB.join(','), 'aa,bb');
  eq(r.props.XY[0], 'özel');
  eq(r.props.AGST[0], 'soru');
});

test('birden fazla oyun ve baştaki çöp metin', () => {
  const roots = parseSGF('başlık satırı\n(;SZ[9];B[aa])\n\n(;SZ[13];B[bb])');
  eq(roots.length, 2);
  eq(boardSizeOf(roots[1]), 13);
});

test('boş metin hata verir', () => {
  let err = null;
  try { parseSGF('merhaba'); } catch (e) { err = e; }
  assert(err instanceof SgfError);
});

test('kapanmamış değer hata verir', () => {
  let err = null;
  try { parseSGF('(;C[yarım'); } catch (e) { err = e; }
  assert(err instanceof SgfError);
});

test('sıkıştırılmış nokta listesi', () => {
  eq(expandPointList(['aa:bc'], 9).length, 6);
  eq(expandPointList(['cc', 'dd'], 9).length, 2);
});

test('koordinat ve pas', () => {
  eq(pointToSgf(3, 15), 'dp');
  eq(JSON.stringify(sgfToPoint('dp', 19)), '{"x":3,"y":15}');
  eq(sgfToPoint('', 19), null);
  eq(sgfToPoint('tt', 19), null);
  eq(JSON.stringify(sgfToPoint('tt', 21)), '{"x":19,"y":19}');
});

test('kare olmayan tahta reddedilir', () => {
  let err = null;
  try { boardSizeOf({ props: { SZ: ['19:13'] } }); } catch (e) { err = e; }
  assert(err instanceof SgfError);
});

test('kodlama: UTF-8 ve windows-1254', () => {
  const utf = new TextEncoder().encode('(;C[Ğüşıöç])');
  eq(parseSGF(decodeSGFBytes(utf))[0].props.C[0], 'Ğüşıöç');
  // windows-1254: Ğ=0xD0 ş=0xFE ı=0xFD
  const bytes = new Uint8Array([...new TextEncoder().encode('(;C['), 0xD0, 0xFE, 0xFD, ...new TextEncoder().encode('])')]);
  eq(parseSGF(decodeSGFBytes(bytes))[0].props.C[0], 'Ğşı');
});

const files = [...walk(path.join(root, 'formations')), path.join(root, 'problems', 'joseki.sgf')];
for (const file of files) {
  const rel = path.relative(root, file);
  test(`gidiş-dönüş kayıpsız: ${rel}`, () => {
    const text = decodeSGFBytes(fs.readFileSync(file));
    let first;
    try { first = parseSGF(text); } catch (e) { throw new Error(`okunamadı: ${e.message}`); }
    const second = parseSGF(stringifySGF(first));
    eq(shape(second), shape(first), 'ağaç değişti');
  });
}

console.log('\n▶ Oyun ağacı');

test('hamle oynama, esir alma ve numaralar', () => {
  const g = GameTree.empty(9);
  let n = g.root;
  // Siyah tek beyaz taşı yakalar: W ee çevresi
  for (const [x, y] of [[4, 3], [4, 4], [3, 4], [0, 0], [5, 4], [0, 1], [4, 5]]) {
    const r = g.play(n, x, y);
    assert(r.node, `hamle reddedildi ${x},${y}: ${r.error}`);
    n = r.node;
  }
  const s = g.stateAt(n);
  eq(s.board.colorAt(4, 4), null, 'beyaz taş alınmalıydı');
  eq(s.captures.black, 1);
  eq(s.moveNumber, 7);
  eq(s.numbers.get('4,5'), 7);
  eq(s.numbers.has('4,4'), false);
  eq(s.nextColor, 'white');
});

test('aynı hamle mevcut dala gider, farklı hamle yeni dal açar', () => {
  const g = GameTree.empty(9);
  const a = g.play(g.root, 2, 2).node;
  eq(g.play(g.root, 2, 2).node, a);
  const b = g.play(g.root, 6, 6).node;
  eq(g.root.children.length, 2);
  assert(a !== b);
});

test('dolu nokta, intihar ve ko reddedilir', () => {
  const g = GameTree.empty(9);
  const n = g.play(g.root, 0, 0).node;
  eq(g.play(n, 0, 0).error, 'OCCUPIED');
  const [r] = parseSGF('(;SZ[9]AB[ba][ab])');
  const s = new GameTree(r);
  eq(s.play(s.root, 0, 0, 'white').error, 'SUICIDE');
});

test('ko: hemen geri alma yasak', () => {
  // Siyah: cb, bc, cd, dc(yok) — standart ko şekli
  const [r] = parseSGF('(;SZ[9]AB[cb][bc][cd]AW[db][ec][dd][cc];B[dc])');
  const g = new GameTree(r);
  const n = g.root.children[0];
  const s = g.stateAt(n);
  eq(s.board.colorAt(2, 2), null, 'cc alınmalıydı');
  eq(g.play(n, 2, 2, 'white').error, 'KO');
});

test('diz modu AB/AW/AE yazar ve hamleden sonra ayrı düğüm açar', () => {
  const g = GameTree.empty(9);
  let t = g.setStone(g.root, 2, 2, 'black');
  eq(t, g.root);
  g.setStone(g.root, 3, 3, 'white');
  eq(g.root.props.AB.join(), 'cc');
  eq(g.root.props.AW.join(), 'dd');
  g.setStone(g.root, 2, 2, null);
  eq(g.root.props.AB, undefined, 'kökte boşaltma listeyi siler');
  eq(g.root.props.AE, undefined, 'kökte AE gerekmez');
  const m = g.play(g.root, 4, 4).node;
  const setupNode = g.setStone(m, 4, 4, null);
  assert(setupNode !== m && setupNode.parent === m);
  eq(setupNode.props.AE.join(), 'ee');
  eq(g.stateAt(setupNode).board.colorAt(4, 4), null);
});

test('diz modu: nefessiz kalan rakip grup alınır, AE yazılır', () => {
  const g = GameTree.empty(9);
  g.placeSetupStone(g.root, 0, 0, 'white');
  g.placeSetupStone(g.root, 1, 0, 'white');
  g.placeSetupStone(g.root, 0, 1, 'black');
  g.placeSetupStone(g.root, 2, 0, 'black');
  const res = g.placeSetupStone(g.root, 1, 1, 'black');
  eq(res.node, g.root);
  eq(res.captured.length, 2, 'iki beyaz taş alınmalı');
  const b = g.stateAt(g.root).board;
  eq(b.colorAt(0, 0), null);
  eq(b.colorAt(1, 0), null);
  eq(g.root.props.AW, undefined, 'kökte alınan taşlar listeden çıkar');
  eq(g.stateAt(g.root).captures.black, 0, 'diz modunda alınan taş esir sayılmaz');
  // Hamleden sonra ayrı diz düğümünde alınan taşlar AE olarak yazılır.
  g.placeSetupStone(g.root, 8, 7, 'white');
  const m = g.play(g.root, 4, 4, 'black').node;
  const r1 = g.placeSetupStone(m, 7, 7, 'black');
  assert(r1.node !== m && r1.node.parent === m, 'hamle düğümünde ayrı diz düğümü');
  eq(g.placeSetupStone(r1.node, 8, 6, 'black').captured.length, 0, 'beyazın bir nefesi kaldı');
  const r3 = g.placeSetupStone(r1.node, 8, 8, 'black');
  eq(r3.node, r1.node);
  eq(r3.captured.map(c => `${c.x},${c.y}`).join(), '8,7');
  eq(r3.node.props.AE.join(), 'ih', 'önceki düğümden gelen taş AE ile kalkar');
  eq(g.stateAt(r3.node).board.colorAt(8, 7), null);
});

test('diz modu: intihar reddedilir, ağaç değişmez', () => {
  const g = GameTree.empty(9);
  for (const [x, y] of [[1, 0], [0, 1], [2, 1], [1, 2]]) g.placeSetupStone(g.root, x, y, 'white');
  const before = g.toSGF();
  eq(g.placeSetupStone(g.root, 1, 1, 'black').error, 'SUICIDE');
  eq(g.toSGF(), before, 'reddedilen taş SGF\'ye girmez');
  // Hamle düğümünde reddedilirse boş diz düğümü de açılmaz.
  const m = g.play(g.root, 6, 6, 'black').node;
  eq(g.placeSetupStone(m, 1, 1, 'black').error, 'SUICIDE');
  eq(m.children.length, 0);
  // Beyaz kendi gözüne koyabilir (nefesi var).
  assert(!g.placeSetupStone(g.root, 1, 1, 'white').error);
});

test('diz modu: rengi değiştirilen taş da kurala uyar', () => {
  const g = GameTree.empty(9);
  g.placeSetupStone(g.root, 0, 0, 'black');
  g.placeSetupStone(g.root, 1, 0, 'white');
  g.placeSetupStone(g.root, 0, 2, 'white');
  // (0,1) siyah: siyah grup 2 taş, nefesi (1,1). Rengi beyaza çevir → (0,0) siyah alınır.
  g.placeSetupStone(g.root, 0, 1, 'black');
  const res = g.placeSetupStone(g.root, 0, 1, 'white');
  eq(res.captured.map(c => `${c.x},${c.y}`).join(), '0,0');
  eq(g.stateAt(g.root).board.colorAt(0, 1), 'white');
});

test('ko yalnız rakibi bağlar (PL ile aynı renk tekrar oynarsa)', () => {
  // Siyah dc ile cc'yi alır (ko). PL[B] ile sıra yine siyahta: cc'yi kendisi doldurabilir.
  const [r] = parseSGF('(;SZ[9]AB[cb][bc][cd]AW[db][ec][dd][cc];B[dc]PL[B])');
  const g = new GameTree(r);
  const n = g.root.children[0];
  eq(g.stateAt(n).nextColor, 'black');
  assert(!g.play(n, 2, 2, 'black').error, 'siyah ko noktasını doldurabilmeli');
  eq(g.play(n, 2, 2, 'white').error, 'KO', 'beyaz için ko sürer');
});

test('PL ve handikap sırası', () => {
  const [r] = parseSGF('(;SZ[19]HA[2]AB[dd][pp])');
  const g = new GameTree(r);
  eq(g.stateAt(g.root).nextColor, 'white');
  g.setTurn(g.root, 'black');
  eq(g.stateAt(g.root).nextColor, 'black');
});

test('pas ve dal silme / ana yol', () => {
  const g = GameTree.empty(9);
  const a = g.play(g.root, 1, 1).node;
  const b = g.play(g.root, 7, 7).node;
  const p = g.pass(b).node;
  assert(moveOf(p, 9).pass);
  g.promote(p);
  eq(g.root.children[0], b);
  eq(g.remove(b), g.root);
  eq(g.root.children.length, 1);
  eq(g.root.children[0], a);
});

test('işaretler okunur', () => {
  const [r] = parseSGF('(;SZ[9]TR[aa]SQ[bb]CR[cc]MA[dd]LB[ee:A][ff:12]AR[aa:cc]LN[bb:dd])');
  const m = new GameTree(r).markersOf(r);
  eq(m.points.length, 4);
  eq(m.labels.map(l => l.text).join(), 'A,12');
  eq(m.lines.length, 2);
});

test('düzenlenen oyun SGF olarak geri okunur', () => {
  const g = GameTree.empty(13);
  g.setStone(g.root, 3, 3, 'black');
  const a = g.play(g.root, 9, 9).node;
  g.play(a, 3, 9);
  g.play(g.root, 9, 3);
  const [back] = parseSGF(g.toSGF());
  eq(back.props.SZ[0], '13');
  eq(back.props.CA[0], 'UTF-8');
  eq(back.children.length, 2);
  eq(back.children[0].children[0].props.W[0], 'dj');
});

test('derin oyun (400 hamle) yığın taşırmaz', () => {
  let sgf = '(;SZ[19]';
  for (let i = 0; i < 400; i++) sgf += `;${i % 2 ? 'W' : 'B'}[]`;
  sgf += ')';
  const g = GameTree.fromSGF(sgf)[0];
  let n = g.root;
  while (n.children.length) n = n.children[0];
  eq(g.stateAt(n).moveNumber, 400);
  eq(parseSGF(g.toSGF())[0].props.SZ[0], '19');
});

console.log('\n▶ İşaret, metin ve kütüphane (Kademe 2)');

test('işaret aç-kapa ve tür değiştirme', () => {
  const g = GameTree.empty(9);
  const n = g.root;
  eq(g.toggleMark(n, 'triangle', 2, 2), true);
  eq(n.props.TR.join(), 'cc');
  eq(g.toggleMark(n, 'square', 2, 2), true, 'kare üçgenin yerini alır');
  eq(n.props.TR, undefined);
  eq(n.props.SQ.join(), 'cc');
  eq(g.toggleMark(n, 'square', 2, 2), false, 'aynı tür kaldırır');
  eq(n.props.SQ, undefined);
});

test('sıkıştırılmış listeden tek nokta kaldırılır', () => {
  const [r] = parseSGF('(;SZ[9]TR[aa:bb])');
  const g = new GameTree(r);
  g.toggleMark(g.root, 'triangle', 0, 0);
  eq(g.root.props.TR.join(), 'ab,ba,bb');
});

test('etiketler: sıradaki harf/sayı, üzerine yazma, silme', () => {
  const g = GameTree.empty(9);
  const n = g.root;
  eq(g.nextLabel(n), 'A');
  g.setLabel(n, 1, 1, g.nextLabel(n));
  g.setLabel(n, 2, 2, g.nextLabel(n));
  eq(n.props.LB.join(), 'bb:A,cc:B');
  eq(g.nextLabel(n, 'number'), '1');
  g.toggleMark(n, 'circle', 1, 1);
  eq(n.props.LB.join(), 'cc:B', 'işaret etiketi siler');
  eq(g.nextLabel(n), 'A', 'boşalan harf yeniden kullanılır');
  g.setLabel(n, 2, 2, '');
  eq(n.props.LB, undefined);
  eq(g.markAt(n, 1, 1).type, 'circle');
});

test('ok ve çizgi aç-kapa', () => {
  const g = GameTree.empty(9);
  const n = g.root;
  eq(g.toggleLine(n, 'arrow', { x: 0, y: 0 }, { x: 2, y: 2 }), true);
  eq(g.toggleLine(n, 'arrow', { x: 2, y: 2 }, { x: 0, y: 0 }), true, 'ok yönlüdür');
  eq(n.props.AR.join(), 'aa:cc,cc:aa');
  eq(g.toggleLine(n, 'line', { x: 1, y: 1 }, { x: 3, y: 3 }), true);
  eq(g.toggleLine(n, 'line', { x: 3, y: 3 }, { x: 1, y: 1 }), false, 'çizgi yönsüz kaldırılır');
  eq(n.props.LN, undefined);
  eq(g.toggleLine(n, 'arrow', { x: 4, y: 4 }, { x: 4, y: 4 }), false, 'aynı nokta yok sayılır');
  g.clearMarks(n);
  eq(g.hasMarks(n), false);
});

test('işaretler hamle düğümünde kalır, konumu değiştirmez', () => {
  const g = GameTree.empty(9);
  const m = g.play(g.root, 4, 4).node;
  g.toggleMark(m, 'triangle', 4, 4);
  eq(m.props.B[0], 'ee');
  eq(m.props.TR[0], 'ee');
  eq(g.stateAt(m).board.colorAt(4, 4), 'black');
  const [back] = parseSGF(g.toSGF());
  eq(back.children[0].props.TR[0], 'ee');
});

test('yorum, düğüm adı ve oyun bilgisi', () => {
  const g = GameTree.empty(9);
  g.setText(g.root, { name: 'Problem 1', comment: 'Siyah oynar,\nyaşar mı?' });
  eq(g.textOf(g.root).comment, 'Siyah oynar,\nyaşar mı?');
  g.setText(g.root, { comment: '  ' });
  eq(g.root.props.C, undefined);
  eq(g.root.props.N[0], 'Problem 1');
  g.setInfo({ title: 'Deneme', black: 'Ali', komi: '6.5', result: '' });
  const info = g.info();
  eq(info.title, 'Deneme');
  eq(info.black, 'Ali');
  eq(info.komi, '6.5');
  eq(g.root.props.RE, undefined);
  const [back] = parseSGF(g.toSGF());
  eq(back.props.C, undefined);
  eq(back.props.GN[0], 'Deneme');
});

for (const group of LIBRARY) {
  for (const item of group.items) {
    test(`kütüphane: ${item.title}`, () => {
      const file = path.join(root, ...item.path.split('/'));
      assert(fs.existsSync(file), `dosya yok: ${item.path}`);
      const g = GameTree.fromSGF(decodeSGFBytes(fs.readFileSync(file)))[0];
      eq(g.size, item.size, 'boyut');
    });
  }
}

console.log(`\n${passed} geçti, ${failed} başarısız`);
if (failed) process.exit(1);
