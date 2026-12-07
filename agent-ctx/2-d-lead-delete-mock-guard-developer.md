# Task 2-d — Lead Silme + Mock Veri Guard'ı (Lead Mining)

## Değiştirilen Dosyalar (yalnızca izinli 2 dosya)

1. `src/app/api/leads/[id]/route.ts` — DELETE endpoint eklendi (GET/PATCH korundu).
2. `src/components/maps/lead-mining-view.tsx` — tekil/toplu silme UI + mock guard.

Prisma şeması DEĞİŞTİRİLMEDİ. `/api/maps/search/route.ts` yalnızca OKUNDU (izin yok).

## DELETE Endpoint Sözleşmesi — `DELETE /api/leads/[id]`

- Auth: `getSession` + `requirePermission(user, 'leads.edit')` (PATCH ile birebir aynı; requireAuth içerir).
- Tenant: `lead.tenantId !== user.tenantId && role !== 'superadmin'` → 403 'Erişim reddedildi'.
- Görünürlük: `canAccessResource(user, lead.ownerId)` (PATCH deseni) → 403 'Bu leadı silme yetkiniz yok'.
- İş kuralı: `status === 'donustu'` (Prisma Lead.status enum değeri; şemada doğrulandı: yeni|iletisim|nitelikli|donustu|kaybedildi) → **409** + `'Dönüştürülmüş potansiyel müşteri silinemez'`.
- 404: lead yok. 401: oturum yok. 403: yetki/izin.
- Başarı: `db.lead.delete` (Activity.leadId onDelete: Cascade — aktiviteler şemadan otomatik silinir) → audit log `action:'delete', entity:'lead'`, before: tam kayıt (notes parse edilmiş) → yanıt **200 `{ success: true }`**.

## UI — tekil silme

- Maps Leadleri tablosu İşlem hücresinde Trash2 ikon butonu (yalnızca `canEditLeads` ve `status !== 'donustu'`; dönüştürülmüşlerde buton hiç görünmez → 409 sunucuda backstop).
- Kontrollü shadcn `AlertDialog` ("... kalıcı olarak silinecek. Bu işlem geri alınamaz."), `AlertDialogAction` destructive + `preventDefault` (mutasyon bitene dek açık), `apiDelete('/api/leads/'+id)` mutation, toast, refetch via `qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })` (mevcut convertMutation deseni), 409 mesajı toast'ta gösterilir.

## UI — toplu silme

- Toplu işlem çubuğuna (seçim + sahip/durum çubuğunun içine, canEditLeads gated) "Seçilenleri Sil" (outline, kırmızı) eklendi.
- Onay AlertDialog'ı; onayda seçili id'ler için `Promise.allSettled` ile paralel DELETE; başarı/başarısız sayacı toast (dönüştürülmüşler 409 ile reddedilir → "X kayıt silinemedi" notu); 0 başarıda error toast. Sonunda refetch + `clearLeadSelection()`.

## Mock (fallback) Guard — tespit yöntemi

- Taşıma: `POST /api/maps/search` yanıtında `provider: 'google'|'osm'|'fallback'` + fallback'te `notice` alanı; geçmiş kayıtlarında `MapsSearch.provider` kolonu (scrape job'ları 'google' yazar; eski POST kayıtları provider'i hiç yazmıyor → null).
- Güvenilir istemci tespiti: `src/lib/maps-mock.ts` mock üreticisi placeId'lere `mock_` öneki ekliyor → `isMockResult()` (placeId prefix) + `providerForResults()` (tüm sonuçlar mock ise 'fallback'). Bu, canlı yanıt, arşiv yükleme ve job reconnect akışlarının hepsinde çalışır.
- Uygulanan engeller (sonuçlar mock ise):
  - Sonuç listesi üstünde amber uyarı şeridi (role="alert"): "Bu sonuçlar çevrimdışı örnek verilerdir — gerçek işletme değildir, içe aktarılamaz." + kilitlenen aksiyonların listesi.
  - "Seçilenleri Lead Olarak Aktar" disabled + title "Örnek veri içe aktarılamaz"; alt çubuk metni amber "Örnek veri içe aktarılamaz".
  - Maps Leadleri tablosunda mock kökenli leadlerde (placeId `mock_*`) "Müşteriye Dönüştür" disabled + title/tooltip "Örnek veri içe aktarılamaz" (dönüşüm zinciri kesilir).
  - CSV/JSONL butonları disabled + title "Örnek veri dışa aktarılamaz"; handler'lar da early-return guard'lı.
  - Geçmiş (Son Aramalar) satırında `provider === 'fallback'` ise amber "Örnek veri" rozeti; arşivden mock yüklemede `toast.warning('Örnek veri arşivi yüklendi')`.
  - Harita paneli kaynak rozeti: mock yüklenince `provider` state'i 'fallback' → mevcut "Çevrimdışı örnek" rozeti otomatik görünür.

## Doğrulama

- `bunx tsc --noEmit` (yalnızca okuma): iki hedef dosyada 0 hata (kalan hatalar project dışı önceden var olan dosyalarda: mini-services, tool-results, scripts).
- dev.log: hata yok, tüm istekler 200.

## Notlar / sınırlar

- Sunucuda mock guard yok (import endpoint'i client-side guard'a bağlı) — sadece 2 dosya değiştirme izni olduğundan `/api/maps/import` tarafına mock_ reddi eklenemedi; gerekiyorsa ayrı task açılmalı.
- Eski POST `/api/maps/search` kayıtları provider'i DB'ye yazmadığından geçmişte mock işaretleme yalnızca sonuç yüklemesi anında (placeId önekiyle) tetiklenir.
