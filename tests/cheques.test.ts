import { describe, expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as list from '@/app/api/cheques/route'
import * as one from '@/app/api/cheques/[id]/route'
import * as invoice from '@/app/api/invoices/[id]/route'
import * as cashflow from '@/app/api/reports/cashflow/route'
import { call, cashOf, makeCompany } from './helpers'

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const company = () => makeCompany({ permissions: ['erp.manage', 'expenses.view', 'expenses.manage'] })
type C = Awaited<ReturnType<typeof company>>
const add = (c: C, o = {}) =>
  call(list.POST, { token: c.token, body: { direction: 'alinan', number: 'A-1', party: 'Yılmaz Ltd.', amount: 1000, dueDate: inDays(5), ...o } })
const move = (c: C, id: string, body: object) => call(one.PATCH, { token: c.token, method: 'PATCH', params: { id }, body })
const account = (c: C, o = {}) => db.cashAccount.create({ data: { tenantId: c.tenant.id, name: 'Banka', type: 'banka', ...o } })

describe('çek ve senet', () => {
  test('tahsilat kasaya bir kez yazılır, geri alınınca silinir', async () => {
    const c = await company()
    const acc = await account(c)
    const { id } = (await add(c)).data
    expect((await move(c, id, { status: 'tahsil' })).status).toBe(400) // hesap seçilmedi
    const both = await Promise.all([1, 2].map(() => move(c, id, { status: 'tahsil', accountId: acc.id })))
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await cashOf(c.tenant.id)).toBe(1000)
    expect((await call(one.DELETE, { token: c.token, method: 'DELETE', params: { id } })).status).toBe(409)
    expect((await move(c, id, { status: 'portfoyde' })).status).toBe(200)
    expect(await cashOf(c.tenant.id)).toBe(0)
  })

  test('verilen çek ödenince kasadan çıkar', async () => {
    const c = await company()
    const acc = await account(c)
    const { id } = (await add(c, { direction: 'verilen', kind: 'senet' })).data
    expect((await move(c, id, { status: 'tahsil', accountId: acc.id })).status).toBe(409)
    await move(c, id, { status: 'odendi', accountId: acc.id })
    expect(await cashOf(c.tenant.id)).toBe(-1000)
  })

  test('para birimi tutmayan hesap ve ciro edilen kişi boşsa reddedilir', async () => {
    const c = await company()
    const acc = await account(c, { currency: 'USD' })
    const { id } = (await add(c)).data
    expect((await move(c, id, { status: 'tahsil', accountId: acc.id })).status).toBe(400)
    expect((await move(c, id, { status: 'ciro' })).status).toBe(400)
    expect((await move(c, id, { status: 'ciro', endorsedTo: 'Demir A.Ş.' })).data.endorsedTo).toBe('Demir A.Ş.')
  })

  test('hatalı kayıt, başka şirket ve yetkisiz kullanıcı reddedilir', async () => {
    const c = await company()
    const other = await company()
    for (const bad of [{ amount: 0 }, { amount: 'x' }, { number: ' ' }, { party: '' }, { dueDate: 'x' }, { direction: 'y' }, { dueDate: inDays(-3) }])
      expect((await add(c, bad)).status).toBe(400)
    expect((await add(c, { customerId: other.customer.id })).status).toBe(404)
    const { id } = (await add(c, { party: '', customerId: c.customer.id })).data
    expect((await move(other, id, { status: 'bankada' })).status).toBe(404)
    expect((await call(list.GET, { token: other.token })).data.items).toEqual([])
    const rep = await makeCompany({ role: 'rep', permissions: [] })
    expect((await call(list.GET, { token: rep.token })).status).toBe(403)
  })

  test('faturaya bağlı çek: fatura çekle kapanır, tutar iki kez sayılmaz', async () => {
    const c = await company()
    const acc = await account(c)
    const inv = await db.invoice.create({ data: { tenantId: c.tenant.id, customerId: c.customer.id, number: 'F1', total: 1000 } })
    const status = async () => (await db.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status
    const setInvoice = (s: string) => call(invoice.PATCH, { token: c.token, method: 'PATCH', params: { id: inv.id }, body: { status: s } })
    const link = { invoiceId: inv.id, party: '' }
    expect((await add(c, { ...link, amount: 900 })).status).toBe(400)
    const { id, party } = (await add(c, link)).data
    expect(party).toBe('Müşteri')
    expect((await add(c, link)).status).toBe(409)
    expect((await call(cashflow.GET, { token: c.token })).data.months[11].balance).toBe(1000)
    expect((await setInvoice('odendi')).status).toBe(409)
    await move(c, id, { status: 'tahsil', accountId: acc.id })
    expect([await status(), await cashOf(c.tenant.id)]).toEqual(['odendi', 1000])
    await setInvoice('odeme_bekliyor')
    await setInvoice('odendi')
    expect(await cashOf(c.tenant.id)).toBe(1000)
    await move(c, id, { status: 'portfoyde' })
    expect([await status(), await cashOf(c.tenant.id)]).toEqual(['odeme_bekliyor', 0])
    await move(c, id, { status: 'ciro', endorsedTo: 'Demir A.Ş.' })
    expect([await status(), await cashOf(c.tenant.id)]).toEqual(['odendi', 0])
  })

  test('özet ve nakit akışı yalnız açık kayıtları sayar', async () => {
    const c = await company()
    await add(c)
    await add(c, { direction: 'verilen', amount: 400, dueDate: inDays(20) })
    const bounced = (await add(c, { amount: 9999 })).data.id
    await move(c, bounced, { status: 'karsiliksiz' })
    const { summary } = (await call(list.GET, { token: c.token })).data
    expect(summary).toEqual({ incoming: 1000, outgoing: 400, incomingSoon: 1000, outgoingSoon: 0, overdue: 0 })
    const { months } = (await call(cashflow.GET, { token: c.token })).data
    expect(months[11].balance).toBe(600)
  })
})
