# 2-h — Sabit kur → canlı kur normalizasyonu (dashboard / trend / reports)

Tarih: 2026-02-14 · Ajan: 2-h (Backend — FX normalization)

## Görev
Denetim bulgusu: ciro/fırsat/fatura toplamları kod içine gömülü sabit kurlarla
(`USD: 42, EUR: 45, GBP: 52`) hesaplanıyordu; widget'lar ise canlı kur
(`src/lib/fx-server.ts`) gösteriyordu → tutarsızlık. Üç route canlı kur
tablosuna bağlandı. Prisma şeması DEĞİŞTİRİLMEDİ.

## Değiştirilen dosyalar (yalnız bu 3 dosya)
1. `src/app/api/dashboard/route.ts`
2. `src/app/api/dashboard/trend/route.ts`
3. `src/app/api/reports/route.ts`

## FX fonksiyonu (değişmedi, yalnız tüketildi)
- `getFxToTry(): Promise<FxState>` — `src/lib/fx-server.ts`
  - Kaynak: `open.er-api.com/v6/latest/TRY` (anahtarsız); TRY bazına çevrilmiş
    oran tablosu döner: `rates[X]` = 1 birim X kaç TRY (ör. `rates.USD ≈ 42`).
  - Cache: 1 saat in-process (TTL `60*60*1000`), modül-scope tekil.
  - Fallback: ağ hatası / geçersiz yanıtta `FALLBACK = { TRY:1, USD:42, EUR:45, GBP:52 }`
    ile `source:'fallback'` döner — eski sabit kurlarla birebir aynı, yani canlı
    kur erişilemezse davranış eski haliyle aynıdır. Fonksiyon HİÇBİR ZAMAN
    throw etmez; route'larda ekstra try/catch gerekmedi.
- Tüm route'larda ortak yardımcı (route içinde tanımlı, import edilmedi):
  ```ts
  const toTry = (amount: number, currency: string | null | undefined): number =>
    amount * (fx.rates[currency || 'TRY'] ?? 1)
  ```
  Bilinmeyen/boş para birimi TRY varsayılır (eski `?? 1` davranışı korunur).

## Şema doğrulaması (currency alanları — hepsi `String @default("TRY")`)
- `Deal.currency` (schema satır 326) · `Invoice.currency` (547) ·
  `Expense.currency` (1128) · `Product.currency` (450) · `Quote.currency` (506)
- Expense bu 3 route'ta toplanmıyor (dönüşüm uygulanacak toplam yok).
- Dashboard'daki deal sorguları önceden sadece `value` seçiyordu →
  `currency: true` eklendi (activeDeals + pipelineDeals); reports'taki deal
  sorgusunda `currency` zaten seçiliydi.

## Normalize edilen hesaplar

### dashboard/route.ts
- `deals.revenueThisMonth` — bu ay kesilen faturalar (`total × kur`).
- `shipmentsTrend[].revenue` — 12 aylık aylık ciro serisi (faturalar).
- `deals.totalPipelineValue` — açık fırsat değerleri (deal currency ile).
- `pipelineByStage[].totalValue` — aşama bazlı pipeline (deal currency ile).
- Kur tablosu `isCrm` iken CRM sorgularıyla PARALEL başlatılır
  (`fxPromise`), erken return yollarında (stock rolü / CRM-dışı sektör) hiç alınmaz.

### dashboard/trend/route.ts
- `trend[].revenue` — 12 aylık aylık ciro serisi (faturalar). Kur tablosu DB
  sorgularıyla paralel başlatılır, Promise.all sonrası await edilir.

### reports/route.ts (getCrmReportsData)
- `pipeline[].totalValue` (deal currency) ve `totalPipelineValue`
- `totalRevenue` (kazanılan fırsatlar, deal currency)
- `revenueByMonth[].total` (aylık ciro serisi, deal currency)
- `topCustomers[].total` (deal currency)
- `repPerformance[].totalWonValue` (deal currency)
- `customersBySector[].pipelineValue` + `.wonRevenue` (aynı deal veri kümesinden
  türediği için tutarlılık gereği normalize edildi)
- ERP: `invoices.totalInvoiced/totalPaid/totalPending/totalOverdue` +
  `invoices.revenueByMonth[].value` (invoice currency)
- ERP: `quotes.totalValue` (quote currency) — currency-kör toplam olduğu için
  "totalInvoiced vb." kapsamında normalize edildi
- ERP: `products.stockValue` + `products.topByValue[].stockValue`
  (product currency; sıralama da artık kur-normalize değer üzerinden)

## Performans
- Kur tablosu her istekte TEK SEFER alınır; döngü içinde fetch yok.
- dashboard: `isCrm ? getFxToTry() : null` + `await fxPromise!` (CRM sorgularıyla
  paralel; erken-return yolları kur çekmez).
- trend: `getFxToTry()` Promise.all'dan önce başlatılır, sonra await edilir.
- reports: `getCrmReportsData` başında başlatılır, visFilter ile paralel.
- 1 saatlik modül-scope cache nedeniyle çoğu istek bellekten döner.

## Korunanlar
- Yanıt formatları değiştirilmedi — aynı alanlar, yalnız sayısal değerler
  kur-normalize. Boş/null dönen alanlar (canSeeAmounts=false → revenue:undefined,
  stock rolü vb.) aynen korundu.
- `fx-server.ts`, `constants.ts`, Prisma şeması ve diğer route/lib dosyaları
  (reports-sectors dahil) DOKUNULMADI.

## Doğrulama
- `bun run lint` temiz (hata/yok uyarı yok).
- `/api` altında `FX_TO_TRY|USD: 42|EUR: 45|GBP: 52` kalıntısı yok (grep temiz).
- dev.log temiz — derleme hatası yok.
