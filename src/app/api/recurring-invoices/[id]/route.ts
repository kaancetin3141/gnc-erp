import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { err, getSession, getVisibilityFilter, ok, requirePermission } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { createInvoice, type InvoiceLineDraft } from '@/lib/invoice-service'
import { countFromToday, invoiceTotals, nextPeriod, round2 } from '@/lib/recurring'
import { asStockError, StockError } from '@/lib/stock-utils'

type Ctx = { params: Promise<{ id: string }> }

async function load(req: NextRequest, { params }: Ctx) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'erp.manage')
  if (permErr) return permErr
  if (user!.role === 'stock') return err('Bu işlem için yetkiniz yok', 403)
  const { ownerId } = await getVisibilityFilter(user!)
  const plan = await db.recurringInvoice.findFirst({
    where: { id: (await params).id, tenantId: user!.tenantId, ...(ownerId ? { customer: { ownerId } } : {}) },
  })
  return plan ? { user: user!, plan } : err('Tekrarlayan fatura bulunamadı', 404)
}

// PATCH { action: 'issue' | 'skip' | 'pause' | 'resume' } ya da { action: 'raise', percent }
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const found = await load(req, ctx)
  if (found instanceof Response) return found
  const { user, plan } = found
  const { id, count } = plan
  const body = await req.json().catch(() => null)
  const log = (after: unknown) => writeAuditLog({
    tenantId: plan.tenantId, actorId: user.id, action: 'update', entity: 'recurringInvoice', entityId: id, before: plan, after,
  })

  if (body?.action === 'issue') {
    const { day, dueDay, due } = nextPeriod(plan)
    if (!due) return err('Bu faturanın günü henüz gelmedi')
    const lines = JSON.parse(plan.lines) as InvoiceLineDraft[]
    // Silinen ürün faturayı engellemesin; kalem açıklamasıyla kalır
    const products = await db.product.findMany({
      where: { tenantId: plan.tenantId, id: { in: lines.flatMap((l) => l.productId ?? []) } }, select: { id: true },
    })
    const known = new Set(products.map((p) => p.id))
    const invoice = await createInvoice(
      {
        tenantId: plan.tenantId, customerId: plan.customerId, status: 'odeme_bekliyor', currency: plan.currency,
        ...invoiceTotals(lines), issueDate: new Date(day), dueDate: dueDay ? new Date(dueDay) : null,
      },
      lines.map((l) => ({ ...l, productId: l.productId && known.has(l.productId) ? l.productId : null })),
      { plan: { id, count } },
    ).catch(asStockError)
    if (invoice instanceof StockError) return err(invoice.message, 409)
    await writeAuditLog({
      tenantId: plan.tenantId, actorId: user.id, action: 'create', entity: 'invoice', entityId: invoice.id, after: invoice,
    })
    return ok(invoice)
  }

  let data: { count?: number; active?: boolean; lines?: string }
  if (body?.action === 'skip') data = { count: count + 1 }
  else if (body?.action === 'pause') data = { active: false }
  else if (body?.action === 'resume') data = { active: true, count: plan.active ? count : countFromToday(plan) }
  else if (body?.action === 'raise') {
    const percent = Number(body.percent)
    if (!Number.isFinite(percent) || percent <= -100 || percent > 1000 || percent === 0) return err('Geçerli bir yüzde girin')
    const lines = (JSON.parse(plan.lines) as InvoiceLineDraft[]).map((l) => {
      const unitPrice = round2(l.unitPrice * (1 + percent / 100))
      return { ...l, unitPrice, lineTotal: round2(l.qty * unitPrice) }
    })
    data = { lines: JSON.stringify(lines) }
  } else return err('Geçersiz işlem')

  // Ekrandaki bilgi eskiyse (başka sekmede kesilmiş ya da fiyatı değişmişse) dokunma
  const { count: changed } = await db.recurringInvoice.updateMany({ where: { id, count, lines: plan.lines }, data })
  if (!changed) return err('Plan bu arada değişti, sayfayı yenileyin', 409)
  await log({ ...plan, ...data })
  return ok({ success: true })
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const found = await load(req, ctx)
  if (found instanceof Response) return found
  const { user, plan } = found
  await db.recurringInvoice.delete({ where: { id: plan.id } })
  await writeAuditLog({
    tenantId: plan.tenantId, actorId: user.id, action: 'delete', entity: 'recurringInvoice', entityId: plan.id, before: plan,
  })
  return ok({ success: true })
}
