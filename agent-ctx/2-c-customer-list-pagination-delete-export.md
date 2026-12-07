# Task 2-c: Müşteri Listesi — Sayfalama, Silme, CSV Export

## Kapsam
- Yalnızca `src/components/customers/customer-list.tsx` değiştirildi.
- `src/app/api/customers/route.ts` DEĞİŞTİRİLMEDİ: GET handler zaten `offset`/`limit` destekliyor ve yanıtta `items` + `total` + `limit` + `offset` dönüyor (route.ts satır 96-119). Backend değişikliği gerekmedi.
- Prisma şeması dokunulmadı.

## 1. Sayfalama
- Sabit `limit=100` kaldırıldı; `page` (default 1) ve `pageSize` (default 25) state'leri eklendi.
- `params` memo artık `limit=String(pageSize)` ve `offset=String((page-1)*pageSize)` üretiyor → React Query key (`qk.customers(params)`) offset+limit'i otomatik içeriyor.
- Tablo altına sayfalama barı: sayfa boyutu seçici (25/50/100), Önceki/Sonraki (ChevronLeft/Right), `{page} / {maxPage}` göstergesi, `{offset+1}-{...} / Toplam {total} müşteri` aralık göstergesi, isFetching spinner'ı korundu.
- Filtre/arama değişince sayfa 1'e döner: arama input, arama temizle, tür chip'leri, sektör, şehir, ilçe, ülke, segment, durum, sorumlu, iletişimsiz toggle, filtre temizle — tüm setter'larda `setPage(1)` çağrılıyor (effect-tabanlı reset yerine çift fetch engellemek için doğrudan setter'larda).
- Kayıt azalınca (ör. son sayfadaki tek kayıt silinince) `useEffect` ile `page` clamp'lenir (`page > maxPage → setPage(maxPage)`).
- Sayfa boyutu değişince sayfa 1'e döner.

## 2. Müşteri Silme
- İzin anahtarı doğrulandı: `customers.delete` (`src/lib/rbac.ts` satır 24/262, `src/types/index.ts` satır 23). `hasPermission(user, 'customers.delete')` → `canDelete`.
- DELETE API izni okundu (`src/app/api/customers/[id]/route.ts` DELETE → `requirePermission(user, 'customers.delete')`); UI tam olarak aynı izni zorunlu kılıyor.
- Satır action dropdown'ına (mevcut menünün altına) kırmızı "Sil" öğesi eklendi — yalnızca `canDelete` ise render edilir.
- `useMutation` + `apiDelete('/api/customers/'+id)`; başarıda `toast.success('Müşteri silindi')` + `invalidateQueries(['customers'])` (liste refetch) + `['dashboard']`; hatada `toast.error(e.message)`.
- Silme öncesi shadcn AlertDialog onayı: müşteri adı + "bağlı tüm kayıtlar (kişiler, aktiviteler, fırsatlar, görevler ve notlar) kalıcı olarak silinecek" uyarısı; pending durumunda butonlar disabled, "Siliniyor..." metni. (tasks-view.tsx'teki mevcut AlertDialog deseni ile aynı stil.)

## 3. CSV Dışa Aktarma
- `handleExport` artık mevcut sayfadaki `customers` dizisi yerine aktif filtrelerle yüksek limitli tek istek atıyor: `params` + `limit=5000, offset=0` → tüm eşleşen kayıtlar CSV'ye yazılıyor.
- İstek sırasında buton `disabled={exporting}` + ikon pulse; boş sonuçta hata toast'u; fetch hatasında mesaj toast'u.

## Geriye Dönük Uyumluluk (API)
- `GET /api/customers` zaten `offset`/`limit` query param'larını parse ediyor (`parseInt(... || '50')` / `|| '0'`) ve yanıt `{ items, total, limit, offset }` — frontend'in kullandığı tüm alanlar (`items`, `total`) aynen korundu. Parametre verilmezse varsayılanlar (limit=50, offset=0) eski davranış. Bu yüzden route.ts'te değişiklik gerekmedi; `total` alanı zaten mevcut olduğu için frontend `total`'ı doğrudan kullanıyor.

## Doğrulama
- `bun run lint` → temiz (0 hata).
- `tsc --noEmit` → `src/components/customers` altında 0 hata (dizindeki diğer hatalar task dışı dosyalarda önceden var: mini-services, scripts, tool-results).
- dev.log: GET / 200 — derleme/render hatası yok.

## Notlar
- Silme sonrası liste invalidate ile refetch edilir; boş kalan sayfa clamp effect ile önceki sayfaya çekilir.
- Sayfalama barı `total === 0` iken kontrol kısmını gizler, yalnızca "Kayıt bulunamadı" gösterir.
