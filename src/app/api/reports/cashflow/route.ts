import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, getVisibilityFilter, requirePermission, ok, err } from '@/lib/api-utils'
import { forecastCashflow } from '@/lib/cashflow'
import { getFxToTry } from '@/lib/fx-server'
import { invoiceTotals } from '@/lib/recurring'
import { OPEN_STATUSES } from '@/lib/cheques'

// GET /api/reports/cashflow?months=12 — nakit akışı öngörüsü (TRY)
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'erp.manage') ?? requirePermission(user, 'expenses.view')
  if (permErr) return permErr
  // Şirketin bütün parası görünür: yalnız kendi müşterilerini gören roller açamaz
  if (user!.role === 'stock' || (await getVisibilityFilter(user!)).ownerId) return err('Bu rapor için yetkiniz yok', 403)

  const requested = parseInt(req.nextUrl.searchParams.get('months') ?? '', 10)
  const months = Math.min(12, Math.max(1, requested || 12))
  const tenantId = user!.tenantId

  const [accounts, moves, invoices, expenses, cheques, plans, fx] = await Promise.all([
    db.cashAccount.findMany({ where: { tenantId, archived: false }, select: { id: true, currency: true, initialBalance: true } }),
    db.cashTransaction.groupBy({ by: ['accountId', 'type'], where: { tenantId }, _sum: { amount: true } }),
    db.invoice.findMany({
      // Karşılığında açık çek alınan fatura çekin vadesiyle sayılır, iki kez değil
      where: { tenantId, status: { in: ['odeme_bekliyor', 'gecikti'] }, cheques: { none: { status: { in: OPEN_STATUSES } } } },
      select: { total: true, currency: true, dueDate: true },
    }),
    db.expense.findMany({
      where: { tenantId, OR: [{ status: { not: 'odendi' } }, { recurring: { not: null } }] },
      select: { category: true, description: true, vendor: true, amount: true, currency: true, date: true, recurring: true, status: true },
    }),
    db.cheque.findMany({
      where: { tenantId, status: { in: OPEN_STATUSES } },
      select: { direction: true, amount: true, currency: true, dueDate: true },
    }),
    db.recurringInvoice.findMany({ where: { tenantId, active: true } }),
    getFxToTry(),
  ])
  const toTry = (amount: number, currency: string) => amount * (fx.rates[currency] ?? 1)

  const opening = accounts.reduce((sum, a) => {
    const moved = moves
      .filter((x) => x.accountId === a.id)
      .reduce((s, x) => s + (x.type === 'gelir' ? 1 : -1) * (x._sum.amount ?? 0), 0)
    return sum + toTry(a.initialBalance + moved, a.currency)
  }, 0)

  const rows = forecastCashflow({
    now: new Date(),
    months,
    opening,
    invoices: invoices.map((i) => ({ total: toTry(i.total, i.currency), dueDate: i.dueDate })),
    expenses: expenses.map((e) => ({ ...e, amount: toTry(e.amount, e.currency), paid: e.status === 'odendi' })),
    plans: plans.map((p) => ({ ...p, total: toTry(invoiceTotals(JSON.parse(p.lines)).total, p.currency) })),
    cheques: cheques.map((c) => ({ ...c, amount: toTry(c.amount, c.currency) })),
  })
  return ok({ opening: Math.round(opening * 100) / 100, months: rows, fxSource: fx.source })
}
