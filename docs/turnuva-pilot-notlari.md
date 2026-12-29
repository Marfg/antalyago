# Okul turnuvası — pilot test notları

Canlı pilot: 20 Aralık 2026, antalyago.net/turnuva.html. Öğrenci grubu
12–16 yaş. Düzeltmeler oyun testi bittikten sonra toplu yapılacak.

## Açık işler

### 1. Tarih ve saat seçimi çocuk dostu olsun
- Kayıt (2/3) ve kartta "Saatlerimi değiştir": saatler şu an küçük metin
  çipleri. Büyük, dokunması kolay kartlar olmalı: gün başlığı (ör. "Pazar
  20 Aralık"), altında saat kutuları; seçilince belirgin renk + ✓.
- Görsel bir haftalık takvim/şerit düşünülebilir (günler sütun, saatler
  satır), seçilen saatler dolu blok.
- Giriş ekranı da aynı dille: büyük kutular, az metin.
- → Yapıldı (saat seçimi): öğrencide her gün bir takvim yaprağı (ay, gün,
  "Bugün/Yarın" ya da gün adı) ve büyük saat kartları (gün bölümü simgesi,
  saat, "bitiş"); seçilen kart dolar ve ✓ alır; "N saat seçtin" sayacı,
  "Bu günün hepsi uyar". Öğretmende tur → gün (3 haftalık takvim, çoklu)
  → saat (hazır saatler + elle saat) adımları, eklenecek saatlerin önizlemesi
  ve açık saati ✕ ile kaldırma. Giriş ekranı henüz aynı.

### 2. Kayıt yalnız öğrenci listesindekilere açık
- Kullanıcı birkaç saat içinde ad, soyad ve okul numarası listesini
  verecek. Liste dışından kimse kaydolamamalı.
- Gizlilik ilkesiyle (sunucu düz ad görmez, bkz. CLAUDE.md "Ad gizliliği")
  uyumlu tasarım gerekiyor. Öneri:
  - Liste sohbet ya da repo üzerinden değil, öğretmen panelinden CSV olarak
    yüklenir; dosya repoya hiç girmez.
  - Sunucuya yalnız okul numarasının arama özeti (HMAC) ve öğretmen
    anahtarıyla şifreli ad gider. Kayıtta numara listede yoksa ret.
  - Ad eşleşmesi öğretmenin tarayıcısında kontrol edilir (şifreli ad ile
    listedeki ad); uyuşmayan kayıt "Doğrulandı" listesinde işaretlenir.
  - Karar bekliyor: numara + ad birlikte mi denetlensin, yalnız numara mı?

- → Yapıldı (PR bekliyor): Öğretmen panelinde "Öğrenci listesi" sekmesi.
  Excel'den yapıştırma ya da CSV/metin dosyası (UTF-8 ya da Türkçe Excel
  kodlaması); önizleme, alınmayan satırlar (numarasız, ad eksik, tekrar).
  Liste öğretmen tarayıcısında şifrelenir; sunucu numara özeti + şifreli ad
  ve numara saklar. Liste yüklenmeden kayıt açılmaz; listede olmayan numara
  "Bu okul numarası turnuva listesinde yok" ile reddedilir. Kayıtlar
  sekmesinde listedeki adla uyuşmayan kayıt ⚠ ile gösterilir. Liste
  sohbet ya da depo üzerinden gelmez; öğretmen panelden yükler.

- → Ad kontrolü (PR bekliyor): kayıtta okul numarası birebir, ad listedekinden
  en çok 2 harf farklı olabilir. Türkçe harfsiz yazım (s/ş, i/ı…), büyük/küçük
  harf, fazla boşluk ve ad–soyad sırası fark sayılmaz. Karşılaştırma için
  adın sade biçimi sunucu sırrından türeyen anahtarla (AES-GCM) saklanır;
  öğrencinin yazdığı düz ad yalnız karşılaştırmada kullanılır. Uyuşmazlıkta
  hata listedeki adı göstermez. Daha önce yüklenen satırlara sade ad,
  öğretmen paneli açılınca tarayıcıdan bir kez eklenir.

### 3. Avatar seçimi
- Takma adlar "renk + hayvan": 16 renk × 16 hayvan = 256 ad.
- Kullanıcı avatar görsellerini gönderecek. Öneri: her hayvan için bir
  görsel (16 adet, ya da daha fazla hayvan eklenirse o kadar); renk, avatarın
  çerçevesi/arka planı olur. Böylece her takma adın kendine özgü görünümü
  olur ve 256 ayrı görsel gerekmez.
- Seçenek: öğrenci kayıtta hayvanını (avatarını) kendisi seçer, renk
  sunucuca atanır; takma ad yine benzersiz kalır.
- Avatar kartta, maç ekranında oyuncu adlarının yanında ve canlı
  masalarda görünür.
- → Karar (2026-12-20): öğrenci seçer. Kayıtın 3. adımında 16 hayvandan
  birini seçer, renk sunucuca boştakilerden verilir; ilk tur yayımlanana
  dek karttan "Avatarımı değiştir". Hayvanlar: Kartal, Turna, Tilki, Kaplan,
  Yunus, Baykuş, Ceylan, Panda, Kirpi, Kunduz, Kaplumbağa, Sincap, Leylek,
  Vaşak, Ahtapot, Penguen (Şahin, Atmaca, Martı çıktı: emojide Kartal ve
  Turna ile aynı görünüyordu). Görseller gelene kadar emoji.

### 4. Mobilde orantısız satırlar
- Yeni sayfada telefonda birkaç satırın orantısı bozuk. Kullanıcıdan
  ekran görüntüleri alınıp tek tek düzeltilecek (375 px ve iPhone Safari).

### 5. Maç ekranı (oyun testinden)
- ~~İmleç~~ → yapıldı: sıradaki rengin yarı saydam hayalet taşı.
- ~~Oyuncu panelleri~~ → yapıldı: masaüstünde tahtanın iki yanında geniş
  kartlar (avatar, takma ad, renk, büyük saat; sıradaki kart parlar);
  telefonda tahtanın üstünde yan yana. Avatarlar şimdilik hayvan emojisi;
  görseller gelince `views/tournament/avatar.js` içindeki IMAGES doldurulur.
- ~~Sohbet~~ → yapıldı: tahtanın altında.
- **Saat farkı (incelenecek):** aynı anda iki cihazda siyahın saati
  farklı göründü (kullanıcıda 19:25, Claude'da 18:19). İstemci geri sayımı
  cihaz saatine göre mi hesaplıyor, sunucu saatiyle fark düzeltilmiyor mu
  bakılacak. Gerçek süre sunucuda tutulduğu için sonucu etkilemez ama
  çocukları şaşırtır.

### 6. Oyun testi
- Masa 1: Lacivert Kunduz (siyah, kullanıcı) – Gümüş Baykuş (beyaz,
  Claude), 18.30. Sohbet çalışıyor ("Merhaba!", "İyi oyunlar!" iki tarafta
  da göründü).
- ~~Yasak hamle mesajı~~ → yapıldı (tahtada kırmızı işaret henüz yok): F7'ye intihar hamlesi sunucuca doğru reddedildi,
  ama ekranda İngilizce ham kod "SUICIDE" çıktı. Bütün hamle hata kodları
  (intihar, ko, dolu nokta, sıra sende değil…) çocuğun anlayacağı Türkçe
  cümleye çevrilmeli: "Buraya oynayamazsın: taşının hiç nefesi kalmaz."
  Mümkünse tahtada o nokta kısa süre kırmızı işaretlenmeli.
- ~~Pas onayı yok~~ → yapıldı (rakip pas verdiyse "oyun biter" uyarısıyla): "Pas" tek dokunuşta gidiyor. Çocuklar yanlışlıkla
  basabilir; iki pas oyunu sayıma götürdüğü için onay ya da geri alma
  süresi düşünülmeli.

- **Sayım itirazı:** iki pastan sonra kullanıcı sayımı kabul etmedi; E1/F1
  boşluğu açık kaldığı için sağ taraf kimseye yazılmıyordu. Oyuna dönüş
  yolu yoktu. → yapıldı: sayımda "Oyuna devam et" (oyuncu) ve "Oyuna devam
  ettir" (öğretmen, hakem incelemesinde de); iki pastan sonra "Alanlar
  sayım için henüz tamamlanmadı" kutusu, açık sınır noktaları ve tek
  nefesi kalan gruplar tahtada turuncu işaretlenir. Masa öğretmen
  panelinden "Siyah kazandı" ile kapatıldı.

### 7. Tur takvimi (kullanıcı kararı, 20 Aralık)
- 5 tur, her tur 2 gün. 1. tur 24 Aralık'ta başlar; her turdan sonra
  öğretmen sonraki turun 2 gününü açar.
- Oyun saatleri 18.00–22.00, yalnız tam saatler (18.00, 19.00, 20.00;
  20.00 maçı en geç 21.15'te biter). Öğrenci her tur için tam 3 saat
  işaretler (onay kutusu); eşleşme ortak saate göre yapılır (artık 5 turun
  hepsinde, `slotRounds: 5`, `slotPicks: 3`). Sunucu 3'ten fazlasını saklamaz.
- Eşleşme bir gün önce okul panosuna asılır: Canlı masalar → "Panoya
  yazdır" (adlarla ya da takma adlarla).
- → Yapıldı (PR bekliyor). Yapılacak (öğretmen): 1. tur için 24 ve 25
  Aralık'ı ve 18.00/19.00/20.00'ı açmak; öğrenciler kayıtta 3 saat seçer.

### 7b. Saat tercih sırası (2026-12-21)
- Öğrenci saatleri sırayla seçer: ilk dokunduğu 1. tercih. Eşleştirme ortak
  saatlerden iki oyuncunun sıra toplamı en küçük olanı seçer (eşitse en az
  yoğun); çift seçiminde de küçük bir ağırlığı var (PREF_W).
- Sırasız kaydedilmiş seçimler (ilk 42 kayıt) kartta "saatlerini yeniden seç"
  bildirimi alır; seçmezlerse eski seçimleri dokundukları sırayla kullanılır.
  Sonradan açılan saat de sıralı seçimi olanlara "Yeni açılan saat" diye
  duyurulur (slot.addedAt > seçim zamanı).
- Oyun aralığı 18.00–22.15: hazır saatlere 21.00 eklendi (bitiş 22.15).

## 7c. Hakem çağrısı bildirimi (2026-12-21)
- Maç sunucusu her değişikliği turnuvaya bildirir; yeni hakem nedeni
  (HELP_x, DISPUTE_x, REPETITION, NO_SHOW_BOTH) uyarı olur (son 100).
- Panel açıkken: 10 sn'de bir /api/teacher/alerts; yeni çağrıda üç bip ve
  üstte kırmızı şerit (masaya bağlantılı). Sekme gizliyse masaüstü bildirimi.
- Telefon: Web Push (RFC 8291/8292, server/src/webpush.js), dış kütüphane ve
  ücretli servis yok. iPhone'da önce "Ana Ekrana Ekle" gerekir (iOS 16.4+).
  Bildirimde öğrenci adı yok: masa, tur ve sorun türü. Anahtar: VAPID_JWK
  sırrı (`npm run secrets:prod` eksikse kurar). Abonelik en çok 10 cihaz;
  silinmiş abonelik (404/410) kendiliğinden düşer.

## 7d. Hakeme / öğretmene mesaj (2026-12-22)
- Öğrenci hazır bir sorun seçer (core/tournament/messages.js MSG_KINDS) ve
  isteğe bağlı en çok 200 harflik not yazar. "Başka bir sorun" not ister.
- Maç ekranında "Hakem çağır" artık bu pencereyi açar: mesaj masa/tur bilgisiyle
  gider ve masa hakem listesine alınır. Kartta "Öğretmenine yaz" maç dışı
  seçeneklerle çalışır.
- Sınır: 15 sn'de bir, günde 20 mesaj; kişi başı son 50 ileti saklanır.
- Öğretmen: "Mesajlar" sekmesi (gerçek ad tarayıcıda çözülür), hazır yanıtlar
  ya da kısa serbest yanıt. Panel şeridi okunmamış mesajı da gösterir.
- Telefon bildirimi: "✉️ Mesaj · N. masa" + sorun türü; ad ve not bildirimde
  yok. Mesaj hakemi de çağırdığı için aynı masanın HELP bildirimi 60 sn bastırılır.
- Öğrenci yanıtı maç ekranında (15 sn'de bir) ve kartında görür.

## 7e. Rakiple ortak maç saati teklifi (2026-12-22)

- Kullanıcı kararı: eşleşme duyurulunca oyuncular rakipleriyle anlaşıp turun günlerinde (perşembe/cuma) belirli bir dakika teklif eder (ör. 19.34). Aralık 18.00–21.00 (son başlangıç = 22.15 − 75 dk).
- Her oyuncunun tur başına **tek** teklif hakkı var. Reddedilirse sıra rakibe geçer; o da tek teklif yapabilir. Kabul edilen saat kilitlenir, oyuncu bir daha değiştiremez.
- Teklif en az 30 dk sonrası için verilir; saati geçen bekleyen teklif düşer. Eşleşmedeki saat gelene dek teklif/yanıt açıktır; anlaşma yoksa eşleşmedeki saat geçerli kalır.
- Günler, öğretmenin o tur için açtığı saatlerin günlerinden alınır.
- Kabulde maç masasının başlangıç saati ve "gelmeyen" bildirimi yeni saate kayar (MatchObject `/reschedule`, dışarıya kapalı iç yol).
- Öğretmen, başlamamış masanın maç ekranındaki "Maç saatini ata" kutusundan saati kesin olarak atayabilir; canlı listede "🤝 oyuncular anlaştı / saati öğretmen atadı / saat teklifi bekliyor" görünür.
- Kod: `core/tournament/timeDeal.js`; uçlar `POST /api/time-proposal`, `POST /api/time-response`, `POST /api/teacher/match-time`.

## 7f. Oyun kayıtları (SGF) ve rakip adı (2026-12-22)

- Kartta rakibin listedeki adı + şubesi görünür (kullanıcı kararı). Panel adları açıp `POST /api/teacher/shown-names` ile gönderir; sunucu `shown` anahtarında sunucu anahtarıyla şifreli tutar.
- SGF: `GET /api/teacher/games` (`?round=` / `?match=`; Worker yalnız bu yol için sorguyu iletir). Sonuçlar sekmesinde tur başına toplu dosya ve masa başına SGF; öğretmen maç ekranında "Bu oyunun SGF'sini indir". Hamlesiz masalar listelenmez. Kod: `core/tournament/sgf.js`. Öğrenci kartındaki Turlar listesinden yalnız kendi **bitmiş** oyununu indirir (`POST /api/sgf`; hükmen oyunlarda düğme yok, oyun sürerken 409).

## 7g. 1. tur sonrası düzeltmeler (2026-12-25)

1. turda masaların yaklaşık üçte birinde oyuncu gelmedi ve 15 "Rakibim gelmedi" mesajı geldi. Bu sürümde yapılanlar:

- **Gelmeyen akışı.** Maç ekranını açan oyuncu saat başladıktan sonra da kendiliğinden "geldi" sayılır, hamle sırası rakipte olsa bile. Önceden sırası gelmeyen oyuncu hamle yapamadığı için yanlışlıkla "gelmeyen" yazılabiliyordu. Bekleyen oyuncu "Rakibin henüz gelmedi; süresi biterse sen kazanırsın" bildirimini görür. Sonuçta renk yerine "Kazandın! / Bu oyunu kaybettin" yazar.
- **İkisi de kaybetti.** Karar ekranında üçüncü seçenek var: kazanan yok, hükmen, iki taraf 0 puan, SGF'de `RE[Void]`.
- **Sonuç düzeltme.** Öğretmen bitmiş masanın maç ekranında "Sonucu düzelt" ile kazananı değiştirebilir ya da "ikisi de kaybetti" yapabilir. Kapanmış turda da çalışır, gerekçe zorunludur. Puan tablosu yeniden hesaplanır, yayınlanmış eşleşmeler değişmez. Turnuva `final` olunca düzeltme kapanır.
- **Canlı masalar.** Üstte beş sayaç bulunur: oynanıyor, yardım, gelmeyen, bekliyor, bitti. Masalar şu gruplarda listelenir: Hemen bakın, Şu an oynanan, Saat başladı/oyuncu bekleniyor, Bekleyen, Biten. Her masada durum rozeti, iki oyuncunun "geldi" işareti ve saniye saniye işleyen saat görünür.
- **Tur yönetimi.** Tur yayındayken "Eşleşme oluştur" yerine "N. tur yayında: X masa, Y biten" yazar. Sıradaki tur, turun kapanma durumuna göre belirlenir.
- **Öğrenci kartı.** Galibiyet ve yenilgi sayısı, puan açıklaması, son turun sonucu ("Kazandın, rakibin gelmedi, 1 puan") ve sıradaki adım (saat seç / eşleşme bekleniyor) gösterilir.

## 7h. Turlar arası yeni kayıt (2026-12-28)
- Öğretmen kararı: 2. turda listedeki, henüz kaydolmamış öğrencilere son kez katılma hakkı.
- Öğrenci listesi sekmesinde "N. tur için yeni kayıt aç" kutusu: yalnız bir tur kapandıktan sonra, sonraki tur yayınlanmadan açılır.
- Liste kuralı ve ad kontrolü aynen sürer. Yeni kaydolan 0 puanla girer; geçmiş turların saatleri alınmaz.
- Sonraki turun eşleşmesi yayınlanınca kayıt kendiliğinden kapanır. Ana ekranda "son kayıt hakkın var" notu çıkar.
- Masa 7 ve 16, 28 Aralık'ta "İkisi de kaybetti (hükmen)" olarak düzeltildi.

## 7i. Oyun sonu yardımı, öğretmen sohbeti ve karttan mesaj (2026-12-29)
- **Pas sonrası rehber.** İlk pastan sonra iki oyuncu da "oyun sonu" kartını görür: sınırı açık noktalar (tahtada turuncu), tek nefesi kalmış gruplar ve rakip alanındaki ölü taş sayısı. Pas onay penceresi de açık noktaları sayar. Hamle yapılınca kart kalkar.
- **Sayım motoru.** İki pastan sonra ölü taşlar önceden işaretli gelir (`core/tournament/countAssist.js`: robotun tohumlu rastgele oyun sonları + bölge kuralı; aynı konum hep aynı öneriyi verir). Oyuncular taşa dokunarak değiştirir; sonuç yine iki onayla kesinleşir. Öğretmen sayım/itiraz ekranında "Sayım motoru: X puan önde" tahminini görür (açık sınırlar sahiplikle sayılır); karar yalnız kolaylaşır.
- **CPU düzeltmesi (aynı gün).** İlk sürüm robotun rastgele oyun sonlarını (pas başına ~300–480 ms CPU) kullanıyordu; sunucu ücretsiz planda istek başına ~10 ms CPU ile çalışır (aşılırsa Hata 1102). Motor etki haritası + bölge kuralına çevrildi: pas başına ~0,2 ms. Test, pas başına 2 ms sınırını denetler.
- **Masa sohbeti.** Öğretmen masa sohbetine kısa serbest yazıyla ya da hazır iletilerle katılır, oyuncuların bütün iletilerini görür. Oyuncular öğretmen iletisini "Öğretmen" adıyla, sarı şeritte görür; susturma onu gizlemez, bildirilemez. Öğrenciler yine yalnız hazır ifadelerle yazar (yeni: "Bence oyun bitti, pas veriyorum.", "Bence oyun bitmedi…", "Sınırda açık nokta var…", "Bu taşlar bence ölü.").
- **Karttan mesaj.** Öğretmenin maç ekranında iki oyuncu kartında "✉ Mesaj yaz" var; mesaj öğrencinin maç ekranındaki "Hakemle mesajların" kutusuna ve kartına düşer.

## 7j. Gelmeyenler kendi aralarında eşleşir (2026-12-29)

- Taslak, önceki turda maçına gelmeyenleri bulur: maç sayfasında "hazır" demeyen ya da hiç komut (hamle, pas, terk…) vermeyen oyuncu; öğretmenin "ikisi de kaybetti" dediği masada iki oyuncu da (`noShowPlayers`, `pairing.js`). Maçı kazanan gelmemiş sayılmaz: 1. turda sayfayı açınca kendiliğinden "hazır" yazılmıyordu (#63'ten önce).
- Eşleştirmede gelmeyen–gelen masasına puan farkından ağır ceza (`ABSENT_W`) verilir; eşleşen kişi sayısı ve ortak saat kuralı yine önce gelir. Aynı puanda bay önce gelenlere verilir.
- Öğretmen taslağında "gelmedi" etiketi ve kaç gelmeyen–gelmeyen masa oluştuğu görünür. Turlar arası yeni kayıtlar gelmeyen sayılmaz (önceki turda masaları yoktu).

## 7k. 2. turdan sonra saat eşleşmeden sonra belirlenir (2026-12-29)

- `slotRounds: 1`: yalnız 1. turda öğrenciler önceden saat seçti. 2. turdan sonra eşleşme puan ve tekrar kuralıyla yapılır (ortak saat aranmaz).
- Öğretmen eşleşmedeki saatleri açar (2. tur: cuma 20.00 ve cumartesi 20.00); masalar bu saatlere sırayla, eşit dağıtılır. Rakipler kartlarındaki "Rakibinle ortak maç saati" kutusundan birer teklif hakkıyla saat belirler (`timeDeal.js`); anlaşamazlarsa masanın saati geçerli kalır.
- Teklif günleri yayının ertesi gününden turun son gününe kadardır (`dealDays`; salı yayın → çarşamba–cumartesi), saat 18.00–21.00. Teklif ve yanıt masanın maç saatinden 30 dakika öncesine kadar açıktır (`dealClosesAt`).
- Öğrenciye kayıtta ve kartında sonraki turlar için saat seçimi gösterilmez; öğretmenin Kayıtlar listesi bu turlar için saat uyarısı vermez.

## 8. Dış değerlendirme (başka bir ajan, 20 Aralık)
Tavsiye niteliğinde değerlendirildi. Uygulananlar:
- Terimler: "Turnuvaya kayıt ol", "Oyuncu girişi", "Oyuncu kartım",
  "Maçları izle", "Turnuva kuralları", "Maçıma gir"; site menüsünde
  "Okul Turnuvası", ana sayfada geçmiş etkinlikler "Turnuva arşivi".
- Ana ekranda aşama kutusu (hazırlık, kayıt açık, kayıtlar bitti, tur
  sürüyor, tur bitti/sonraki tur günleri açıldı, tamamlandı); kayıt kapalıyken
  devre dışı düğme yerine oyuncu girişi öne çıkar; düğme yazıları okunaklı.
- Giriş: şifre yenileme alanları ayrı ekranda (eskiden `hidden` CSS ile
  ezildiği için görünüyordu — gerçek hata); alan bazlı Türkçe uyarılar;
  "Şifreyi göster"; Enter ile giriş.
- Kurallar: kısa öğrenci metni + "Ayrıntılı kurallar" + "Nasıl katılırım?".
- Maçları izle: "Canlı maçlar" ve "Tamamlanan maçlar" ayrı; bitmiş maçta
  kazanan ve gerekçe başta.
Ertelenenler: mobil ana sayfaya duyuru şeridi (ana sayfa tasarımına
dokunur, ayrıca konuşulmalı); seyirci için hamle inceleme düğmeleri;
genel puan durumu sayfası; öğretmen duyurusu.

## Pilot sonrası (unutulmasın)
- ~~Yeni turnuva kimliği~~ → yapıldı (20 Aralık): üretimde
  `TOURNAMENT_ID = "okul-2026-12"`; pilot verisi "pilot" kimliğinde ayrı
  kaldı. Öğretmen panelde ad şifreleme anahtarını yeniden oluşturacak;
  kayıt ancak o zaman açılır.
- Öğretmen giriş parolası ve doğrulama anahtarı 19 Aralık'ta sohbette ekran
  görüntüsüyle paylaşıldı: gerçek kayıtlardan önce
  `npm run secrets:prod -- --yeni-ogretmen` ile yenilenmeli.
- Turnuva sayfasında her değişiklikten sonra `npm run stamp-tournament`.

## Bu pilotta düzeltilenler
- #43 Öğretmen girişinde kilit/kalan hak mesajları, telefon girişi.
- #44 Parola kutularında "Göster" düğmesi.
- #45 Önbellek damgası: telefonlar eski sürümde kalmıyor.
