import type { PosShift } from '@prisma/client'
import { db } from '@/lib/db'

// Vardiyayı kapatır: beklenen nakit = açılış + nakit satış − nakit iade + nakit veresiye tahsilatı.
// İade, satışın yapıldığı değil PARANIN ÇEKMECEDEN ÇIKTIĞI vardiyaya yazılır:
// markette aynı anda tek vardiya açık olduğundan bu, açılıştan sonraki iadelerdir.
export async function closeShift(shift: PosShift, closingCash: number | undefined, notes: string | undefined) {
  const [sales, returns, collections] = await Promise.all([
    db.marketSale.aggregate({
      where: { posShiftId: shift.id, status: 'tamamlandi', type: 'satis' },
      _sum: { cashAmount: true },
    }),
    db.marketReturn.findMany({
      where: { status: 'tamamlandi', createdAt: { gte: shift.openingTime }, sale: { marketId: shift.marketId } },
      select: { totalAmount: true, sale: { select: { cashAmount: true, total: true } } },
    }),
    // Kasaya giren veresiye tahsilatı fiziken çekmecededir
    db.creditEntry.aggregate({
      where: { posShiftId: shift.id, type: 'odeme', method: 'nakit' },
      _sum: { amount: true },
    }),
  ])
  // Kart ve veresiye satışta cashAmount 0'dır; karışık ödemede nakit payı kadar düşer
  const returnsCash = returns.reduce(
    (s, r) => s + (r.sale.total ? r.sale.cashAmount * (r.totalAmount / r.sale.total) : 0), 0)
  const expectedCash =
    Math.round((shift.openingCash + (sales._sum.cashAmount ?? 0) - returnsCash + (collections._sum.amount ?? 0)) * 100) / 100
  const actualClose = Number(closingCash ?? 0)

  return db.posShift.update({
    where: { id: shift.id },
    data: {
      status: 'kapali',
      closingCash: actualClose,
      expectedCash,
      difference: Math.round((actualClose - expectedCash) * 100) / 100,
      closingTime: new Date(),
      notes: notes?.trim() || shift.notes,
    },
  })
}
