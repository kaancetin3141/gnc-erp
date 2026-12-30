// Nakit akışı öngörüsü — eldeki para + beklenen tahsilatlar − beklenen giderler.
// Saf hesap: veritabanına dokunmaz, tutarlar çağırandan TRY olarak gelir.

const TR_OFFSET = 3 * 60 * 60 * 1000 // Türkiye yıl boyu UTC+3

export const dayKey = (d: Date) => new Date(d.getTime() + TR_OFFSET).toISOString().slice(0, 10)

export interface CashflowInvoice { total: number; dueDate: Date | null }
export interface CashflowExpense {
  category: string
  description: string
  vendor: string | null
  amount: number
  date: Date
  recurring: string | null
  paid: boolean
}

export interface CashflowCheque { direction: string; amount: number; dueDate: Date }

export interface CashflowPlan { total: number; every: string; startDay: string; count: number; dueDays: number | null }

export interface CashflowMonth {
  month: string // YYYY-MM
  invoices: number // vadesi bu ayda olan faturalar
  overdue: number // vadesi geçmiş ya da vadesiz faturalar (yalnız ilk ay)
  planned: number // tekrarlayan planlardan kesilecek faturalar
  expenses: number // ödenmemiş giderler
  recurring: number // tekrarlayan giderlerin beklenen tutarı
  chequesIn: number // tahsil edilmemiş alınan çek ve senetler
  chequesOut: number // ödenmemiş verilen çek ve senetler
  balance: number // ay sonu tahmini bakiye
}

const round = (n: number) => Math.round(n * 100) / 100

// 31 Ocak + 1 ay = 28 Şubat; sonraki ay yine 31'e döner (n her zaman ilk tarihe göre)
export function occurrence(start: string, every: string, n: number): string {
  const [y, m, d] = start.split('-').map(Number)
  if (every === 'weekly') return new Date(Date.UTC(y, m - 1, d + n * 7)).toISOString().slice(0, 10)
  const month = m - 1 + n * (every === 'yearly' ? 12 : every === 'quarterly' ? 3 : 1)
  const last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, month, Math.min(d, last))).toISOString().slice(0, 10)
}

export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10)

export function forecastCashflow(input: {
  now: Date
  months: number
  opening: number
  invoices: CashflowInvoice[]
  expenses: CashflowExpense[]
  cheques?: CashflowCheque[]
  plans?: CashflowPlan[]
}): CashflowMonth[] {
  const today = dayKey(input.now)
  const [y, m] = today.split('-').map(Number)
  const rows: CashflowMonth[] = Array.from({ length: input.months }, (_, i) => ({
    month: new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7),
    invoices: 0, overdue: 0, planned: 0, expenses: 0, recurring: 0, chequesIn: 0, chequesOut: 0, balance: 0,
  }))
  const byMonth = new Map(rows.map((r) => [r.month, r]))
  const lastMonth = rows[rows.length - 1].month

  for (const inv of input.invoices) {
    const due = inv.dueDate ? dayKey(inv.dueDate) : null
    if (!due || due < today) rows[0].overdue += inv.total
    else {
      const row = byMonth.get(due.slice(0, 7))
      if (row) row.invoices += inv.total
    }
  }

  // Aynı gider her ay elle de girilmiş olabilir: yalnız en son kayıt ileriye taşınır
  const series = new Map<string, CashflowExpense>()
  for (const e of input.expenses) {
    if (!e.paid) {
      const day = dayKey(e.date)
      const row = day < today ? rows[0] : byMonth.get(day.slice(0, 7))
      if (row) row.expenses += e.amount
    }
    if (e.recurring && ['weekly', 'monthly', 'yearly'].includes(e.recurring)) {
      const key = [e.category, e.description, e.vendor ?? '', e.recurring]
        .map((s) => s.trim().toLocaleLowerCase('tr-TR')).join('|')
      const prev = series.get(key)
      if (!prev || prev.date < e.date) series.set(key, e)
    }
  }
  for (const e of series.values()) {
    const start = dayKey(e.date)
    for (let n = 1; ; n++) {
      const day = occurrence(start, e.recurring!, n)
      if (day.slice(0, 7) > lastMonth) break
      if (day >= today) byMonth.get(day.slice(0, 7))!.recurring += e.amount
    }
  }

  // Kesilmemiş fatura vadesinde, vadesi yoksa kesildiği gün beklenir
  for (const p of input.plans ?? []) {
    for (let n = p.count; ; n++) {
      const day = addDays(occurrence(p.startDay, p.every, n), p.dueDays ?? 0)
      if (day.slice(0, 7) > lastMonth) break
      ;(day < today ? rows[0] : byMonth.get(day.slice(0, 7))!).planned += p.total
    }
  }

  for (const c of input.cheques ?? []) {
    const day = dayKey(c.dueDate)
    const row = day < today ? rows[0] : byMonth.get(day.slice(0, 7))
    if (row) row[c.direction === 'alinan' ? 'chequesIn' : 'chequesOut'] += c.amount
  }

  let balance = input.opening
  for (const r of rows) {
    r.invoices = round(r.invoices)
    r.overdue = round(r.overdue)
    r.planned = round(r.planned)
    r.expenses = round(r.expenses)
    r.recurring = round(r.recurring)
    r.chequesIn = round(r.chequesIn)
    r.chequesOut = round(r.chequesOut)
    balance = round(balance + r.invoices + r.overdue + r.planned + r.chequesIn - r.expenses - r.recurring - r.chequesOut)
    r.balance = balance
  }
  return rows
}
