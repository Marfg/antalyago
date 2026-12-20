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

## Pilot sonrası (unutulmasın)
- Test verisi "pilot" turnuvasında kalıyor; kayıt silme yok ve 1. tur
  kullanıldı. Gerçek turnuva için `TOURNAMENT_ID` yeni bir değere alınıp
  sunucu yeniden dağıtılacak; öğretmen ad şifreleme anahtarını yeniden
  oluşturacak.
- Öğretmen giriş parolası ve doğrulama anahtarı 19 Aralık'ta sohbette ekran
  görüntüsüyle paylaşıldı: gerçek kayıtlardan önce
  `npm run secrets:prod -- --yeni-ogretmen` ile yenilenmeli.
- Turnuva sayfasında her değişiklikten sonra `npm run stamp-tournament`.

## Bu pilotta düzeltilenler
- #43 Öğretmen girişinde kilit/kalan hak mesajları, telefon girişi.
- #44 Parola kutularında "Göster" düğmesi.
- #45 Önbellek damgası: telefonlar eski sürümde kalmıyor.
