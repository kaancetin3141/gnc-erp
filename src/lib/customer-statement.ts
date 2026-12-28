import { db } from '@/lib/db'
import { dayKey } from '@/lib/cashflow'

export interface StatementRow {
  date: Date
  kind: 'fatura' | 'tahsilat'
  number: string
  dueDate: Date | null
  debit: number
  credit: number
  balance: number
}

export interface StatementSection {
  currency: string
  opening: number // dönem öncesinden devreden
  debit: number
  credit: number
  closing: number
  rows: StatementRow[]
}

const round = (n: number) => Math.round(n * 100) / 100

// Müşteri cari ekstresi: fatura borç, tahsilat alacak yazar; her para birimi ayrı hesaplanır.
// from/to: YYYY-MM-DD (dahil). Dönemden önceki hareketler devir satırında toplanır.
export async function customerStatement(customerId: string, from: string | null, to: string | null): Promise<StatementSection[]> {
  const invoices = await db.invoice.findMany({
    where: { customerId, status: { not: 'iptal' } },
    select: { number: true, status: true, total: true, currency: true, issueDate: true, dueDate: true, paidDate: true },
  })
  const sections = new Map<string, Omit<StatementRow, 'balance'>[]>()
  for (const i of invoices) {
    const rows = sections.get(i.currency) ?? []
    sections.set(i.currency, rows)
    rows.push({ date: i.issueDate, kind: 'fatura', number: i.number, dueDate: i.dueDate, debit: i.total, credit: 0 })
    if (i.status === 'odendi') {
      rows.push({ date: i.paidDate ?? i.issueDate, kind: 'tahsilat', number: i.number, dueDate: null, debit: 0, credit: i.total })
    }
  }

  return [...sections].map(([currency, all]) => {
    // Aynı gün: önce fatura, sonra tahsilat
    all.sort((a, b) =>
      dayKey(a.date).localeCompare(dayKey(b.date)) || a.kind.localeCompare(b.kind) || a.number.localeCompare(b.number))
    let opening = 0
    let balance = 0
    const rows: StatementRow[] = []
    for (const r of all) {
      const day = dayKey(r.date)
      if (to && day > to) break
      balance = round(balance + r.debit - r.credit)
      if (from && day < from) opening = balance
      else rows.push({ ...r, balance })
    }
    return {
      currency,
      opening,
      debit: round(rows.reduce((s, r) => s + r.debit, 0)),
      credit: round(rows.reduce((s, r) => s + r.credit, 0)),
      closing: balance,
      rows,
    }
  }).filter((s) => s.rows.length > 0 || s.opening !== 0)
    .sort((a, b) => (a.currency === 'TRY' ? -1 : b.currency === 'TRY' ? 1 : a.currency.localeCompare(b.currency)))
}
