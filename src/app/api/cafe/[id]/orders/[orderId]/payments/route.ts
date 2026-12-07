import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { getSession, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { notifyCafe } from '@/lib/cafe-realtime'

const VALID_METHODS = ['cash', 'card', 'online']

// Kasa & Banka entegrasyonu (K1): kafe ödemesi artık genel muhasebe kasasına
// yazılır — nakit → 'kasa' hesabı, kart/online → 'banka' hesabı.
// Böylece gün sonunda "çekmecede kaç TL olmalı" sorusu Kasa modülünden
// yanıtlanabilir hale gelir.
// tx parametresi opsiyonel: transaction içinde çağrılırsa aynı bağlantıyı kullanır.
async function writeCashEntry(opts: {
  tenantId: string
  userId: string
  paymentId: string
  orderNumber: string
  amount: number
  method: string
  type: 'gelir' | 'gider'
  tx?: Prisma.TransactionClient
}) {
  const client = opts.tx ?? db
  try {
    const wantType = opts.method === 'cash' ? 'kasa' : 'banka'
    let account = await client.cashAccount.findFirst({
      where: { tenantId: opts.tenantId, type: wantType, archived: false },
      orderBy: { createdAt: 'asc' },
    })
    if (!account) {
      account = await client.cashAccount.create({
        data: {
          tenantId: opts.tenantId,
          name: wantType === 'kasa' ? 'Ana Kasa' : 'Banka / Kart',
          type: wantType,
        },
      })
    }
    const methodLabel = opts.method === 'cash' ? 'Nakit' : opts.method === 'card' ? 'Kart' : 'Online'
    await client.cashTransaction.create({
      data: {
        tenantId: opts.tenantId,
        accountId: account.id,
        type: opts.type,
        category: opts.type === 'gelir' ? 'Kafe Satış' : 'Kafe İadesi',
        amount: opts.amount,
        description: `${methodLabel} ödeme — Adisyon ${opts.orderNumber}`,
        refType: 'cafe_payment',
        refId: opts.paymentId,
        userId: opts.userId,
      },
    })
  } catch (e) {
    // Kasa entegrasyonu ödeme akışını bloklamaz — ama sessizce de yutulmaz,
    // log'da iz bırakır (para tahsil edildi ama muhasebede görünmüyor senaryosu)
    console.warn('[cafe-payments] Kasa hareketi yazılamadı:', opts.paymentId, e)
  }
}

// ============================================================
// POST — ödeme ekle
// Body: { amount, method }
// Tamamı ödendiğinde: order.status='odendi', table.status='bos'
// ============================================================
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; orderId: string }> },
) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'cafe.manage')
  if (permErr) return permErr

  const { id, orderId } = await params
  const cafe = await db.cafe.findUnique({ where: { id } })
  if (!cafe || cafe.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Kafe bulunamadı', 404)

  const order = await db.cafeOrder.findUnique({
    where: { id: orderId },
    include: {
      payments: true,
      items: { select: { id: true, status: true } },
    },
  })
  if (!order || order.cafeId !== id) return err('Sipariş bulunamadı', 404)
  if (order.status === 'odendi') return err('Sipariş zaten ödendi', 400)
  if (order.status === 'iptal') return err('İptal edilmiş siparişe ödeme alınamaz', 400)

  const body = await req.json()
  const { amount, method } = body as { amount?: number; method?: string }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return err('Geçerli tutar gerekli', 400)
  if (!method || !VALID_METHODS.includes(method)) return err('Geçersiz ödeme yöntemi', 400)

  // ── TRANSACTION: ödeme yazımı + kapanış atomik ──
  // ESKİ BUG: ödemeler işlem-öncesi okunuyordu; iki kasa ekranı aynı anda aynı
  // adisyonu kapatırsa her ikisi de 'remaining' kontrolünden geçer → toplam ödeme
  // adisyon tutarını aşar (fazla tahsilat + kasa farkı). Artık aggregate transaction
  // içinde güncel hesaplanır; SQLite yazma kilidi sayesinde ikinci istek doğru kalanı görür.
  let payment: { id: string; orderId: string; amount: number; method: string; status: string }
  let paidOff = false
  let newPaid = 0
  try {
    const result = await db.$transaction(async (tx) => {
      const freshOrder = await tx.cafeOrder.findUnique({
        where: { id: orderId },
        include: { payments: true },
      })
      if (!freshOrder || freshOrder.cafeId !== id) throw new Error('Sipariş bulunamadı')
      if (freshOrder.status === 'odendi') throw new Error('Sipariş zaten ödendi')
      if (freshOrder.status === 'iptal') throw new Error('İptal edilmiş siparişe ödeme alınamaz')

      // Güncel kalan tutar (transaction içinde taze hesap)
      const paid = freshOrder.payments
        .filter((p) => p.status === 'tamamlandi')
        .reduce((s, p) => s + p.amount, 0)
      const remaining = freshOrder.total - paid
      if (remaining <= 0.01) throw new Error('Sipariş zaten kapanmış')
      if (amount > remaining + 0.01) {
        throw new Error(`Maksimum ${remaining.toFixed(2)} ödeme alınabilir`)
      }

      const createdPayment = await tx.cafePayment.create({
        data: {
          orderId,
          amount,
          method,
          status: 'tamamlandi',
        },
      })

      // Kasa hareketi — nakit çekmeceye, kart/online bankaya girer (K1, aynı transaction)
      await writeCashEntry({
        tenantId: user!.tenantId,
        userId: user!.id,
        paymentId: createdPayment.id,
        orderNumber: freshOrder.number,
        amount,
        method,
        type: 'gelir',
        tx,
      })

      // Toplam ödeme total'e eşit veya fazlaysa siparişi kapat
      const paidNow = paid + amount
      const isPaidOff = paidNow >= freshOrder.total - 0.01

      if (isPaidOff) {
        await tx.cafeOrder.update({
          where: { id: orderId },
          data: { status: 'odendi' },
        })
        // Masayı boşalt
        if (freshOrder.tableId) {
          await tx.cafeTable.update({
            where: { id: freshOrder.tableId },
            data: { status: 'bos' },
          })
        }
      }

      return { payment: createdPayment, paidOff: isPaidOff, newPaid: paidNow }
    })
    payment = result.payment
    paidOff = result.paidOff
    newPaid = result.newPaid
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Ödeme alınamadı'
    const status = msg.includes('bulunamadı') ? 404 : 400
    return err(msg, status)
  }

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'create',
    entity: 'cafe_payment',
    entityId: payment.id,
    after: { orderId, amount, method, paidOff },
  })

  // Canlı bildirim: adisyon kapanışı tüm ekranlarda anında görünür
  notifyCafe(user!.tenantId, id, 'order-update', {
    orderId,
    action: 'payment',
    number: order.number,
    amount,
    method,
    paidOff,
    actorName: user!.name,
  })
  if (paidOff && order.tableId) {
    notifyCafe(user!.tenantId, id, 'table-update', {
      tableId: order.tableId,
      status: 'bos',
    })
  }
  notifyCafe(user!.tenantId, id, 'kasa-update', { action: 'payment' })

  return ok({ payment, paidOff, totalPaid: newPaid, total: order.total, remaining: Math.max(0, order.total - newPaid) })
}
