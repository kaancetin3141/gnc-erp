import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { err, getSession, getVisibilityFilter, ok, requirePermission } from '@/lib/api-utils'
import type { InvoiceLineDraft } from '@/lib/invoice-service'
import { invoiceTotals, nextPeriod } from '@/lib/recurring'

// GET /api/recurring-invoices — planlar, sırası en yakın olan önce
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'erp.manage')
  if (permErr) return permErr
  if (user!.role === 'stock') return err('Bu işlem için yetkiniz yok', 403)

  const { ownerId } = await getVisibilityFilter(user!)
  const plans = await db.recurringInvoice.findMany({
    where: { tenantId: user!.tenantId, ...(ownerId ? { customer: { ownerId } } : {}) },
    include: { customer: { select: { id: true, name: true } } },
  })
  const items = plans.map(({ lines, ...p }) => {
    const parsed = JSON.parse(lines) as InvoiceLineDraft[]
    return { ...p, ...nextPeriod(p), total: invoiceTotals(parsed).total, summary: parsed.map((l) => l.description).join(', ') }
  })
  return ok({ items: items.sort((a, b) => Number(b.active) - Number(a.active) || a.day.localeCompare(b.day)) })
}
