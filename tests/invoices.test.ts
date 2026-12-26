import { describe, expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as invoices from '@/app/api/invoices/route'
import * as invoice from '@/app/api/invoices/[id]/route'
import * as quote from '@/app/api/quotes/[id]/route'
import * as irsaliyeler from '@/app/api/irsaliye/route'
import * as irsaliye from '@/app/api/irsaliye/[id]/route'
import * as orderDocs from '@/app/api/orders/[id]/generate-document/route'
import { call, cashOf, makeCompany, stockOf } from './helpers'

type Company = Awaited<ReturnType<typeof makeCompany>>

const line = (c: Company, qty: number) => ({ productId: c.product.id, description: 'Ürün', qty, unitPrice: 100, taxRate: 0 })
const create = (c: Company, qtys: number[], extra: object = {}) =>
  call(invoices.POST, { token: c.token, body: { customerId: c.customer.id, lines: qtys.map((q) => line(c, q)), ...extra } })
const setStatus = (c: Company, id: string, status: string) =>
  call(invoice.PATCH, { token: c.token, method: 'PATCH', params: { id }, body: { status } })
const remove = (c: Company, id: string) => call(invoice.DELETE, { token: c.token, method: 'DELETE', params: { id } })

async function makeOrder(c: Company, qty: number) {
  const q = await db.quote.create({
    data: {
      tenantId: c.tenant.id, customerId: c.customer.id, number: `TKL-${qty}`, status: 'onaylandi', total: qty * 100,
      lines: { create: [{ productId: c.product.id, description: 'Ürün', qty, unitPrice: 100, taxRate: 0, lineTotal: qty * 100 }] },
    },
  })
  const order = await db.order.create({
    data: { tenantId: c.tenant.id, customerId: c.customer.id, quoteId: q.id, number: `SIP-${qty}`, totalAmount: qty * 100 },
  })
  return { quote: q, order }
}

describe('fatura: stok ve kasa', () => {
  test('ödenmiş fatura silinince stok geri gelir, kasa sıfırlanır', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [3])).data
    await setStatus(c, inv.id, 'odendi')
    expect(await stockOf(c.product.id)).toBe(7)
    expect(await cashOf(c.tenant.id)).toBe(300)
    expect((await remove(c, inv.id)).status).toBe(200)
    expect(await stockOf(c.product.id)).toBe(10)
    expect(await cashOf(c.tenant.id)).toBe(0)
  })

  test('iptal edilmiş fatura silinince stok ikinci kez eklenmez', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [3])).data
    await setStatus(c, inv.id, 'iptal')
    await remove(c, inv.id)
    expect(await stockOf(c.product.id)).toBe(10)
  })

  test('iptal → yeniden aç → iptal stoğu şişirmez', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [3])).data
    await setStatus(c, inv.id, 'iptal')
    await setStatus(c, inv.id, 'odeme_bekliyor')
    expect(await stockOf(c.product.id)).toBe(7)
    await setStatus(c, inv.id, 'iptal')
    expect(await stockOf(c.product.id)).toBe(10)
  })

  test('stok yetmiyorsa iptal edilmiş fatura yeniden açılamaz', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [3])).data
    await setStatus(c, inv.id, 'iptal')
    await db.product.update({ where: { id: c.product.id }, data: { stock: 1 } })
    expect((await setStatus(c, inv.id, 'odeme_bekliyor')).status).toBe(400)
    expect((await db.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('iptal')
  })

  test('ödendi → gecikti kasadaki tahsilatı geri alır', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [1])).data
    await setStatus(c, inv.id, 'odendi')
    const r = await setStatus(c, inv.id, 'gecikti')
    expect(await cashOf(c.tenant.id)).toBe(0)
    expect(r.data.paidDate).toBeNull()
  })

  test('aynı ürün iki satırda stoğu eksiye düşüremez, yarım fatura kalmaz', async () => {
    const c = await makeCompany()
    expect((await create(c, [6, 6])).status).toBe(400)
    expect(await stockOf(c.product.id)).toBe(10)
    expect(await db.invoice.count({ where: { tenantId: c.tenant.id } })).toBe(0)
  })

  test('başka şirketin ürünü faturaya yazılamaz', async () => {
    const [a, b] = [await makeCompany(), await makeCompany()]
    const r = await call(invoices.POST, { token: a.token, body: { customerId: a.customer.id, lines: [line(b, 1)] } })
    expect(r.status).toBe(400)
    expect(await stockOf(b.product.id)).toBe(10)
  })

  test('dövizli tahsilat aynı dövizli kasaya yazılır, yoksa uyarı döner', async () => {
    const c = await makeCompany()
    const inv = (await create(c, [1], { currency: 'USD' })).data
    const r = await setStatus(c, inv.id, 'odendi')
    expect(r.data.cashWarning).toContain('USD')
    expect(await cashOf(c.tenant.id)).toBe(0)
    await setStatus(c, inv.id, 'odeme_bekliyor')
    const usd = await db.cashAccount.create({ data: { tenantId: c.tenant.id, name: 'Dolar', currency: 'USD' } })
    await setStatus(c, inv.id, 'odendi')
    expect((await db.cashTransaction.findFirstOrThrow({ where: { tenantId: c.tenant.id } })).accountId).toBe(usd.id)
  })
})

describe('belge numaraları', () => {
  test('999 sonrası devam eder, silinen fatura numarayı tekrarlatmaz', async () => {
    const c = await makeCompany({ stock: 100 })
    const y = new Date().getFullYear()
    for (const n of ['999', '1000'])
      await db.invoice.create({ data: { tenantId: c.tenant.id, customerId: c.customer.id, number: `FAT-${y}-${n}` } })
    expect((await create(c, [1])).data.number).toBe(`FAT-${y}-1001`)
    const { order } = await makeOrder(c, 1)
    const viaOrder = await call(orderDocs.POST, { token: c.token, params: { id: order.id }, body: { type: 'invoice' } })
    expect(viaOrder.data.document.number).toBe(`FAT-${y}-1002`)
  })

  test('aynı anda kesilen faturalar farklı numara alır', async () => {
    const c = await makeCompany()
    const rs = await Promise.all([1, 1, 1, 1].map((q) => create(c, [q])))
    expect(new Set(rs.map((r) => r.data.number)).size).toBe(4)
    expect(await stockOf(c.product.id)).toBe(6)
  })
})

describe('sipariş, fatura ve irsaliye birlikte', () => {
  const doc = (c: Company, id: string, type: string) =>
    call(orderDocs.POST, { token: c.token, params: { id }, body: { type } })
  const ship = (c: Company, id: string, status: string) =>
    call(irsaliye.PATCH, { token: c.token, method: 'PATCH', params: { id }, body: { status } })

  test('stok yetmezse siparişten yarım fatura oluşmaz', async () => {
    const c = await makeCompany({ stock: 2 })
    const { order } = await makeOrder(c, 5)
    expect((await doc(c, order.id, 'invoice')).status).toBe(400)
    expect(await db.invoice.count({ where: { orderId: order.id } })).toBe(0)
  })

  test('fatura düştüyse sevkiyat ikinci kez düşmez; sevk edilen mal fatura iptaliyle geri gelmez', async () => {
    const c = await makeCompany()
    const { order } = await makeOrder(c, 4)
    const inv = (await doc(c, order.id, 'invoice')).data.document
    const irs = (await doc(c, order.id, 'irsaliye')).data.document
    expect(await stockOf(c.product.id)).toBe(6)
    await ship(c, irs.id, 'sevk_edildi')
    expect(await stockOf(c.product.id)).toBe(6)
    await setStatus(c, inv.id, 'iptal')
    expect(await stockOf(c.product.id)).toBe(6)
    await ship(c, irs.id, 'iptal')
    expect(await stockOf(c.product.id)).toBe(10)
  })

  test('tekliften kesilen fatura siparişe bağlanır, ikinci fatura çıkmaz', async () => {
    const c = await makeCompany()
    const { quote: q, order } = await makeOrder(c, 2)
    const inv = (await call(invoices.POST, { token: c.token, body: { fromQuoteId: q.id } })).data
    expect((await doc(c, order.id, 'invoice')).data.document.id).toBe(inv.id)
    expect(await stockOf(c.product.id)).toBe(8)
    await remove(c, inv.id)
    expect((await db.quote.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('onaylandi')
  })

  test('teklif PATCH ile faturalanınca da stok düşer', async () => {
    const c = await makeCompany()
    const { quote: q } = await makeOrder(c, 2)
    const r = await call(quote.PATCH, { token: c.token, method: 'PATCH', params: { id: q.id }, body: { status: 'faturalandi', createInvoice: true } })
    expect(r.data.createdInvoice.id).toBeTruthy()
    expect(await stockOf(c.product.id)).toBe(8)
  })

  test('irsaliye kesirli miktarı düşer, doğrudan teslim de düşer, geri alma yalnız düşüleni ekler', async () => {
    const c = await makeCompany({ stock: 2 })
    const make = async (qty: number, status = 'hazir') =>
      (await call(irsaliyeler.POST, { token: c.token, body: { customerId: c.customer.id, status, lines: [{ productId: c.product.id, description: 'Ürün', qty }] } })).data
    const a = await make(1.5)
    await ship(c, a.id, 'teslim_edildi')
    expect(await stockOf(c.product.id)).toBe(0.5)
    const b = await make(3, 'sevk_edildi')
    expect(await stockOf(c.product.id)).toBe(0)
    await ship(c, b.id, 'iptal')
    expect(await stockOf(c.product.id)).toBe(0.5)
  })
})
