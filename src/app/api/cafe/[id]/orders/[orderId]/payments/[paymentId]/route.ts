import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { notifyCafe } from '@/lib/cafe-realtime'

// ============================================================
// DELETE — ÖDEME İADESİ (K3)
// Ödenmiş adisyondaki bir ödemeyi 'iade' durumuna çeker:
//   · CafePayment.status: 'tamamlandi' → 'iade'
//   · Kasa hareketi ters kayıt girer (gider — Kafe İadesi)
//   · İade sonrası kalan ödeme tutarı adisyonu kapatmıyorsa
//     adisyon yeniden AÇILIR ve masa tekrar dolu işaretlenir
//   · İptal edilmiş siparişin ödemesi de iade edilebilir (para
//     müşteriye geri verilir)
// ============================================================
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; orderId: string; paymentId: string }> },
) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'cafe.manage')
  if (permErr) return permErr

  const { id, orderId, paymentId } = await params
  const cafe = await db.cafe.findUnique({ where: { id } })
  if (!cafe || cafe.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Kafe bulunamadı', 404)

  const order = await db.cafeOrder.findUnique({
    where: { id: orderId },
    include: { payments: true },
  })
  if (!order || order.cafeId !== id) return err('Sipariş bulunamadı', 404)

  const payment = order.payments.find((p) => p.id === paymentId)
  if (!payment) return err('Ödeme bulunamadı', 404)
  if (payment.status === 'iade') return err('Bu ödeme zaten iade edilmiş', 400)

  // Ödemeyi iade et + kasa ters kaydı
  await db.$transaction(async (tx) => {
    await tx.cafePayment.update({
      where: { id: paymentId },
      data: { status: 'iade' },
    })
    // Kasa ters kaydı: iade edilen para çekmeceden/bankadan çıkar
    const wantType = payment.method === 'cash' ? 'kasa' : 'banka'
    let account = await tx.cashAccount.findFirst({
      where: { tenantId: user!.tenantId, type: wantType, archived: false },
      orderBy: { createdAt: 'asc' },
    })
    if (!account) {
      account = await tx.cashAccount.create({
        data: {
          tenantId: user!.tenantId,
          name: wantType === 'kasa' ? 'Ana Kasa' : 'Banka / Kart',
          type: wantType,
        },
      })
    }
    const methodLabel = payment.method === 'cash' ? 'Nakit' : payment.method === 'card' ? 'Kart' : 'Online'
    await tx.cashTransaction.create({
      data: {
        tenantId: user!.tenantId,
        accountId: account.id,
        type: 'gider',
        category: 'Kafe İadesi',
        amount: payment.amount,
        description: `${methodLabel} iade — Adisyon ${order.number}`,
        refType: 'cafe_payment_refund',
        refId: paymentId,
        userId: user!.id,
      },
    })
  })

  // Adisyon kapanmıştı ve artık tam ödenmiyor mu? → yeniden aç
  // DİKKAT: order.payments işlem öncesi çekilmişti — iade edilen ödeme hâlâ
  // 'tamamlandi' görünür. Bu yüzden iade edilen ödeme id'si hariç tutulur;
  // aksi halde adisyon yeniden açılmaz ve remaining yanlış döner (stale data).
  const remainingPaid = order.payments
    .filter((p) => p.id !== paymentId && p.status === 'tamamlandi')
    .reduce((s, p) => s + p.amount, 0)
  const stillPaidOff = remainingPaid >= order.total - 0.01

  let reopened = false
  let reopenNote: string | null = null
  if (order.status === 'odendi' && !stillPaidOff) {
    // ÇİFT ADİSYON KORUMASI (HATA-2): iade sırasında aynı masada YENİ bir
    // açık adisyon açılmışsa eski adisyon yeniden açılamaz — aksi halde
    // aynı masada iki açık adisyon doğar ve çift adisyon koruması bypass
    // edilmiş olur. Bu durumda iade YİNE yapılır (para müşteriye geri döner),
    // adisyon kapalı ('odendi') kalır, masa durumu korunur.
    let blockingOrder: { number: string | null } | null = null
    if (order.tableId) {
      blockingOrder = await db.cafeOrder.findFirst({
        where: {
          tableId: order.tableId,
          id: { not: orderId },
          status: { in: ['acik', 'hazirlaniyor', 'hazir'] },
        },
        select: { number: true },
      })
    }

    if (blockingOrder) {
      reopenNote = `Masada yeni açık adisyon (${blockingOrder.number}) olduğu için adisyon yeniden açılmadı — iade edildi, adisyon kapalı kaldı`
    } else {
      // HATA-5: yeniden açılacak durum kalem durumlarından türetilir —
      // koşulsuz 'hazir' yazılmaz; kalemler hazırlanmaya devam ediyorsa
      // 'hazirlaniyor' / 'acik' doğru durumu yansıtır.
      // Not: 'servis_edildi' kalemleri artık aktif sayılmaz; hiç aktif
      // kalem yoksa adisyon 'hazir' kabul edilir.
      const items = await db.cafeOrderItem.findMany({
        where: { orderId },
        select: { status: true },
      })
      const activeItems = items.filter((i) => i.status !== 'servis_edildi')
      let nextStatus: 'acik' | 'hazirlaniyor' | 'hazir'
      if (activeItems.length === 0 || activeItems.every((i) => i.status === 'hazir')) {
        nextStatus = 'hazir'
      } else if (activeItems.some((i) => i.status === 'hazirlaniyor')) {
        nextStatus = 'hazirlaniyor'
      } else {
        nextStatus = 'acik'
      }

      await db.cafeOrder.update({
        where: { id: orderId },
        data: { status: nextStatus },
      })
      // Masayı yeniden dolu işaretle (yalnızca boşsa — doluysa dokunma)
      if (order.tableId) {
        const table = await db.cafeTable.findUnique({ where: { id: order.tableId } })
        if (table && table.status === 'bos') {
          await db.cafeTable.update({
            where: { id: order.tableId },
            data: { status: 'siparis' },
          })
        }
      }
      reopened = true
    }
  }

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'refund',
    entity: 'cafe_payment',
    entityId: paymentId,
    before: { status: 'tamamlandi', amount: payment.amount },
    after: { status: 'iade', reopened, reopenNote },
  })

  // Canlı bildirim: iade sonrası adisyon/masa durumu tüm ekranlara yansır
  notifyCafe(user!.tenantId, id, 'order-update', {
    orderId,
    action: 'refund',
    number: order.number,
    amount: payment.amount,
    reopened,
    actorName: user!.name,
  })
  if (reopened && order.tableId) {
    notifyCafe(user!.tenantId, id, 'table-update', {
      tableId: order.tableId,
      status: 'siparis',
    })
  }
  notifyCafe(user!.tenantId, id, 'kasa-update', { action: 'refund' })

  return ok({
    refunded: true,
    reopened,
    reopenNote,
    totalPaid: remainingPaid,
    total: order.total,
    remaining: Math.max(0, order.total - remainingPaid),
  })
}
