import { describe, expect, test } from 'bun:test'
import { db } from '@/lib/db'
import { forecastCashflow, type CashflowExpense } from '@/lib/cashflow'
import * as cashflow from '@/app/api/reports/cashflow/route'
import * as statement from '@/app/api/customers/[id]/statement/route'
import { NextRequest } from 'next/server'
import { call, makeCompany } from './helpers'

const day = (s: string) => new Date(`${s}T09:00:00Z`)
const expense = (o: Partial<CashflowExpense>): CashflowExpense =>
  ({ category: 'kira', description: 'Kira', vendor: null, amount: 100, date: day('2026-01-31'), recurring: null, paid: true, ...o })
const forecast = (o: Partial<Parameters<typeof forecastCashflow>[0]>) =>
  forecastCashflow({ now: day('2026-02-10'), months: 3, opening: 0, invoices: [], expenses: [], ...o })

describe('nakit akışı öngörüsü', () => {
  test('fatura vadesinin ayına, gecikmiş ve vadesiz fatura ilk aya yazılır', () => {
    const rows = forecast({
      opening: 50,
      invoices: [
        { total: 10, dueDate: day('2026-02-01') }, { total: 20, dueDate: null },
        { total: 40, dueDate: day('2026-03-05') }, { total: 80, dueDate: day('2027-01-01') },
      ],
    })
    expect(rows.map((r) => r.month)).toEqual(['2026-02', '2026-03', '2026-04'])
    expect(rows.map((r) => r.overdue + r.invoices)).toEqual([30, 40, 0])
    expect(rows.map((r) => r.balance)).toEqual([80, 120, 120])
  })

  test('aylık gider ay sonunda kaymaz ve elle girilmiş aylar iki kez sayılmaz', () => {
    const rows = forecast({
      expenses: [expense({ recurring: 'monthly', date: day('2025-12-31'), amount: 90 }), expense({ recurring: 'monthly' })],
    })
    expect(rows.map((r) => r.recurring)).toEqual([100, 100, 100])
  })

  test('haftalık ve yıllık tekrar, geçmiş ödenmemiş gider', () => {
    expect(forecast({ expenses: [expense({ recurring: 'weekly', date: day('2026-02-03') })] })[0].recurring).toBe(300)
    expect(forecast({ expenses: [expense({ recurring: 'yearly', date: day('2025-03-15') })] }).map((r) => r.recurring)).toEqual([0, 100, 0])
    expect(forecast({ expenses: [expense({ paid: false })] })[0].expenses).toBe(100)
  })

  test('rapor kasayı ve yalnız kendi şirketini hesaba katar', async () => {
    const c = await makeCompany()
    const other = await makeCompany()
    const acc = await db.cashAccount.create({ data: { tenantId: c.tenant.id, name: 'Kasa', initialBalance: 1000 } })
    await db.cashTransaction.create({ data: { tenantId: c.tenant.id, accountId: acc.id, type: 'gider', amount: 250, description: 'x' } })
    await db.invoice.create({ data: { tenantId: other.tenant.id, customerId: other.customer.id, number: 'B1', total: 999 } })
    const res = await call(cashflow.GET, { token: c.token })
    expect(res.status).toBe(200)
    expect(res.data.opening).toBe(750)
    expect(res.data.months).toHaveLength(12)
    expect(res.data.months[11].balance).toBe(750)
  })

  test('yalnız kendi müşterisini gören temsilci şirket raporunu açamaz', async () => {
    const c = await makeCompany({ role: 'rep' })
    expect((await call(cashflow.GET, { token: c.token })).status).toBe(403)
  })
})

describe('cari ekstre', () => {
  async function seed() {
    const c = await makeCompany()
    const base = { tenantId: c.tenant.id, customerId: c.customer.id }
    await db.invoice.createMany({
      data: [
        { ...base, number: 'F1', total: 100, status: 'odendi', issueDate: day('2026-01-10'), paidDate: day('2026-02-05') },
        { ...base, number: 'F2', total: 300, issueDate: day('2026-02-08') },
        { ...base, number: 'F3', total: 999, status: 'iptal', issueDate: day('2026-02-09') },
        { ...base, number: 'F4', total: 50, currency: 'USD', issueDate: day('2026-02-09') },
      ],
    })
    return c
  }
  const get = (c: { token: string }, id: string, q = '') =>
    call(statement.GET, { token: c.token, params: { id }, url: `http://localhost/x${q}` })

  test('bakiye yürür, iptal sayılmaz, para birimleri ayrılır', async () => {
    const c = await seed()
    const { sections } = (await get(c, c.customer.id)).data
    expect(sections.map((s: any) => [s.currency, s.closing])).toEqual([['TRY', 300], ['USD', 50]])
    expect(sections[0].rows.map((r: any) => r.balance)).toEqual([100, 0, 300])
  })

  test('dönem öncesi devir olarak gelir', async () => {
    const c = await seed()
    const s = (await get(c, c.customer.id, '?from=2026-02-01&to=2026-02-06')).data.sections[0]
    expect([s.opening, s.debit, s.credit, s.closing]).toEqual([100, 0, 100, 0])
  })

  test('başka şirketin müşterisi ve ters tarih reddedilir, PDF üretilir', async () => {
    const c = await seed()
    const other = await makeCompany()
    expect((await get(other, c.customer.id)).status).toBe(404)
    expect((await get(c, c.customer.id, '?from=2026-03-01&to=2026-02-01')).status).toBe(400)
    const res = await statement.GET(
      new NextRequest('http://localhost/x?format=pdf', { headers: { 'x-gnc-session': c.token } }),
      { params: Promise.resolve({ id: c.customer.id }) },
    )
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    const bytes = new Uint8Array(await res.arrayBuffer())
    await Bun.write('/tmp/ekstre.pdf', bytes)
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
  })
})
