import { expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as saleReturn from '@/app/api/market/[id]/pos/sales/[saleId]/return/route'
import * as shift from '@/app/api/market/[id]/pos/shifts/[shiftId]/route'
import * as lateFees from '@/app/api/site/[id]/dues/calculate-late-fees/route'
import { call, makeCompany, stockOf } from './helpers'

const market = async () => {
  const c = await makeCompany({ permissions: ['market.pos', 'market.view', 'site.manage'] })
  return { ...c, market: await db.market.create({ data: { tenantId: c.tenant.id, name: 'Market' } }) }
}
const sell = (c: Awaited<ReturnType<typeof market>>, posShiftId: string, qty: number) =>
  db.marketSale.create({
    data: {
      marketId: c.market.id, posShiftId, number: 'FIS-1', subtotal: qty * 100, total: qty * 100, cashAmount: qty * 100,
      items: { create: [{ productId: c.product.id, name: 'Ürün', qty, unitPrice: 100, lineTotal: qty * 100 }] },
    },
    include: { items: true },
  })

test('ertesi gün yapılan iade, paranın çıktığı vardiyanın kasasından düşer', async () => {
  const c = await market()
  const day = (n: number) => new Date(Date.now() - n * 24 * 60 * 60_000)
  const old = await db.posShift.create({
    data: { marketId: c.market.id, userId: c.user.id, number: 'V-001', status: 'kapali', openingTime: day(2), closingTime: day(1) },
  })
  const sale = await sell(c, old.id, 2)
  const today = await db.posShift.create({
    data: { marketId: c.market.id, userId: c.user.id, number: 'V-002', openingCash: 500, openingTime: new Date(Date.now() - 1000) },
  })
  await call(saleReturn.POST, {
    token: c.token, params: { id: c.market.id, saleId: sale.id },
    body: { reason: 'bozuk', items: [{ saleItemId: sale.items[0].id, qty: 1 }] },
  })
  const r = await call(shift.PATCH, { token: c.token, method: 'PATCH', params: { id: c.market.id, shiftId: today.id }, body: { closingCash: 400 } })
  expect(r.data.expectedCash).toBe(400)
  expect(r.data.difference).toBe(0)
})

test('iade edilen satışın sadakat puanı geri alınır, aynı iade iki kez işlenmez', async () => {
  const c = await market()
  const s = await db.posShift.create({ data: { marketId: c.market.id, userId: c.user.id, number: 'V-001' } })
  const sale = await sell(c, s.id, 5)
  const account = await db.loyaltyAccount.create({ data: { tenantId: c.tenant.id, name: 'Ayşe', points: 7 } })
  await db.loyaltyTransaction.create({ data: { accountId: account.id, type: 'kazanma', points: 5, saleId: sale.id } })
  const giveBack = (qty: number) =>
    call(saleReturn.POST, {
      token: c.token, params: { id: c.market.id, saleId: sale.id },
      body: { reason: 'vazgeçti', items: [{ saleItemId: sale.items[0].id, qty }] },
    })
  const points = async () => (await db.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } })).points
  await giveBack(2)
  expect(await points()).toBe(5)
  const both = await Promise.all([giveBack(3), giveBack(3)])
  expect(both.map((r) => r.status).sort()).toEqual([200, 400])
  expect(await points()).toBe(2)
  expect(await stockOf(c.product.id)).toBe(15)
})

test('gecikme zammı kalan borçtan hesaplanır, yöneticinin notu silinmez', async () => {
  const c = await market()
  const site = await db.site.create({ data: { tenantId: c.tenant.id, name: 'Site' } })
  const block = await db.block.create({ data: { siteId: site.id, name: 'A' } })
  const apartment = await db.apartment.create({ data: { siteId: site.id, blockId: block.id, number: '1' } })
  const dues = await db.dues.create({
    data: {
      siteId: site.id, apartmentId: apartment.id, month: 1, year: 2026, amount: 1000, paidAmount: 600,
      dueDate: new Date('2026-01-05'), notes: 'Elden ödeyecek',
    },
  })
  await call(lateFees.POST, { token: c.token, method: 'POST', params: { id: site.id } })
  const after = await db.dues.findUniqueOrThrow({ where: { id: dues.id } })
  expect(after.lateFee).toBe(20)
  expect(after.notes).toStartWith('Elden ödeyecek')
})
