# Task 2-g — Giderler/Kasa/İK UI İyileştirmeleri (arama, tarih filtresi, onay diyaloğu, CSV, demo veri)

## Değiştirilen Dosyalar (yalnızca izinli 5 dosya)

1. `src/app/api/expenses/route.ts` — GET'e `search` parametresi eklendi.
2. `src/app/api/cash/accounts/[id]/route.ts` — PATCH'e `currency` güncelleme desteği eklendi (beyaz liste: TRY/USD/EUR/GBP).
3. `src/components/expenses/expenses-view.tsx`
4. `src/components/cash/cash-tab.tsx`
5. `src/components/hr/hr-view.tsx`

Prisma şeması DEĞİŞTİRİLMEDİ. `/api/cash/accounts/route.ts` (liste) ve `/api/cash/transactions/[id]/route.ts` yalnızca OKUNDU (izin yoktu).

## A) Giderler

- **Arama**: Açıklama/kategori/tedarikçi/fatura no içinde arar; API tarafında mevcut where yapısına `where.OR` + SQLite `contains` deseniyle (`hr/employees` deseni) eklendi. React Query key'e `search` dahil.
- **Tarih aralığı**: İki date input (başlangıç/bitiş) + hızlı seçim butonları: Bu Ay / Geçen Ay / Son 90 Gün / Tümü (`quickRange` yardımcıları, yerel YYYY-MM-DD). Manuel tarih seçimi `custom` dönem anahtarına düşer, buton aktif durumu vurgulanır. `startDate`/`endDate` API'de zaten destekliydi (doğrulandı) — özet kartlar (Toplam Gider, kategori kırılımı) API'nin filtreli yanıtından hesaplandığı için otomatik filtreye uyar. Limit davranışı (200) korundu, sayfalama eklenmedi.
- **Silme onayı**: Satır silme butonu artık shadcn `AlertDialog` onayı açar ("... kalıcı olarak silinecek. Bu işlem geri alınamaz."), onayda `apiDelete` + toast + invalidate.

## B) Kasa

- **Dönem filtresi**: Hareket araç çubuğuna dönem Select'i (Bu Ay / Bu Hafta / Son 30 Gün / Tümü, varsayılan Bu Ay). `periodRange` yardımcıları Pazartesi başlangıçlı hafta dahil; `startDate`/`endDate` API'ye gönderilir (API'de zaten destekliydi). Özet kart başlıkları dinamikleşti: "{Dönem} Geliri / {Dönem} Gideri" ("Tümü" seçiliyken "Tüm Dönem ..."). Query key'e dönem dahil.
- **Hesap düzenle**: Kart üzerine kalem ikonu → diyalog (ad + tip + para birimi). PATCH `/api/cash/accounts/[id]`'e `currency` alanı eklenmediği için route'a (izinli dosya) doğrulamalı `currency` güncellemesi eklendi; PATCH'in desteklediği diğer alanlar (archived, initialBalance) route'ta aynen korundu. Kayıtta hesap + hareket query'leri invalidate edilir (hesap adı hareket listesinde göründüğü için).
- **Arşivle**: Kart üzerine arşiv ikonu + AlertDialog onayı → `PATCH { archived: true }` + toast ("Arşivlenen hesaplar listede görünmez...").
- **Sil**: Kart üzerine çöp ikonu + AlertDialog onayı. API davranışı okundu: hareketi olmayan hesap gerçekten silinir (`{ deleted: true }`), hareketi olan hesap otomatik ARŞİVLENİR (`{ archived: true, message }`) — yanıt tipi kontrol edilip mesajla `toast.warning` veya başarı toast'u gösterilir.
- **CSV dışa aktarma**: Hareket araç çubuğuna "CSV" butonu (istemci tarafı, `toCSV`+`downloadFile`, `expenses-view` deseni). Sütunlar: Tarih, Tip, Kategori, Açıklama, Hesap, Tutar, Kaynak (`refType` → etiket haritası: Manuel/Transfer/Gider (oto)/Fatura (oto)/POS Satış (oto) vb.). Aktif filtre/dönemdeki liste dışa aktarılır.
- **Hareket düzenleme (B4)**: `PATCH /api/cash/transactions/[id]` YOK (yalnızca DELETE var — route okundu). Görev gereği yeni endpoint YAZILMADI, düzenleme UI'ı eklenmedi. Hareket silme (manual/transfer) artık `confirm()` yerine AlertDialog onayıyla çalışır; transfer için "iki hesaptaki hareketler birlikte silinir" uyarısı içerir.

## C) İK

- **Örnek veri yükle**: `POST /api/hr/demo` (route okundu; `hr.manage` yetkisi ister, personel varsa 409). Buton ("Örnek Veri Yükle") yalnızca `canManage = hasPermission(user, 'hr.manage')` olanlara VE personel listesi boşken (arama/durum filtresi yokken) üst aksiyon çubuğunda görünür → AlertDialog onayı → `apiPost` → toast → `hr-employees`/`hr-leaves`/`hr-shifts` invalidate. Boş durum metni de `canManage` için demo seçeneğini anar.
- **Bordro CSV**: Personel sekmesi aksiyonlarına "Dışa Aktar" (Ad Soyad, Pozisyon, Departman, Telefon, E-posta, İşe Giriş, Aylık Maaş, Durum → `personel-bordro.csv`), mevcut (filtreli) liste verisi kullanılır.
- **İzin CSV**: İzin sekmesi aksiyonlarına "Dışa Aktar" (Personel, Pozisyon, İzin Tipi, Başlangıç, Bitiş, Gün Sayısı, Gerekçe, Durum, Karar Notu → `izin-talepleri.csv`).
- **Vardiya düzenleme**: Görev gereği dokunulmadı (kapsam dışı).

## Doğrulama

- `bunx tsc --noEmit` (salt okunur): değiştirilen 5 dosyada 0 hata (kalan hatalar kapsam dışı önceden var olan dosyalarda: mini-services, tool-results, scripts, capacitor.config vb.).
- dev.log: derleme hatası yok, tüm istekler 200.
- Build/lint/dev başlatma YAPILMADI (görev kuralı).

## Notlar / sınırlar

- **Arşivden çıkar (unarchive) UI'a bağlanamadı**: PATCH `archived: false` destekliyor ancak arşivli hesaplar `GET /api/cash/accounts` tarafından (`archived: false` filtresi) hiç listelenmiyor; o route bu görevde değiştirme İZNİ olmayan dosya listesinde. Bu nedenle arşiv tek yönlü (gizle) olarak çalışıyor; "arşivlenenleri göster/çıkar" için ayrı görev gerekir (route'a `includeArchived` paramı + UI).
- Giderler özeti API'nin `take: limit` (200) sonrası kalan kayıtları toplamaz (önceden var olan davranış, görev gereği korundu).
- Hesap para birimi değişiminde mevcut hareket tutarları eski para biriminde kalır (şema/değer dönüşümü kapsam dışı).
