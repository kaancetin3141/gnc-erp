import { describe, expect, test } from 'bun:test'
import { db } from '@/lib/db'
import { addDays, dayKey } from '@/lib/cashflow'
import * as invoices from '@/app/api/invoices/route'
import * as list from '@/app/api/recurring-invoices/route'
import * as one from '@/app/api/recurring-invoices/[id]/route'
import * as cashflow from '@/app/api/reports/cashflow/route'
import { call, makeCompany, stockOf } from './helpers'

const today = dayKey(new Date())
type C = Awaited<ReturnType<typeof makeCompany>>
// İlk faturası `ago` gün önce kesilmiş haftalık plan; her fatura 2 üründen 240 TL
async function plan(c: C, ago: number, o = {}) {
  const issueDate = addDays(today, -ago)
  const res = await call(invoices.POST, {
    token: c.token,
    body: { customerId: c.customer.id, issueDate, dueDate: addDays(issueDate, 10), repeat: 'weekly', lines: [{ productId: c.product.id, description: 'Bakım', qty: 2, unitPrice: 100, taxRate: 20 }], ...o },
  })
  return { res, item: (await call(list.GET, { token: c.token })).data.items[0] }
}
const act = (c: C, id: string, body: object) => call(one.PATCH, { token: c.token, method: 'PATCH', params: { id }, body })

describe('tekrarlayan fatura', () => {
  test('günü gelen dönem bir kez kesilir: tarih, vade, tutar ve stok doğru', async () => {
    const c = await makeCompany()
    const { item } = await plan(c, 7)
    expect(item).toMatchObject({ day: today, due: true, total: 240, summary: 'Bakım' })
    const both = await Promise.all([1, 2].map(() => act(c, item.id, { action: 'issue' })))
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    const rows = await db.invoice.findMany({ where: { tenantId: c.tenant.id }, orderBy: { issueDate: 'desc' } })
    expect(rows.map((r) => r.total)).toEqual([240, 240])
    expect([dayKey(rows[0].issueDate), dayKey(rows[0].dueDate!)]).toEqual([today, addDays(today, 10)])
    expect(await stockOf(c.product.id)).toBe(6)
    expect((await act(c, item.id, { action: 'issue' })).status).toBe(400) // sıradaki dönem gelmedi
  })

  test('stok yetmezse fatura kesilmez, dönem de tüketilmez', async () => {
    const c = await makeCompany({ stock: 3 })
    const { item } = await plan(c, 7)
    expect((await act(c, item.id, { action: 'issue' })).status).toBe(409)
    expect((await db.recurringInvoice.findUniqueOrThrow({ where: { id: item.id } })).count).toBe(1)
    await db.product.delete({ where: { id: c.product.id } }) // silinen ürün planı kilitlemez
    expect((await act(c, item.id, { action: 'issue' })).status).toBe(200)
  })

  test('atlama, durdurma ve sürdürme; kaçan dönemler birikmez', async () => {
    const c = await makeCompany()
    const { item } = await plan(c, 23)
    const day = async () => (await call(list.GET, { token: c.token })).data.items[0].day
    expect(item.day).toBe(addDays(today, -16))
    await act(c, item.id, { action: 'skip' })
    expect(await day()).toBe(addDays(today, -9))
    await act(c, item.id, { action: 'pause' })
    expect((await act(c, item.id, { action: 'issue' })).status).toBe(409)
    await act(c, item.id, { action: 'resume' })
    expect(await day()).toBe(addDays(today, 5))
  })

  test('zam yalnız sonraki faturayı değiştirir, nakit akışına girer', async () => {
    const c = await makeCompany()
    const { item } = await plan(c, 0, { repeat: 'yearly' })
    for (const percent of [0, -100, 'x']) expect((await act(c, item.id, { action: 'raise', percent })).status).toBe(400)
    await act(c, item.id, { action: 'raise', percent: 25 })
    expect((await call(list.GET, { token: c.token })).data.items[0].total).toBe(300)
    await db.recurringInvoice.update({ where: { id: item.id }, data: { every: 'quarterly' } })
    const { months } = (await call(cashflow.GET, { token: c.token })).data
    expect(months.reduce((s: number, m: { planned: number }) => s + m.planned, 0)).toBe(900)
    expect(months[11].balance).toBe(1140) // kesilmiş 240 + üç dönem 300
  })

  test('geçersiz aralık, başka şirket ve depo rolü reddedilir', async () => {
    const c = await makeCompany()
    const other = await makeCompany()
    const stock = await makeCompany({ role: 'stock' })
    expect((await plan(c, 0, { repeat: 'daily' })).res.status).toBe(400)
    expect(await db.invoice.count({ where: { tenantId: c.tenant.id } })).toBe(0)
    const { item } = await plan(c, 7)
    expect((await act(other, item.id, { action: 'issue' })).status).toBe(404)
    expect((await call(one.DELETE, { token: other.token, method: 'DELETE', params: { id: item.id } })).status).toBe(404)
    expect((await call(list.GET, { token: stock.token })).status).toBe(403)
  })
})
