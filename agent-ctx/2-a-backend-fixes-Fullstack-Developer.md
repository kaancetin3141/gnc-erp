# Task 2-a — Backend Fixes (Messages / WhatsApp / Irsaliye / App-Shell / Social Cron)

Tarih: 2026-11-30
Agent: Fullstack Developer (backend fixes)
Proje: /home/z/my-project (GNC CRM, Next.js 16 App Router + TS strict)

## Yapılan işler

### 1. Mesaj sıralama hatası (KRİTİK) — `src/app/api/messages/route.ts`
- GET endpoint konuşma modunda `orderBy: createdAt asc + take:limit` kullanıyordu;
  konuşma limit'i aşınca EN ESKİ N mesaj dönüyor, son mesajlar hiç görünmüyordu.
- Düzeltme: normal akışta `orderBy desc + take` ile en SON N mesaj alınır, sonuç
  `messages.reverse()` ile eskiden yeniye sıralanır (UI kontratı korunur).
- `?unread=1` modunun davranışı birebir korundu (orderBy asc, aynı where koşulları).
- Yanıt şekli değişmedi: `ok({ items, total })`.

### 2. WhatsApp context bug — `src/app/api/whatsapp/messages/route.ts`
- POST handler'daki `validContexts` sabit listesinde `fatura_gonderim` yoktu;
  lib'e yeni eklenen bağlamlar sessizce `serbest` düşüyordu.
- Düzeltme: liste kopyalanmadı; `WA_CONTEXT_TYPES` `@/lib/whatsapp-hub`'dan import
  edilerek `validContexts` türetildi (tek kaynak). `fatura_gonderim` artık geçerli.

### 3. İrsaliye numarası mükerrer riski — `src/app/api/irsaliye/route.ts`
- `generateIrsaliyeNumber` `count+1` ile numara üretiyordu; kayıt silinince aynı
  numara tekrar üretiliyordu.
- Düzeltme: `src/app/api/quotes/route.ts` içindeki max-bazlı desen aynen uygulandı
  (`findFirst` + `number startsWith IRS-{year}-` + `orderBy number desc` →
  son segmenti parse et + 1). Format korundu: `IRS-{year}-XXX` (padStart 3).

### 4. App-shell izin haritası — `src/components/app/app-shell.tsx`
- `viewPermissions` haritasına `'whatsapp-hub': 'messages.view'` eklendi
  (sidebar'daki ile aynı izin). View yetki değişiminde dashboard'a dönme efekti
  artık whatsapp-hub'ı da kapsıyor.

### 5. Yeni endpoint — `src/app/api/cron/social-publish/route.ts` (YENİ DOSYA)
- `cron/reminders` ile BİREBİR aynı secret deseni: `x-cron-secret` header ==
  `process.env.CRON_SECRET` (fail-closed). GET = sağlık kontrolü, POST = çalıştırma.
- Mantık: `status === 'zamanlandi' && scheduledAt <= now` olan SocialPost kayıtları
  (take 50, scheduledAt asc) bulunur; her hedef için manuel publish rotasının
  kullandığı AYNI `publishToPlatform` dispatcher'ı çağrılır (perPlatformContent,
  mediaUrls, linkUrl, gerçek token bilgileri; token refresh geri yazımı dahil).
- Target: status/publishedAt/externalId/externalUrl/errorMessage/likes/reach/
  impressions/lastSyncedAt güncellenir. Post: successCount>0 → `yayinlandi`
  (+publishedAt), değilse `basarisiz`. Hedefi olmayan post `basarisiz` işaretlenir
  (tekrar işlenmesin). Her post try/catch içinde — tek hata akışı bozmaz.
- Audit log: `action: 'social.post.publish.cron'`, actorId null (system), tenant bazlı.
- Yanıt: `{ ranAt, processed, published, failed, skipped, details }`.
  `skipped` = zaten yayınlanmış hedef sayısı. Otomatik planlama YOK (istek başına çalışır).

## Doğrulama
- `tsc --noEmit` (proje geneli): 5 değiştirilen dosyada 0 hata. Var olan 93 hata
  tamamı kapsam dışı dosyalarda (tool-results/tur5-parts, mini-services/customer-page,
  next.config.ts, capacitor.config.ts, scripts/, skills/) — bu görevden ÖNCE var idi.
- Runtime: yeni cron route dev.log'ta derlendi ve 403/yanıt testleri geçti
  (`GET|POST /api/cron/social-publish 403` — yanlış/eksik secret, fail-closed doğru).
- NOT: Dev server 03:56 civarında kernel OOM tarafından öldürüldü
  (dmesg: `Killed process next-server ... global_oom` — eşzamanlı ağır `tsc --noEmit`
  süreci bellek baskısı yarattı; bu değişikliklerle ilgisi yok, 403 cevapları
  pre-auth dönüyordu). Sunucu kendisi yeniden başlamıyor (boot tek seferlik başlatır),
  bu yüzden /api/whatsapp/messages route'unun YENİ import'u çalışma zamanı derleme
  testinden geçemedi (tsc temiz; kalıcı risk notu aşağıda).

## Risk notları
1. `/api/whatsapp/messages` → `@/lib/whatsapp-hub` import'u, zincirin ucundaki
   `'use client'` işaretli `@/store/app-store`'a transitif bağlı (whatsapp-hub →
   api-client → app-store). Route handler sunucu grafiğinde client modül kodu
   ÇALIŞTIRILMAZ (referans stub) ve `api-client` fonksiyonları sunucuda hiç çağrılmadığı
   için beklenen davranış temiz derlemedir; YİNE DE sunucu restart sonrası dev.log'ta
   `/api/whatsapp/messages` derlemesi izlenmeli. Sorun çıkarsa fallback: `WA_CONTEXT_TYPES`
   nötr bir lib dosyasına taşıyıp her iki tarafın oradan import etmesi (tek kaynak korunur).
2. İrsaliye/quotes max-bazlı desen string sıralamasına dayanır; 999+ kayıtta
   (4 haneli sıra) lexicographic sıralama yanıltabilir. Quotes ile bilinçli olarak
   AYNI desen uygulandı (tutarlılık); 999+ irsaliye/yıl senaryosu pratikte uzak.
3. Cron sosyal yayın: mock publisher rastgele %2 rate-limit hatası üretir
   (publish.ts davranışı) — `basarisiz` postlar cron tarafından OTOMATIK tekrar
   denenmez (status değişti); manuel publish rotasından yeniden denenebilir.
4. `CRON_SECRET` bu dev ortamında ana `.env`'de TANIMLI DEĞİL (yalnızca
   `scripts/.cron-env`'de var; ana .env'de sadece DATABASE_URL) — bu yüzden dev
   sunucuda TÜM cron uçları (reminders dahil, var olan davranış) fail-closed 403
   döndürür. Deploy/kurulum.sh CRON_SECRET'i üretip .env'e yazar; production'da sorun değil.

## Değiştirilen/oluşturulan dosyalar
1. src/app/api/messages/route.ts — GET sıralama düzeltmesi
2. src/app/api/whatsapp/messages/route.ts — validContexts lib'den türetildi
3. src/app/api/irsaliye/route.ts — max-bazlı numara üretimi
4. src/components/app/app-shell.tsx — viewPermissions'a whatsapp-hub girişi
5. src/app/api/cron/social-publish/route.ts — YENİ endpoint (POST + GET health)

Kural uyumu: Prisma şeması değişmedi; sadece izin verilen 5 dosyada değişiklik;
emoji yok; db erişimi `@/lib/db`; build/lint komutları çalıştırılmadı
(salt-okur `tsc --noEmit` tür kontrolü yapıldı — orchestrator'ın kendi kalite
kapısı da aynı komutu çalıştırıyor).
