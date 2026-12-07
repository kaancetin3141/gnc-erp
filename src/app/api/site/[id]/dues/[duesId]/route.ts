import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'

// TENANT İZOLASYONU (S2): aidatın sitesi bu tenant'a ait mi?
async function checkDues(duesId: string, siteId: string, tenantId: string, isSuperadmin: boolean) {
  const d = await db.dues.findUnique({
    where: { id: duesId },
    include: { site: { select: { tenantId: true } } },
  })
  if (!d || d.siteId !== siteId) return null
  if (d.site.tenantId !== tenantId && !isSuperadmin) return null
  return d
}

// PATCH — aidat güncelle (ödendi işaretle / kısmi ödeme / geri al)
// Body: { status?, paidDate?, paidAmount?, paymentMethod?, notes? }
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; duesId: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (!user!.permissions.includes('site.manage') && user!.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, duesId } = await params
  const existing = await checkDues(duesId, id, user!.tenantId, user!.role === 'superadmin')
  if (!existing) return err('Aidat bulunamadı', 404)

  const body = await req.json()
  const { status, paidDate, paidAmount, paymentMethod, notes } = body as {
    status?: string
    paidDate?: string
    paidAmount?: number | string
    paymentMethod?: string
    notes?: string
  }

  if (status !== undefined && !['odenmedi', 'odendi', 'gecikti'].includes(status)) {
    return err('Geçersiz durum', 400)
  }

  // H-14: read-then-write ATOMİK olarak transaction içinde yapılır —
  // eşzamanlı isteklerde fazla ödeme yazılması veya durum yarışı engellenir.
  // fresh kayıt, transaction içindeki güncel değerden hesaplanır.
  const outcome = await db.$transaction(async (tx) => {
    const fresh = await tx.dues.findUnique({ where: { id: duesId } })
    if (!fresh) return null

    // KISMİ ÖDEME DESTEĞİ (S7): ödenen tutar borcu kapatmıyorsa kayıt
    // 'odendi' OLMAZ — 'odenmedi'/'gecikti' kalır.
    // paidAmount = MUTLAK toplam ödenen (birikimli DEĞİL — UI bu semantiği
    // kullanır). Toplam borç = aidat + gecikme zammı.
    const totalDue = fresh.amount + (fresh.lateFee || 0)

    // H-14 CLAMP: toplam borçtan fazlası kaydedilmez — 'odendi' + fazla
    // paidAmount gönderilirse fazla ödeme birikmez, totalDue'ya sıkıştırılır.
    const clampPaid = (v: number) => round2(Math.min(Math.max(v, 0), totalDue))

    const updateData: Record<string, unknown> = {}

    if (status !== undefined) {
      if (status === 'odendi') {
        // Ödenen tutar (MUTLAK toplam): gönderilen değer yoksa/eksikse kalan
        // borç kadar ödeme sayılır.
        const incoming = paidAmount !== undefined ? parseFloat(String(paidAmount)) || 0 : NaN
        const newPaid = clampPaid(isNaN(incoming) ? totalDue : incoming)
        if (newPaid + 0.01 < totalDue) {
          // Kısmi ödeme — durum 'odendi' OLAMAZ
          const updated = await tx.dues.update({
            where: { id: duesId },
            data: {
              paidAmount: newPaid,
              status: fresh.status === 'gecikti' ? 'gecikti' : 'odenmedi',
              // Kısmi ödemede de yöntem kaydedilsin (makbuz/ekstre için)
              ...(paymentMethod ? { paymentMethod } : {}),
              notes: notes !== undefined ? notes : fresh.notes,
            },
          })
          return { kind: 'partial' as const, updated, newPaid, totalDue }
        }
        updateData.status = 'odendi'
        updateData.paidDate = paidDate ? new Date(paidDate) : new Date()
        updateData.paidAmount = newPaid
        if (paymentMethod) updateData.paymentMethod = paymentMethod
      } else {
        // Geri alma ('odenmedi'/'gecikti' set edilirse): ödeme bilgisi sıfırlanır
        updateData.status = status
        updateData.paidAmount =
          paidAmount !== undefined ? clampPaid(parseFloat(String(paidAmount)) || 0) : 0
        updateData.paidDate = null
      }
    } else if (paidAmount !== undefined) {
      // Sadece tutar güncellemesi — aynı clamp uygulanır
      updateData.paidAmount = clampPaid(parseFloat(String(paidAmount)) || 0)
    }
    if (notes !== undefined) updateData.notes = notes

    const updated = await tx.dues.update({ where: { id: duesId }, data: updateData })
    return { kind: 'full' as const, updated }
  })

  if (!outcome) return err('Aidat bulunamadı', 404)

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'update',
    entity: 'dues',
    entityId: duesId,
    before: { status: existing.status, paidAmount: existing.paidAmount },
    after: { status: outcome.updated.status, paidAmount: outcome.updated.paidAmount },
  })

  if (outcome.kind === 'partial') {
    return ok({
      ...outcome.updated,
      _partial: true,
      _message: `Kısmi ödeme kaydedildi (${outcome.newPaid.toFixed(2)} / ${outcome.totalDue.toFixed(2)} ₺) — borç kapanmadığı için 'ödendi' işaretlenmedi`,
    })
  }

  return ok(outcome.updated)
}

// DELETE — aidat sil (sadece bu sitenin aidatı, yetkili kullanıcı)
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string; duesId: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (!user!.permissions.includes('site.manage') && user!.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, duesId } = await params
  const existing = await checkDues(duesId, id, user!.tenantId, user!.role === 'superadmin')
  if (!existing) return err('Aidat bulunamadı', 404)

  await db.dues.delete({ where: { id: duesId } })
  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'delete',
    entity: 'dues',
    entityId: duesId,
    before: { month: existing.month, year: existing.year, amount: existing.amount, status: existing.status },
  })
  return ok({ success: true })
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
