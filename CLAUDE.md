# Antalya GO — Claude Çalışma Kılavuzu

Bu dosya her Claude penceresinde otomatik yüklenir. Çok pencereli çalışmada
ortak bağlam sağlar. Değişiklik yaparken bu dosyayı da güncelle.

---

## Proje Özeti

Go oyununu öğreten interaktif Türkçe web uygulaması.
Repo: `c:\Users\Ekim\antalyago` · Branch: `main` · GitHub: Marfg/antalyago

Ana sayfalar:
- `index.html` — giriş / navigasyon
- `learning-scenes.html` — **ders sahneleri** (aktif geliştirme)
- `robot.html` — 9×9 robotla oyun (`robot/robotPage.js`, bkz. Önemli Kararlar 10)
- `etud.html` — etüt tahtası
- `canli.html` — OGS canlı maç entegrasyonu

---

## Pencere Sorumlulukları

| Pencere | Dizin | Görev |
|---|---|---|
| **Pencere A** (bu) | `antalyago/` | Ders sahneleri, müfredat verisi |
| **Pencere B** | `antalyago/formations/` | Formation JSON dosyaları, SGF dosyaları |

**Senkronizasyon kuralı:** Her iki pencere de `git pull` yaparak diğerinin
değişikliklerini alabilir. Çakışma riskini azaltmak için:
- Pencere A `core/curriculum.js` içindeki CURRICULUM'u yönetir
- Pencere B `formations/**/*.json` ve `formations/**/*.sgf` dosyalarını yönetir

---

## Formations Klasör Yapısı

```
formations/
  b1-temel-kurallar/
    l1-tahta-ve-taslar/     adim-1.json, adim-2.json, adim-3.json
    l2-nefes-noktalari/     adim-1..3.json
    l3-tas-alma/            adim-1..3.json, 3. adım.sgf
    l4-yasak-hamleler/      adim-1..2.json, 1. adım.sgf, 2. adım.sgf
    l5-ko-kurali/           adim-1..2.json, 1. adım.sgf, 2. adım.sgf
    l6-oyun-sonu-ve-sayim/  adim-1..2.json, 1. adım.sgf
  b2-temel-teknikler/
    l7-canli-gruplar/       adim-1..2.json, 1. adım.sgf  ← 19x19 SGF
    l8-kesme-ve-baglama/    adim-1..2.json
    l9-cift-atari/          adim-1..2.json
    l10-merdiven-shicho/    adim-1..2.json
    l11-ag-geta/            adim-1.json
    l12-snapback/           adim-1.json
  b3-strateji/
    l13-acilis-fuseki/      adim-1..3.json
    l14-orta-oyun/          adim-1..2.json
    l15-son-oyun-yose/      adim-1..2.json
```

**Not:** Formation JSON'ları şu an doğrudan kullanılmıyor; `core/curriculum.js`
içindeki CURRICULUM sabit kodlu. SGF dosyaları referans/kaynak olarak tutuluyor.

---

## SGF Koordinat Çevirisi

SGF `[XY]` → `x = X-'a'`, `y = Y-'a'` (a=0, b=1, ..., s=18)
- `[aa]` → (0,0) sol üst köşe
- `[sa]` → (18,0) sağ üst köşe
- `[as]` → (0,18) sol alt köşe

Motor koordinat sistemi: x=sütun (sol→sağ), y=satır (üst→aşağı).

SGF renkleri: `AW[...]` = beyaz taşlar, `AB[...]` = siyah taşlar
SGF işaretler: `TR[...]` = üçgen, `SQ[...]` = kare, `CR[...]` = daire

---

## Adım Verisi Formatı

```js
{
  text: `<p>HTML açıklama metni</p>`,
  size: 9,          // tahta boyutu (9/13/19), varsayılan 9
  board: [          // başlangıç taş dizilimi
    {color:'B', x:3, y:3},
    {color:'W', x:4, y:4},
  ],
  markers: [        // opsiyonel: SGF işaretler
    {x:1, y:2, type:'triangle'},
  ],
  auto: true,       // true → öğrenci hamle yapmaz, sadece izler
  turn: 'black',    // interaktif adımda sıra kimin
  answer: {x:4, y:5},          // tek doğru cevap
  answers: [{x:4,y:5},{x:3,y:5}], // birden fazla doğru cevap
  answers: 'any',              // her nokta kabul edilir
  camera: CAM.corner_tl,       // kamera animasyonu
  fb:     {t:'Mesaj', c:'info'},         // başlangıç geri bildirim
  fb_ok:  'Doğru mesajı',
  fb_err: 'Yanlış mesajı',
  capture: [{x:4,y:4}],        // doğru hamlede kaldırılan taşlar
  moves: [{color:'B', x:3, y:3, capture:[...]}], // otomatik hamle sekansı
  showLiberties: true,         // nefes noktası görseli
  forbidden: [{x:5,y:0}],     // kırmızı X işaretler
  koPoint: {x:4, y:4, color:'red'}, // ko göstergesi
  blackTerritory: [{x:5,y:0}],
  whiteTerritory: [{x:1,y:0}],
  boardSelector: true,         // tahta boyutu seçici göster
}
```

---

## Mevcut Müfredat Durumu (2026-03-21)

### B1 — Temel Kurallar
- l1 Tahta ve Taşlar — 6 adım (adım 1: asistan intro, adım 2: merkez taş, adım 3: nefes keşfi, adım 4: köşe, adım 5: bitişik, adım 6: hareket etmez)
- l2 Nefes Noktaları — 8 adım (v0.5.1: adım 6-7 — saf nefes noktası tanıma alıştırmaları, atari/capture içermez, Student Model'in "liberty" kovasını besler)
- l3 Taş Alma — tam (4 adım)
- l4 Yasak Hamleler — tam (2 adım)
- l5 Ko Kuralı — tam (2 adım)
- l6 Oyun Sonu ve Sayım — tam (2 adım)

### B2 — Temel Teknikler
- **l7 Canlı Gruplar (İki Göz)** — 2 adım
  - Adım 1: **19x19**, SGF'den 5 canlı grup, △/□ göz işaretleri, board19 kamera
  - Adım 2: 9x9, sahte göz örneği
- l8 Kesme ve Bağlama — tam (2 adım)
- l9 Çift Atari — tam (2 adım)
- l10 Merdiven (Shicho) — tam (2 adım)
- l11 Ağ (Geta) — tam (1 adım)
- l12 Snapback — tam (1 adım)

### B3 — Strateji
- l13 Açılış (Fuseki) — tam (3 adım)
- l14 Orta Oyun — tam (2 adım)
- l15 Son Oyun (Yose) — tam (2 adım)

---

## Çoklu Dil (TR / EN / RU)

- `core/i18n.js` dil katmanıdır. Türkçe metin HTML'de ve JS'te kaynak olarak kalır.
  `locales/en.js` ve `locales/ru.js` sözlükleri Türkçe cümleyi anahtar olarak kullanır.
- Dil seçim sırası: `?lang=` > kayıtlı tercih (`antalyago-lang`) > tarayıcı dili > `tr`.
- Çevrilen sayfalar: `index.html`, `go-nedir.html`, `robot.html` (başlıkta `data-lang-switch`
  seçicisi + `<head>`'de erken dil betiği + hreflang) ve `learning-scenes.html`.
- Yeni/değişen site metni: `scripts/i18n/strings.mjs`'e `[tr, en, ru]` satırı ekle, sonra
  `node scripts/i18n/build-locales.mjs`. `locales/*.js`'i elle düzenleme.
- **Ders sahneleri kaynak koduna dokunmadan çevrilir.** `learning-scenes.html`
  `data-i18n-bundle="lessons"` ile `locales/lessons-<dil>.js`'i ister; `i18n.js` bir
  MutationObserver ile sahnelerin DOM'a yazdığı her metni yakalayıp çevirir. Sahne
  mantığı ve testler Türkçe metne bağlı kalabilir.
  - Ders metni değişince: `node scripts/i18n/extract-strings.mjs --catalog`
    (`scripts/i18n/lesson-catalog.json`: kimlik → Türkçe), sonra eksik kimlikleri
    `scripts/i18n/lessons/part*.mjs`'e `[en, ru]` olarak ekle ve `build-locales.mjs`'i çalıştır.
  - Sayı içeren ya da JS'te parça parça birleştirilen cümleler
    `scripts/i18n/lessons/patterns.mjs`'teki kalıplarla eşleşir (`{0}` herhangi metin,
    `{0#}` yalnız sayı; yakalanan parça da çevrilir).
  - Kimliği/`data-*` özniteliği olan alt öğe taşıyan birimin içi yeniden yazılmaz
    (sahne kodu o öğeye referans tutar); yalnız metin düğümleri çevrilir.
  - `core/curriculum.js`'ten yalnız sahnelerin kullandığı dersler (l1–l12) kataloğa girer.
- JS'te dinamik metin: `t('Türkçe {n} metin', { n })`. `tests/i18n.test.js` eksik çeviriyi yakalar.
- `i18n.js` sürüm damgalı graph'ın parçasıdır (`?v=`); her import aynı URL'yi kullanmalı.

## Önemli Kararlar

1. **Müfredat `core/curriculum.js` içinde sabit kodlu** — formation JSON'ları henüz
   motora bağlanmamış. İleride dinamik yükleme planlanabilir.

2. **2D öğrenme motoru kaldırıldı** — `ogren.html`, `ogren.js`, `prototype-3d.html`, `mobile-mockup.html` ve `ogren-3d.html` silindi. Dersler yalnız `learning-scenes.html`'de oynar; Çift Atari, Açılış, Orta Oyun, Son Oyun ve üç değerlendirmenin içeriği `core/curriculum.js`'te durur ama henüz sahnesi yoktur.

3. **19x19 desteği aktif** — l7 adım-1 ile test edildi, motor tüm boyutlarda çalışıyor.

4. **Commit mesajları Türkçe** — proje genelinde Türkçe commit geleneği var.

5. **Ders tahtası 3D (`learning-scenes.html`, varsayılan)** — tahta ve taşlar
   `scripts/board/build-lesson-boards.py` ile Blender'da üretilen `assets/board/ders-<n>.glb`
   dosyalarından `adapters/board3d.js` ile çizilir; tahta yüzeyindeki işaretler
   (nefes, yasak, ko, bölge, imleç, önizleme) `markSink` ile 3D katmana gider ve
   taşların altında kalır; harfler ve girdi `sceneBoardAdapter.js`'in 2D tuvalinde
   kalır. Kamera adaptörün `projectAt()` izdüşümünden birebir türetilir. 2D tahta
   yalnız yedektir: 3D beklenirken (en çok 4 sn) yalnız zemin çizilir, WebGL yoksa
   ya da `?tahta=2d` ile 2D çizilir; GLB sahne `setSize()` çağırınca istenir.
   Görünüm `board3d.js`'teki `LOOK` tablosundan
   (AgX tonlama, "ara ton") gelir ve `scripts/board/render-reference.py` ile
   alınan Blender Cycles referans karesine göre ayarlanır. Blender çizimleri
   ekran kartıyla (OptiX) yapılır; test: `npm run test-board3d`.

6. **Ders denetim çubuğu (Merdiven, Ağ, Snapback)** — alt çubukta yalnız
   ← Önceki adım · Yardım · Devam durur; nefesler, ipucu/rota ve yeni deneme
   "Yardım" ile açılan panelde (`scenes/lessonHelpDrawer.js`,
   `styles/lesson-help-drawer.css`). Düğme kimlikleri ve metinleri aynen kaldı,
   ders denetleyicileri değişmedi. Panel kökün içinde kalmalı (denetleyiciler
   düğmeleri kökte arar) ve `#ls-narration`'ın `backdrop-filter`'ı yüzünden o
   alanın dışına taşamaz; çubuk bu yüzden alanın dibine itilir.
   Test: `npm run test-help-drawer`.
7. **Ders sahneleri üst çubuğu ve adım noktaları** — "Konular" düğmesi
   tamamlanan konu sayısını gösterir (`#ls-topics-count`, ör. 3/17); runtime'a
   verilen progressAdapter sarmalayıcısı bir konu bitince sayacı günceller. Ses
   düğmesi ikonludur (erişilebilir adı "Ses", durumu `aria-pressed`). Üst çubuk
   hedefleri 44 px. Merdiven/Ağ/Snapback adım noktaları 28 px daire, 44 px
   yüksek dokunma alanı; dar ekranda genişlik en çok 30 px'e iner, satır kırılmaz.
   Sabit üst çubuk tuvalin sol üst köşesini örter; tarayıcı testlerinin
   "tahta dışı köşe" noktası bu yüzden sağ üsttedir (G10, G12, G21).
   Test: `npm run test-top-bar`.
8. **1–12. sahnelerin düğmeleri ders çubuğuyla aynı dilde** — bilgi onayı
   (`.ls-tick`, `#s01-confirm` vb.) yazılı birincil "Devam →" düğmesidir (ok
   `::after`, onaylanınca yeşil ✓); erişilebilir adı görünen yazıdır. `.ls-strip-btn`
   köşesi 12 px; ghost varyantı `:not(:disabled)` ile gerçekten şeffaftır. Tüm
   anlatım düğmeleri en az 44 px. Sahne #11 ve dar ekranda Sahne #12 anlatım
   alanı biraz uzatıldı (taşmasın diye). Test: `npm run test-strip-controls`.

9. **Kısa telefon düzeni** — dar ekranda (≤480 px) tahta genişlikle sınırlıdır;
   altında kalan dikey pay `--board-room` (`100svh − 94vw − 24px`) ile ölçülür ve
   anlatım alanı en çok bu kadar uzar (1–10: 150 px'e kadar, #12: 300 px'e kadar,
   #13 kendi dosyasında `96vw − 32/26px`). Ölçümle bulunan eşik: tahta, bölge
   yüksekliği ≈ genişliği (Merdiven'de genişlik + 25 px) olana dek küçülmez.
   Bir sahnenin anlatım yüksekliğini artırırken bu payı aşma; test bunu anlatım
   96 px'e zorlanmış hâlle karşılaştırarak denetler. 13–15'te `#ls-scene-host`
   min-height'ı dersin dolgusuna göredir (yoksa alan 1–3 px kayıyordu).
   Merdiven kısa telefonda ≤16 px kayabilir (eylem çubuğu yapışkan). 320×568'de
   pay yok; orada eskisi gibi kayar. Test: `npm run test-short-phone`.

10. **Robot (`robot.html`)** — sayfa ince kabuktur (`robot/robotPage.js`); kurallar
   `core/robotGame.js`, basamaklar `core/handicapLadder.js`, ağ girdileri
   `core/kataFeatures.js`, arama `core/robotSearch.js`, ipuçları `core/hintTools.js`
   içindedir ve Node'da test edilir (`tests/robotCore.test.js`). Tahta ders
   sahnelerinin adaptörü + Blender GLB'sidir; satır 0 ekranın altında olduğu için
   y dönüşümü yalnız `robotPage.js`'teki `toRowCol/toXY` içinde yapılır.
   - **Güç sabittir:** oyuncu hep siyah, robot hep beyaz; tek ayar yeri
     `ROBOT_STRENGTH`. Ziyaret cihaza göre artmaz. Hedef 1 kyu–1 dan'dır ama bu
     insan oyunlarıyla doğrulanmadı; `scripts/ai/calibrate-robot.mjs` yalnız
     ayarların göreli etkisini ölçer.
   - **Merdiven:** 4 taş → 3 → 2 → ilk hamle (komi 0,5) → eşit (komi 6,5). Galibiyet
     bir basamak çıkarır, yenilgi ve teslim basamağı değiştirmez.
   - **Model:** repodaki `b10c128`; arama kazanma oranına değil sahipliğe dayanır,
     çünkü kazanma oranı küçük tahtada oynaktır. Tahmini alan ve sayımdaki ölü taş
     önerisi de sahiplikten gelir. Model yüklenmezse `goAI.js` MCTS'i oynar (zayıf)
     ve kullanıcıya söylenir; bu durumda iki ipucu aracı (Hamle, Tahmini alan) çalışmaz.
   - **Önbellek:** robot sayfasının stil, modül ve worker adreslerinin hepsi `?v=`
     taşır (`stamp-scene-release.mjs`). Eski sayfayla ortak adresler eksiz kalırsa
     tarayıcı yeni sayfayı eski dosyayla açar ve kod hiç başlamaz.
   - **Açılış:** asıl bekleme ilk ağ değerlendirmesindeki gölgelendirici derlemesidir
     (Iris Xe'de 1,6 sn, sonrakiler 30 ms). `WEBGL_USE_SHAPES_UNIFORMS` ve yükleme
     sonundaki ısınma bunun için vardır.
   - **Metin:** panelin başlığı sabittir ("Robotla oyna."); basamağı `LADDER[].lead`
     cümlesi anlatır, "handikap" ya da "önden" sözcükleri kullanılmaz.
   - **Test:** `npm run test-ai`, `npm run test-robot` (sahte worker),
     `npm run test-robot-engine` (gerçek model, ağ gerekir, test-all dışında).

11. **Okul turnuvası (`core/tournament/`, geliştirmede)** — saf çekirdek; DOM, ağ
   ve saat bilmez, zaman (`now`) ve kimlik (`actor`) dışarıdan gelir. Aynı modüller
   tarayıcıda ve Cloudflare Durable Object'te çalışır (`server/`).
   - **Tek ayar kaynağı:** `config.js` — 8 şube, 5 tur, 9×9 sabit (başka boyut
     reddedilir), komi 3,5, 20 dk + 10 sn Fischer, 75 dk randevu. Kayıt, filtre,
     rapor ve testler şube listesini buradan okur.
   - **Kurallar ayrı:** `rules.js` robot (`goAI.js`) ve ders (`ruleEngine.js`)
     motorlarından bağımsızdır; sunucu paketine robot kodu girmesin. Basit ko
     reddedilir, daha uzun tekrar reddedilmez, hakeme işaretlenir.
   - **Maç:** `match.js` tek giriş `applyCommand`; renk oturumdaki kimlikten çıkar,
     `requestId` tekrarı etkisizdir, `expectedVersion` eşzamanlı hamleyi eler.
     Sonuç hiçbir zaman otomatik hükmen verilmez. Randevulu masada saat
     randevu saatinde kendiliğinden başlar (gelmeyenin süresi işler, biterse
     süreden kaybeder); iki taraf da gelmemişse saat durur ve öğretmen çağrılır
     (`NO_SHOW_BOTH`). Randevusuz masa (`autoStart:false`) iki "Hazırım" bekler.
   - **Eşleştirme:** `pairing.js` + `matching.js` (Edmonds blossom, en büyük
     ağırlıklı tam eşleştirme). Basit sıralı eşlemeye geri dönme: son çifti
     çıkmaza sokar. Ortak saati olmayan bay almaz, `unpaired` döner.
   - **Sohbet:** `chat.js` yalnız hazır ifade kimliği kabul eder; maç bitince silinir.
   - **Ad gizliliği:** `seal.js` — öğrenci adı ve okul numarası öğrencinin
     tarayıcısında öğretmen anahtarıyla şifrelenir (ECDH P-256 + AES-GCM), sunucu
     yalnız `agt1.` jetonu saklar ve çözemez. Okul numarası sunucuda yalnız
     HMAC arama özetiyle (`schoolNoKey`) aranır. Öğretmenin gizli anahtarı
     sunucuda anahtar parolasıyla (PBKDF2) sarılı durur; panel jetonları
     tarayıcıda çözer (`T` sarmalayıcısı, `revealDeep`). Anahtar yokken kayıt
     kapalıdır; kayıt başlayınca anahtar değiştirilemez. Sunucu kodunda düz ad
     ya da düz numara saklayan yeni alan açma.
   - **Test:** `npm run test-tournament` (brief v4 kabul denemeleri, kurgusal veri).
     Tarayıcı: `npm run test-tournament-browser` kendi Wrangler'ını geçici durumla
     açar (önce bir kez `cd server && npm install && npm run secrets`); `test-all`
     içinde değildir. Sunucu: `cd server && npm run dev` + `npm run e2e`.
   - **Dağıtım:** `server/wrangler.toml` içinde `[env.production]` (workers.dev,
     yalnız antalyago.net kökenleri). `npm run deploy:check` hiçbir şey yüklemez;
     `npm run deploy` gerçek dağıtımdır ve kullanıcı onayı ister. Sırları
     `npm run secrets:prod` kurar, öğretmen kendi terminalinde çalıştırır
     (parola ve doğrulama sırrı yalnız orada görünür). `PIN_PEPPER` kurulduktan
     sonra değiştirilmez: bütün öğrenci şifreleri geçersiz olur. Yayındaki
     sayfa sunucuyu yalnız `turnuva.html`'deki `data-turnuva-api` ile bulur;
     `?api=` yalnız yerelde geçerlidir.
   - **Önbellek damgası:** antalyago.net Cloudflare arkasında; .js/.css saatlerce
     önbellekte kalır. Turnuva sayfasında değişen her yayından önce
     `npm run stamp-tournament` çalıştır: turnuva.html'den başlayıp bütün
     göreli importlara yeni `?v=` basar. `npm run test-tournament` damgasız
     ya da karışık sürümlü import bulursa başarısız olur. Yeni import eklerken
     damgayı unutma; betik yeniden çalıştırılınca ekler.
