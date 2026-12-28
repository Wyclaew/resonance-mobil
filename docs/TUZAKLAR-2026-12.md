# 2026-12 turunda bulunan tuzaklar

Yalnız ölçülen ya da testle yakalananlar. "Emülatör" = Android 16 arm64, sentetik ses dosyaları,
senkron oturumu kapalı. Gerçek telefonda denenmeyenler en sonda.

## Ses
- **Arka planda JS zamanlayıcısı durur.** RN, ekran kapalıyken `setTimeout`/`setInterval`'ı yalnız
  çalışan bir HeadlessJsTask varken işletir. `src/audio/awake.ts` çalma niyeti ya da indirme sürerken
  böyle bir görev tutar. Emülatörde ekran kapalıyken 1000 ms'lik zamanlayıcı 1002 ms'de döndü.
- **Ses geçişi ve uyku sayımı yerelde.** 180 ms'lik kısma, uyku zamanlayıcı ve parça kazancı
  `MusicService` / `BaseAudioPlayer` içinde (track-player yaması). JS'ten `setVolume` çağırma:
  `scripts/check.py` bunu reddeder. Kazanç parçayla birlikte taşınır ve yeni parçanın ilk anında uygulanır.
- **`pause()` ses kısılınca biter.** Dönen iş beklenmezse arkasından gelen `reset()` kısmayı yarıda keser.
- **Çevrimdışıyken "sonraki" → ekranda yeni şarkı, kulakta eskisi.** Yeni parça yüklenemeyince eski ses
  çalmayı sürdürüyordu → `engine.silenceStale()`. `keepAlive`, motorda parça yokken gelen "durakladı"
  olayını sistem duraklatması SAYMAZ; saysaydı uyanık görev bırakılır ve bağlantı bekleyişi de dururdu.
- **Bağlantı beklerken duraklatma yok sayılıyordu.** `whenOnline` geri çağrıları `wantsPlayback()` ister;
  yoksa uyku zamanlayıcı dolduktan sonra ağ gelince müzik gece yeniden başlardı.
- **Uzaktan PLAY `toggle` değildir.** Çalarken gelen ikinci PLAY müziği durduruyordu (`service.ts`, `playOnly`).
- **`current` sesten önce değişir.** Dokunulan şarkının adresi çözülene dek kulakta eskisi çalar. Dinleme
  konumunu yalnız `usePlayerStore.ts` → `heard()` verir; doğrudan `getProgress()` okuyan yol, eskisinin
  süresini yeni şarkıya yazar.
- **Kaynak kopunca `reconnect(konum)`.** `next("error")` şarkıyı bırakır; o yalnız parça bozuksa doğrudur.
- **`whenOnline` 10 dakikadan sonra yoklamaz,** yalnız ağ olayını dinler. Her denemede kilidi uzatmak
  çevrimdışı telefonu gece boyu uyanık tutuyordu.
- **Oynatıcı kuyruğu bir an bile boş kalmasın.** `reset` + `add` kullanma, `TrackPlayer.load` (yamalı) kullan.
  Kuyruk boşalınca media3 bildirimi kaldırıp servisi ön plandan çıkarır; ekran kapalıyken Android 12+ geri
  dönüşü reddeder (`ForegroundServiceStartNotAllowedException`), uyanık kilitler `DISABLED` olur ve müzik durur.
  Denemek için: `dumpsys deviceidle force-idle deep`, sonra akışa 403 döndür.
- **Şarkı bitince uyanık kilidi de biter.** ExoPlayer kilidi yalnız çalarken tutar (ölçüldü: bitiş ile yeni
  parçanın yüklenmesi arasında hiçbir kilit yok). `startAt` ve kuyruk sonu beslemesi `holdCpu("load")` alır.
  Yerel kilit tektir: doğrudan `Extractor.holdCpu` çağırma, `lib/cpuHold.ts` nedenleri birleştirir.
- **Sıradakinin hazırlığı yalnız ağ hatasında yeniden denenir** (`PREPARE_RETRY_MS`). Bozuk parçayı denemek her
  seferinde alternatif araması demektir.
- **Bekleyen iş bitince durumu yeniden sor.** Öneri beslemesi ve ağ hatası saniyeler sürer; o arada kullanıcı
  duraklatmış ya da başka şarkı seçmiş olabilir (`startSeq`, `pauseCount`, `stillAsked`).
- **Sıradakileri baştan kuran her yol kuyruk neslini artırır** (`epoch`). Saniyeler süren öneri, başladığı nesil
  geçtiyse uygulanmaz; yoksa geç biten Keşfet o arada seçilen şarkıyı eziyordu. `leaveCurrent` ve
  `replaceUpcoming` bunu yapar; yeni bir yol yazarsan onları kullan.
- **Wi-Fi'da sıradaki 4 şarkı önden iner** (`PREFETCH_AHEAD`, `useDownloadStore.prefetch`). İlki hemen, ötekiler
  15 sn sonra. Emülatörde ölçüldü: ağ kesilince ekran kapalıyken 5 şarkı kesintisiz çaldı.
- **Süreç ölünce servis arayüzsüz yeniden doğar** (START_STICKY, boş niyet). Açılışın arayüzden bağımsız kısmı bu
  yüzden `lib/boot.ts`'te; `_layout.tsx`'e ses ya da veri açılışı ekleme. `audio/recover.ts` son 5 dakikada
  çalıyorsa sürdürür, değilse servisi kapatır.
- **Yerel `AsyncFunction` tek iş parçacığında sırayla koşar.** Ağ bekleyen her yeni köprü işlevine
  `.runOnQueue(io)` ekle (`ResonanceExtractorModule.kt`); yoksa dokunulan şarkı radyonun arkasında bekler.

## Veri
- **Migration ve `user_version` aynı transaction'da** (`src/lib/dbMigrate.ts`). Ayrıyken yarıda kesilen
  `ALTER TABLE`, sonraki açılışta "duplicate column" ile uygulamayı kilitliyordu.
- **Yedekten dönüş**: aday kopyada bütünlük denetimi, sonra yer değiştirme; yarıda kesilirse açılışta
  toparlanır (`dbSwap.ts`). Değişim sürerken `getDb()` bekler. Bulutta daha yeni silme kaydı varsa geri
  yüklenen satır yine silinir → "Silinenler de dönsün" seçeneği satırları yeniden damgalar.
- **Su terazisinin sahibini motor tutar** (`sync.owner`, masaüstü `eab68a4`+). `resonance.syncOwner` yalnız
  geçiş önlemi: motor, sahibi yazılmamış eski veriyi o an girilen hesaba ait sayar (`syncControl.ts`).
- **"Geri yüklenen kazansın" yalnız silinmiş üyeliğin `added_at`ini ilerletir.** Hepsini ilerletmek zevk hesabını
  ve "eklenme" sıralamasını bozuyordu (1.1.0'da öyleydi).
- **`syncNow` hata fırlatmaz.** Sonuç `syncOutcome()` ile okunur.

## Masaüstü çekirdeği
- **Klasörden değil commit'ten eşitle:** `gen-migrations.py --ref <commit>`, sonra `sync-core.py --ref <commit>`.
  Klasörden okumak, masaüstünde o an yarım duran işi de alırdı.
- **Öğrenme kuralı mobilde yazılmaz.** `src/lib/learning/`, `docs/LEARNING.md` ve `mobile/test/fixtures/learning/`
  masaüstünden bayt bayt gelir; `test/learning.test.mjs` aynı örnekleri koşar. Kural değişecekse masaüstünde
  değişir, `LEARNING_VERSION` artar, iki depo birlikte yayınlanır.
- **"Önerme" işaretleri ayar satırıdır** (`rec.snooze.*`, `playlist.block.*`, `playlist.prior.*`) ve senkronlanır.
  Telefonun eski yerel kayıtlarını `recBlocksMigrate.ts` bir kez taşır.
- **Uzaktan oyda `payload` düz parça kimliğidir.** Masaüstü onu çalan parçanın kimliğiyle karşılaştırır;
  JSON gönderilirse her oy sessizce yok sayılır (`remoteControl.ts`).
- **`recordPlay`'e kaynağı ver:** liste kimliği, `{ isRec, seedArtist }` ve bağlam. Akıllı liste `smart:<id>`,
  sanatçı `artist:<ad>` adıyla çalınmalı; yoksa kendi listeni dinlemek genel zevke sayılır
  (kural: `tasteCore.ts` → `playWeight`).
- **Liste tarzı `playlists.style_json`'dadır**; yalnız `savePlaylistStyle` ile değiştir. Eski yerel tarzlar ilk
  başarılı senkrondan sonra, bulutta tarz yoksa bir kez taşınır (`playlistStyleSync.ts`).
- **Masaüstü `i18n.ts`'ten anahtar silebilir;** `tsc` yakalar. Telefonda hâlâ gösterilen metni `i18n.mobile.ts`'e
  `m.` önekiyle taşı, kopyayı düzenleme.
- **Söz köprüsü ağ hatasında fırlatmalı.** Boş dönerse ortak `lyrics.ts` "söz yok" diye 30 gün saklar.

## Öğrenme girdileri
- **Dinlemenin etiketi çaldığı ana aittir.** Filtre, liste ve tarz durumu ÇIKIŞTA okunursa yanlış yazılır: filtre
  seçince bırakılan sıradan Keşfet şarkısı "filtreli" sayılıyordu (zevke 1 yerine 0,2). İşaret öneriyle
  birlikte durur (`QueueItem.filtered`); `false` de yazılır, yoksa yeniden açılışta kayıtlı filtreden tahmin edilir. Telefonun eski kayıtlarında en çok 27 / 890 satır etkilenmiş olabilir (üst sınır).
- **Motorda olmayan şarkının da dinlenmiş kısmı olabilir** (kapanıştan dönen, bağlantı bekleyen): `pendingStartMs`,
  ama yalnız bu telefonda çaldıysa (`audio/heardAt.ts`). Devralınan şarkının konumu başka cihazın dinlemesidir. Kuyruğu değiştiren her yeni yol önce `leaveCurrent()` çağırmalı; "başka cihazdan devam"
  çağırmıyordu ve telefondaki dinleme kayboluyordu.
- **Dinlemenin saati son ilerleme olayıdır, çıkış anı değil.** Gece duraklatılıp sabah geçilen şarkı sabahın
  dinlemesi ve oturum modu sayılıyordu. Saat `resumeState` / `resumePos` içinde de saklanır.
- **"Bitti" olayı bitiş kanıtı değildir.** Yeniden bağlanma hakkı tükenince yarıda kalan şarkı tamamlanmış
  yazılıyordu; artık çalma hatası sayılır (yarısı dinlendiyse yazılır, cezası yoktur).
- **Arayüzsüz doğan servis yalnız `boot.ts`'i koşar.** Kuyruk kararının okuduğu her bellek kopyası (liste tarzı gibi)
  orada yüklenmeli, `startup.ts`'te değil.
- **`sortAhead` telefonda bilerek kullanılmıyor** (masaüstü `74bd3ca`: bekleyen önerileri yeniden dizme). Masaüstünün
  benzetimi telefonun 10 şarkılık kuyruğuyla koşuldu (24 tekrar): tamamlama farkı, Keşfet sık yenilenirse +0,011 ile
  +0,019 arası (dört dinleyiciden ikisinde belirsiz), hiç yenilenmezse +0,003 ile +0,006 (hepsinde belirsiz). Kısa
  kuyruk yeni tepkiyi zaten çabuk duyurur. Kuyruk hedefi büyütülürse yeniden ölç.

## Arayüz
- **Hermes'te düzenli ifade pahalı.** 66 bin `artistKey` çağrısı 0,5-2,3 sn donma demek (ölçüldü). Uzun döngüde ad
  kimliği hesaplayacaksan sonucu sakla ya da ortak çekirdektekini kullan. Masaüstü `e74ea53` sonrası, radyodan
  sonra 5 öneri toplam 0,2-0,3 sn duraklatıyor (öncesi aynı emülatörde 4-10 sn).
- **Uzun listede satır yüksekliği sabit** (`listLayout.ts`): `TrackRow`'a satır eklenirse yükseklik hesabı da
  değişmeli, yoksa hızlı kaydırma ve "çalana git" yanlış yere gider.
- Medya bildirimindeki kartı sistem çizer. Oy sonucu yalnız dolu başparmak ve sanatçı satırındaki kısa
  metinle gösterilebilir; özel animasyon yok.

## Derleme ve depo
- `mobile/.npmrc` `legacy-peer-deps=true` olmadan `npm ci` ERESOLVE verir.
- `npx patch-package` yamaya `android/build` çıktısını da alabilir (11 bin satır). `check.py` denetler;
  yama yeniden üretilince bu dosyaları çıkar.
- Sürüm öncesi: `cd mobile && npm run check` (tip, lint, proje kuralları, testler; ~10 sn).

## Açıklanamayan
- 2026-12-27, emülatör: Keşfet çalarken "sonraki"den sonra JS yaklaşık 1,5 dakika neredeyse ilerlemedi, 45 sn'lik
  yükleme bekçisi toparladı. Biri birebir, üç tekrarda (15 geçiş) yinelenmedi; bilgisayar o an çok yüklüydü ama neden
  KANITLANMADI. Telefonda görülürse hata raporundaki "yükleniyor — yeniden deneniyor" satırına bak.

## Gerçek telefonda DENENMEDİ
Uyanık görevin pil maliyeti, HyperOS medya kartının görünümü, ağın çalarken kopup gelmesi, hesap ve ilk
senkron akışları, masaüstünü telefondan kumanda.
