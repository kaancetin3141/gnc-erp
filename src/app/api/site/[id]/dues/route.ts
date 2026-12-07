import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'

// Late-fee percentage (5%) — applied once when a dues record becomes overdue
const LATE_FEE_PCT = 0.05

/** Round to 2 decimal places (TRY kuruş) */
function round2(n: number): number {
  return Math.round(n * 100) / 100
}

// H-3: ay/yıl validasyonu — month=13/0 gibi değerler JS Date'te ay kaydırıp
// DB'ye tutarsız kayıt (dueDate yanlış ayda) yazıyordu. Verilmeyen alanlar
// atlanır (GET filtresinde ay/yıl opsiyonel); verilenler tamsayı/aralık
// kontrolünden geçmek zorunda.
function validateMonthYear(
  month: unknown,
  year: unknown,
): { month?: number; year?: number; error?: string } {
  let m: number | undefined
  let y: number | undefined
  if (month !== undefined && month !== null && month !== '') {
    const mv = Number(month)
    if (!Number.isInteger(mv) || mv < 1 || mv > 12) {
      return { error: 'Ay 1-12 arasında bir tamsayı olmalı' }
    }
    m = mv
  }
  if (year !== undefined && year !== null && year !== '') {
    const yv = Number(year)
    if (!Number.isInteger(yv) || yv < 2000 || yv > 2100) {
      return { error: 'Yıl 2000-2100 arasında bir tamsayı olmalı' }
    }
    y = yv
  }
  return { month: m, year: y }
}

// TENANT İZOLASYONU (S2): site bu tenant'a ait mi?
async function checkSite(siteId: string, tenantId: string, isSuperadmin: boolean) {
  const site = await db.site.findUnique({ where: { id: siteId } })
  if (!site) return null
  if (site.tenantId !== tenantId && !isSuperadmin) return null
  return site
}

// GET — aidat listesi (filtreli)
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (!user!.permissions.includes('site.view') && user!.role !== 'superadmin') {
    return err('Bu modül için yetkiniz yok', 403)
  }

  const { id } = await params
  const site = await checkSite(id, user!.tenantId, user!.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const url = new URL(req.url)
  const month = url.searchParams.get('month') || ''
  const year = url.searchParams.get('year') || ''
  const status = url.searchParams.get('status') || ''

  // H-3: filtredeki ay/yıl da validasyondan geçer (month=13 → 400)
  const mv = validateMonthYear(month || undefined, year || undefined)
  if (mv.error) return err(mv.error, 400)

  const where: Record<string, unknown> = { siteId: id }
  if (mv.month !== undefined) where.month = mv.month
  if (mv.year !== undefined) where.year = mv.year
  if (status) where.status = status

  const dues = await db.dues.findMany({
    where,
    include: {
      apartment: { include: { block: { select: { name: true } } } },
      resident: { select: { id: true, name: true, phone: true } },
    },
    orderBy: [{ year: 'desc' }, { month: 'desc' }, { apartment: { number: 'asc' } }],
    take: 500,
  })

  // Sayısal daire sıralaması: string orderBy "10" < "2" sıraladığı için
  // liste JS tarafında localeCompare(numeric) ile yeniden sıralanır.
  dues.sort(
    (a, b) =>
      b.year - a.year ||
      b.month - a.month ||
      (a.apartment.block?.name ?? '').localeCompare(b.apartment.block?.name ?? '', 'tr', {
        numeric: true,
      }) ||
      a.apartment.number.localeCompare(b.apartment.number, 'tr', { numeric: true }),
  )

  // İSTATİSTİKLER (H-1): toplamlar take:500 ile kesilen liste üzerinden
  // reduce edilerek DEĞİL, aynı where koşuluyla ayrı aggregate sorgularıyla
  // hesaplanır (500+ kayıtta toplamlar yanlış çıkıyordu). Kısmi ödeme
  // yapılan (status 'odenmedi'/'gecikti' ama paidAmount>0) paralar da artık
  // "Tahsil Edilen"de görünür.
  const [agg, byStatus] = await Promise.all([
    db.dues.aggregate({
      where,
      _count: { _all: true },
      _sum: { amount: true, paidAmount: true, lateFee: true },
    }),
    db.dues.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    }),
  ])
  const statusCount = (s: string) => byStatus.find((g) => g.status === s)?._count._all ?? 0
  const paidCount = statusCount('odendi')
  const unpaidCount = statusCount('odenmedi') + statusCount('gecikti')

  return ok({
    items: dues,
    stats: {
      // Alan adları UI sözleşmesiyle KORUNUR (total, totalAmount, paidAmount,
      // unpaidCount) — paidCount/overdueCount ek bilgi olarak eklenir.
      total: agg._count._all,
      // Toplam tahakkuk = aidat + gecikme zammı (rapor doğruluğu için zam
      // da toplama katılır)
      totalAmount: round2((agg._sum.amount ?? 0) + (agg._sum.lateFee ?? 0)),
      // Tahsil edilen = TÜM kayıtların paidAmount toplamı — kısmi ödemeler
      // dahil (paidAmount yalnız ödeme yapıldığında artar, status fark etmez)
      paidAmount: round2(agg._sum.paidAmount ?? 0),
      paidCount,
      unpaidCount,
      overdueCount: statusCount('gecikti'),
    },
  })
}

// POST — aylık aidat oluştur (tüm daireler için) veya tekil
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (!user!.permissions.includes('site.manage') && user!.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id } = await params
  const site = await checkSite(id, user!.tenantId, user!.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const body = await req.json()
  const { month, year, amount, apartmentId, generateAll } = body

  if (
    month === undefined || month === null || month === '' ||
    year === undefined || year === null || year === ''
  ) {
    return err('Ay ve yıl gerekli', 400)
  }

  // H-3: month=13/0, year=1999 gibi değerler JS Date'te ay kaydırıp DB'ye
  // tutarsız kayıt (dueDate yanlış ay) yazıyordu → reddet
  const mv = validateMonthYear(month, year)
  if (mv.error) return err(mv.error, 400)
  const m = mv.month! // boş değerler yukarıda reddedildi → kesin dolu
  const y = mv.year!

  // Vade günü doğrulaması (S8): 1-28 aralığı dışındaki değerler ay kaymasına
  // yol açardı (dueDay=45 → sonraki ay, dueDay=0 → önceki ayın son günü)
  const dueDay = Math.min(28, Math.max(1, site.dueDay || 5))

  if (generateAll) {
    // Tüm daireler için aidat oluştur
    const dueAmount = parseFloat(amount) || site.defaultDueAmount || 0
    if (!Number.isFinite(dueAmount) || dueAmount <= 0) {
      return err('Aidat tutarı 0\'dan büyük olmalı', 400)
    }
    const dueDate = new Date(y, m - 1, dueDay)

    // H-2: üretim ATOMİK olarak transaction içinde yapılır. Eskiden (a)
    // findFirst kontrolü ile createMany arasında atomarlık yoktu — çift
    // istek her daire için 2 aidat üretiyordu; (b) "o ay HERHANGİ BİR aidat
    // varsa" kontrolü toplu üretimi tamamen bloklıyordu — tek dairelik
    // manuel kayıt sonrası kalan daireler için üretim yapılamıyordu.
    // Yeni mantık: o ay aidatı olan daireler ATLANIR, kalanlara üretilir.
    const result = await db.$transaction(async (tx) => {
      const apartments = await tx.apartment.findMany({ where: { block: { siteId: id } } })
      if (apartments.length === 0) return { kind: 'noApartments' as const }

      // Bu ay zaten aidatı olan daireler (mükerrer üretim engeli)
      const existing = await tx.dues.findMany({
        where: { month: m, year: y, apartment: { siteId: id } },
        select: { apartmentId: true },
      })
      const existingSet = new Set(existing.map((d) => d.apartmentId))
      const toCreate = apartments.filter((a) => !existingSet.has(a.id))
      if (toCreate.length === 0) {
        return { kind: 'allExisting' as const, skipped: apartments.length }
      }

      // Kalan daireler için aidatı 'odenmedi' olarak oluştur — her daire
      // için en fazla 1 kayıt (existingSet filtresi + transaction garantisi)
      const created = await tx.dues.createMany({
        data: toCreate.map((a) => ({
          siteId: id,
          apartmentId: a.id,
          residentId: a.residentId,
          month: m,
          year: y,
          amount: dueAmount,
          currency: site?.currency || 'TRY',
          dueDate,
          status: 'odenmedi',
        })),
      })

      // Eğer oluşturulan aidatın vade tarihi geçmişse → otomatik 'gecikti' + %5 gecikme zammı uygula
      // (geçmiş aya aidat yeniden oluşturulursa, gecikmiş durumda ve zammı ile başlatılır)
      const now = new Date()
      let markedLate = 0
      let lateFeeApplied = 0
      let totalLateFee = 0
      if (dueDate.getTime() < now.getTime()) {
        const lateFee = round2(dueAmount * LATE_FEE_PCT)
        const upd = await tx.dues.updateMany({
          where: {
            siteId: id,
            month: m,
            year: y,
            status: 'odenmedi',
            // yalnız BU istekte oluşturulan kayıtlara uygula
            apartmentId: { in: toCreate.map((a) => a.id) },
          },
          data: {
            status: 'gecikti',
            lateFee: lateFee,
            lateFeeAppliedAt: now,
            notes: `Gecikme zammı: %${(LATE_FEE_PCT * 100).toFixed(0)} uygulandı (otomatik, vade tarihi geçmiş)`,
          },
        })
        markedLate = upd.count
        lateFeeApplied = upd.count
        totalLateFee = round2(lateFee * upd.count)
      }

      return {
        kind: 'created' as const,
        created: created.count,
        skipped: apartments.length - toCreate.length,
        markedLate,
        lateFeeApplied,
        totalLateFee,
      }
    })

    if (result.kind === 'noApartments') return err('Bu siteye ait daire yok', 400)
    if (result.kind === 'allExisting') {
      return err('Bu ay için tüm dairelerin aidatı zaten oluşturulmuş', 400)
    }

    await writeAuditLog({
      tenantId: user!.tenantId,
      actorId: user!.id,
      action: 'create',
      entity: 'dues',
      entityId: id,
      after: {
        created: result.created,
        skipped: result.skipped,
        markedLate: result.markedLate,
        lateFeeApplied: result.lateFeeApplied,
        totalLateFee: result.totalLateFee,
        month: m,
        year: y,
      },
    })

    const skippedNote =
      result.skipped > 0 ? ` (${result.skipped} daire için zaten aidat vardı, atlandı)` : ''
    return ok({
      created: result.created,
      skipped: result.skipped,
      markedLate: result.markedLate,
      lateFeeApplied: result.lateFeeApplied,
      totalLateFee: result.totalLateFee,
      message:
        result.markedLate > 0
          ? `${result.created} daire için aidat oluşturuldu (${result.markedLate} tanesi vadesi geçmiş → gecikti +%${(LATE_FEE_PCT * 100).toFixed(0)} zam)${skippedNote}`
          : `${result.created} daire için aidat oluşturuldu${skippedNote}`,
    })
  } else if (apartmentId) {
    // Tek daire için
    // GÜVENLİK: dairenin bu siteye (ve tenant'a) aitliğini doğrula —
    // aksi halde başka sitenin/tenant'ın dairesine aidat yazılabilirdi
    const apt = await db.apartment.findUnique({ where: { id: apartmentId } })
    if (!apt || apt.siteId !== id) return err('Daire bu siteye ait değil', 404)

    // Negatif/sıfır/geçersiz tutar validasyonu (istatistikleri ve makbuzu bozulurdu).
    // H-3: tutarlılık — toplu üretim dalındaki gibi 0₺ aidat reddedilir
    // (site.defaultDueAmount 0 olsa bile)
    const singleAmount = parseFloat(amount)
    const finalAmount = Number.isFinite(singleAmount) ? singleAmount : site.defaultDueAmount
    if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
      return err('Aidat tutarı 0\'dan büyük olmalı', 400)
    }

    // Mükerrer aidat kontrolü (aynı daire + ay + yıl → çift faturalama)
    const existingDues = await db.dues.findFirst({
      where: { apartmentId, month: m, year: y },
    })
    if (existingDues) return err('Bu daire için seçilen ayın aidatı zaten oluşturulmuş', 400)

    const dueDate = new Date(y, m - 1, dueDay)

    const dues = await db.dues.create({
      data: {
        siteId: id,
        apartmentId,
        residentId: apt.residentId,
        month: m,
        year: y,
        amount: finalAmount,
        currency: site?.currency || 'TRY',
        dueDate,
        status: 'odenmedi',
      },
    })

    await writeAuditLog({
      tenantId: user!.tenantId,
      actorId: user!.id,
      action: 'create',
      entity: 'dues',
      entityId: dues.id,
      after: { apartmentId, month: m, year: y, amount: dues.amount },
    })

    return ok(dues)
  }

  return err('generateAll veya apartmentId gerekli', 400)
}

// PATCH — toplu aidat işlemleri (action bazlı)
//
// Action'lar:
//   - 'calculate-late-fees' : Tüm aidatlar için gecikme zammını yeniden hesapla
//     • status='odenmedi' AND dueDate<bugun → status='gecikti'
//     • status='gecikti' AND lateFee=0 → lateFee = amount * 0.05 (bir kez)
//   Yanıt: { markedLate, lateFeeApplied, totalLateFee, message }
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  // H-4: superadmin bypass'ı — diğer site uçlarındaki desenle hizalandı
  if (!user!.permissions.includes('site.manage') && user!.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id } = await params
  const body = await req.json().catch(() => ({}))
  const action = body?.action

  if (action !== 'calculate-late-fees') {
    return err("Geçerli bir 'action' gerekli (örn: 'calculate-late-fees')", 400)
  }

  const site = await checkSite(id, user!.tenantId, user!.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const now = new Date()

  // 1) Ödenmemiş ama vadesi geçmiş aidatları 'gecikti' yap
  const overdueUnpaid = await db.dues.findMany({
    where: { siteId: id, status: 'odenmedi', dueDate: { lt: now } },
    select: { id: true },
  })
  let markedLate = 0
  if (overdueUnpaid.length > 0) {
    const r = await db.dues.updateMany({
      where: { id: { in: overdueUnpaid.map((d) => d.id) } },
      data: { status: 'gecikti' },
    })
    markedLate = r.count
  }

  // 2) 'gecikti' durumuna düşmüş ama lateFee henüz uygulanmamış aidatlara %5 zam
  const lateCandidates = await db.dues.findMany({
    where: { siteId: id, status: 'gecikti', lateFee: 0 },
    select: { id: true, amount: true },
  })

  let lateFeeApplied = 0
  let totalLateFee = 0
  for (const d of lateCandidates) {
    const fee = round2(d.amount * LATE_FEE_PCT)
    if (fee <= 0) continue
    await db.dues.update({
      where: { id: d.id },
      data: {
        lateFee: fee,
        lateFeeAppliedAt: now,
        notes: `Gecikme zammı: %${(LATE_FEE_PCT * 100).toFixed(0)} uygulandı`,
      },
    })
    lateFeeApplied += 1
    totalLateFee = round2(totalLateFee + fee)
  }

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'update',
    entity: 'dues',
    entityId: id,
    after: { action: 'calculate-late-fees', markedLate, lateFeeApplied, totalLateFee, lateFeePct: LATE_FEE_PCT },
  })

  return ok({
    markedLate,
    lateFeeApplied,
    totalLateFee,
    message:
      `${markedLate} aidat gecikti olarak işaretlendi, ${lateFeeApplied} aidata %${(LATE_FEE_PCT * 100).toFixed(0)} gecikme zammı uygulandı (${totalLateFee.toFixed(2)} ₺)`,
  })
}
