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

## Veri
- **Migration ve `user_version` aynı transaction'da** (`src/lib/dbMigrate.ts`). Ayrıyken yarıda kesilen
  `ALTER TABLE`, sonraki açılışta "duplicate column" ile uygulamayı kilitliyordu.
- **Yedekten dönüş**: aday kopyada bütünlük denetimi, sonra yer değiştirme; yarıda kesilirse açılışta
  toparlanır (`dbSwap.ts`). Değişim sürerken `getDb()` bekler. Bulutta daha yeni silme kaydı varsa geri
  yüklenen satır yine silinir → "Silinenler de dönsün" seçeneği satırları yeniden damgalar.
- **Su terazisi kullanıcıya bağlı değil** (ortak `engine.ts`). Mobil, sahibi `resonance.syncOwner`
  anahtarında tutar ve hesap ya da proje değişince ilk senkron yönünü yeniden sorar (`syncControl.ts`).
- **`syncNow` hata fırlatmaz.** Sonuç `syncOutcome()` ile okunur.

## Arayüz
- **Uzun listede satır yüksekliği sabit** (`listLayout.ts`): `TrackRow`'a satır eklenirse yükseklik hesabı da
  değişmeli, yoksa hızlı kaydırma ve "çalana git" yanlış yere gider.
- Medya bildirimindeki kartı sistem çizer. Oy sonucu yalnız dolu başparmak ve sanatçı satırındaki kısa
  metinle gösterilebilir; özel animasyon yok.

## Derleme ve depo
- `mobile/.npmrc` `legacy-peer-deps=true` olmadan `npm ci` ERESOLVE verir.
- `npx patch-package` yamaya `android/build` çıktısını da alabilir (11 bin satır). `check.py` denetler;
  yama yeniden üretilince bu dosyaları çıkar.
- Sürüm öncesi: `cd mobile && npm run check` (tip, lint, proje kuralları, testler; ~10 sn).

## Gerçek telefonda DENENMEDİ
Uyanık görevin pil maliyeti, HyperOS medya kartının görünümü, ağın çalarken kopup gelmesi, hesap ve ilk
senkron akışları, masaüstünü telefondan kumanda.
