/**
 * tahta/library.js — SGF Editörü kütüphanesi.
 *
 * Statik sitede klasör listelenemediği için kütüphanedeki dosyalar burada
 * elle tutulur. Yalnızca sitenin kendi ders pozisyonları (formations/) yer
 * alır; telifli kaynaklar (ör. problems/joseki.sgf) listeye eklenmez.
 * tests/sgf.test.js her yolun var olduğunu ve okunabildiğini denetler.
 */

export const LIBRARY = Object.freeze([
  {
    group: 'Temel kurallar',
    items: [
      { title: 'Taş alma — 3. adım', path: 'formations/b1-temel-kurallar/l3-tas-alma/3. adım.sgf', size: 9 },
      { title: 'Yasak hamleler — 1. adım', path: 'formations/b1-temel-kurallar/l4-yasak-hamleler/1. adım.sgf', size: 9 },
      { title: 'Yasak hamleler — 2. adım', path: 'formations/b1-temel-kurallar/l4-yasak-hamleler/2. adım.sgf', size: 9 },
      { title: 'Ko kuralı — 1. adım', path: 'formations/b1-temel-kurallar/l5-ko-kurali/1. adım.sgf', size: 9 },
      { title: 'Ko kuralı — 2. adım', path: 'formations/b1-temel-kurallar/l5-ko-kurali/2. adım.sgf', size: 9 },
      { title: 'Oyun sonu ve sayım — 1. adım', path: 'formations/b1-temel-kurallar/l6-oyun-sonu-ve-sayim/1. adım.sgf', size: 9 },
    ],
  },
  {
    group: 'Temel teknikler',
    items: [
      { title: 'Canlı gruplar (iki göz) — 1. adım', path: 'formations/b2-temel-teknikler/l7-canli-gruplar/1. adım.sgf', size: 19 },
    ],
  },
  {
    group: 'Örnek dersler',
    items: [
      { title: 'Atari ve taş alma (ders)', path: 'tahta/dersler/atari-ve-tas-alma.sgf', size: 9 },
    ],
  },
]);
