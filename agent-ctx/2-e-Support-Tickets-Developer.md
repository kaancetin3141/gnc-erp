# Task 2-e — Destek Talepleri Modülü Düzeltmeleri (GNC CRM)

Tarih: 2026-02-06
Kapsam: Destek talepleri (Ticket) modülü — kod üretimi, PATCH izin modeli, UI izin bazlı görünürlük, müşteri/atanan seçicileri, silme + örnek veri akışı.

## Değiştirilen Dosyalar

1. `src/app/api/tickets/route.ts`
   - `generateTicketCode(tenantId)` eklendi: `count+1` KALDIRILDI. Quotes modülündeki CRM-2 max-bazlı deseni uygulandı — tenant kapsamında `TRK-` önekli kodlar `code: 'desc'` sıralı son 20 kayıt taranır, sayısal soneklerin en büyüğü +1 (`TRK-XXXX` formatı korundu). `@@unique([tenantId, code])` çakışması silme sonrası artık mümkün değil. NaN sonekleri atlanır (beklenmedik kodlara dayanıklı).
   - POST'a `assigneeId` tenant doğrulaması eklendi (customerId doğrulamasıyla aynı desen; geçersiz id artık 500 FK hatası değil 404 döner).

2. `src/app/api/tickets/[id]/route.ts`
   - PATCH izin modeli yumuşatıldı (`tickets.manage` şartı kaldırıldı):
     - `tickets.view` + (talebin ATANANI veya OLUŞTURANI veya OLUŞTURANIN YÖNETİCİSİ) → yalnızca `status` güncelleyebilir. Yönetici olmayan başka alan gönderirse 403 "Yalnızca talebin durumunu güncelleyebilirsiniz".
     - `tickets.manage` → tüm alanlar (status, priority, assigneeId, customerId, subject, description) + DELETE.
   - PATCH'e `customerId` desteği EKLENDI (manage alanı; tenant doğrulamalı) — UI düzenleme diyaloğu buna bağlandı.
   - PATCH'te `assigneeId` artık tenant doğrulamalı.
   - `existing` sorgusu `createdBy: { select: { id, managerId } }` include ediyor (yönetici ilişkisi kontrolü için).
   - GET ve DELETE değişmedi (DELETE hâlâ `tickets.manage`).
   - Not: Yorum ekleme ayrı uçta (`POST /api/tickets/[id]/comments`) ve zaten `tickets.view` ile açık — değişiklik gerekmedi.

3. `src/components/support/support-tickets-view.tsx` (tam yeniden düzenleme)
   - `useAppStore` + `hasPermission` ile izin bazlı görünürlük (`canManage`, `canPickCustomer`).
   - Satır: durum seçici HERKESE açık; öncelik seçici ve satır işlem menüsü (Talebi Sil) yalnız `tickets.manage`.
   - Satır menüsü → shadcn AlertDialog onayı → `apiDelete` → refetch.
   - Yeni `TicketCustomerSelect` (aynı dosyada inline bileşen): arama+seçim, `GET /api/customers?limit=50&search=` (debounce 250ms). Randevu modülündeki `CustomerAutocomplete` providerId zorunlu olduğu için KULLANILMADI (uyumsuz arayüz).
   - Atanan seçici: `GET /api/users?status=active` — tüm oturum sahiplerine açık uç; `users.manage` yoksa sunucu kendisi+astlarını döner.
   - Oluşturma diyaloğu: müşteri seçici (yalnız `canPickCustomer`) + atanan seçici eklendi; POST alan adları route'tan doğrulandı (`customerId`, `assigneeId`).
   - Detay diyaloğu: `tickets.manage` için yönetim bölümü (müşteri + atanan, değişimde anında PATCH auto-save).
   - Boş liste durumunda yöneticilere "Örnek talepler yükle" butonu → `POST /api/tickets/demo` (gerçek metod POST), toast + refetch. Endpoint 409 döndüğü (talep varsa) için buton yalnız boş listede gösterilir.
   - `TicketItem.customer` tipi düzeltildi (`name: true` birleşim kalıntısı → `{ id: string; name: string } | null`).

4. `src/app/api/tickets/demo/route.ts` — DEĞİŞİKLİK YAPILMADI (POST metodu ve izin modeli zaten doğruydu; demo kodları TRK-0001..0005 max-bazlı üretimle çakışmaz).

## Yetki Matrisi (yeni)

| İşlem | tickets.view | view + ilgili taraf* | tickets.manage |
|---|---|---|---|
| Liste/detay/yorum okuma | Evet | Evet | Evet |
| Yorum ekleme (comments POST) | Evet | Evet | Evet |
| Talep oluşturma (konu, açıklama, kategori, öncelik, müşteri, atanan) | Evet | Evet | Evet |
| Durum güncelleme (PATCH status) | İlgili taleplerde** | İlgili taleplerde** | Tümü |
| Öncelik güncelleme | Hayır | Hayır | Evet |
| Atama (assignee) / müşteri değiştirme | Hayır | Hayır | Evet |
| Konu/açıklama düzenleme | Hayır | Hayır | Evet |
| Silme (DELETE) | Hayır | Hayır | Evet |
| Örnek talepler yükle (demo POST) | Hayır | Hayır | Evet |

\* İlgili taraf = talebin atanani VEYA oluşturani VEYA oluşturanin yöneticisi.
\** İlgili olmadığı talepte API 403 verir; UI toast ile gösterir (kabul edilen davranış).

UI tarafında `canPickCustomer` (GET /api/customers erişimi): superadmin | depo_sorumlusu | customers.view.own | customers.view.all — bu izni olmayanlarda müşteri seçici hiç render edilmez (403'lü sorgu da tetiklenmez).

## Sonraki Ajan İçin Notlar

- Kod üretimi artık üç yerde max-bazlı: quotes (PRO-/TKL-), tickets (TRK-). Yeni modüllerde count+1 KULLANMAYIN.
- PATCH `MANAGE_ONLY_FIELDS` dizisi ile UI seçicileri senkron tutulmalı; yeni manage-only alan eklenirse buraya da ekleyin.
- Detay diyaloğu yönetim bölümü auto-save kullanır (seçim → anında PATCH). Konu/açıklama düzenleme alanı diyaloğa eklenmedi (kapsam dışı); API destekliyor.
- Dev sunucusu bu kabuktan erişilemez (namespace farkı); doğrulama dev.log üzerinden yapıldı — derleme hatası yok.
