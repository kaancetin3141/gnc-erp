import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { getFxToTry } from '@/lib/fx-server'
import { dayKey } from '@/lib/cashflow'
import { DIRECTIONS, OPEN_STATUSES, initialStatus, type ChequeDirection } from '@/lib/cheques'

const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const CURRENCIES = ['TRY', 'USD', 'EUR', 'GBP']

// GET /api/cheques?direction=alinan&open=1 — çek ve senetler, vadesi en yakın olan önce
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'expenses.view')
  if (permErr) return permErr

  const tenantId = user!.tenantId
  const direction = req.nextUrl.searchParams.get('direction')
  const [items, open, fx] = await Promise.all([
    db.cheque.findMany({
      where: {
        tenantId,
        ...(direction ? { direction } : {}),
        ...(req.nextUrl.searchParams.get('open') ? { status: { in: OPEN_STATUSES } } : {}),
      },
      include: { customer: { select: { id: true, name: true } }, invoice: { select: { id: true, number: true } } },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    }),
    db.cheque.findMany({
      where: { tenantId, status: { in: OPEN_STATUSES } },
      select: { direction: true, amount: true, currency: true, dueDate: true },
    }),
    getFxToTry(),
  ])

  // Özet TRY karşılığıdır; "yakın" 7 gün içinde vadesi gelen ve geçenlerdir
  const soon = dayKey(new Date(Date.now() + 7 * 86_400_000))
  const today = dayKey(new Date())
  const summary = { incoming: 0, outgoing: 0, incomingSoon: 0, outgoingSoon: 0, overdue: 0 }
  for (const c of open) {
    const amount = c.amount * (fx.rates[c.currency] ?? 1)
    const day = dayKey(c.dueDate)
    const key = c.direction === 'alinan' ? 'incoming' : 'outgoing'
    summary[key] += amount
    if (day <= soon) summary[`${key}Soon`] += amount
    if (day < today) summary.overdue++
  }
  return ok({ items, summary })
}

// POST — yeni çek ya da senet
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'expenses.manage')
  if (permErr) return permErr

  const body = await req.json().catch(() => null)
  if (!DIRECTIONS.includes(body?.direction)) return err('Alınan mı verilen mi olduğunu seçin')
  const number = text(body.number, 50)
  if (!number) return err('Çek veya senet numarası zorunludur')
  const amount = Number(body.amount)
  if (!Number.isFinite(amount) || amount <= 0) return err('Geçersiz tutar')
  const dueDate = new Date(body.dueDate)
  const issueDate = body.issueDate ? new Date(body.issueDate) : new Date()
  if (isNaN(dueDate.getTime()) || isNaN(issueDate.getTime())) return err('Geçerli bir vade tarihi girin')
  if (dayKey(dueDate) < dayKey(issueDate)) return err('Vade, düzenleme tarihinden önce olamaz')

  let party = text(body.party)
  let customerId: string | null = null
  if (body.customerId) {
    const customer = await db.customer.findFirst({
      where: { id: String(body.customerId), tenantId: user!.tenantId }, select: { id: true, name: true },
    })
    if (!customer) return err('Müşteri bulunamadı', 404)
    customerId = customer.id
    party ||= customer.name
  }

  // Faturaya karşılık alınan çek: tahsil edilince fatura da kapanır
  let invoiceId: string | null = null
  if (body.invoiceId) {
    if (body.direction !== 'alinan') return err('Yalnız alınan çek bir faturaya bağlanabilir')
    const invoice = await db.invoice.findFirst({
      where: { id: String(body.invoiceId), tenantId: user!.tenantId },
      include: { customer: { select: { id: true, name: true } }, cheques: { where: { status: { notIn: ['iade', 'karsiliksiz'] } }, select: { id: true } } },
    })
    if (!invoice) return err('Fatura bulunamadı', 404)
    if (!['odeme_bekliyor', 'gecikti'].includes(invoice.status)) return err('Bu fatura ödeme beklemiyor')
    if (invoice.cheques.length) return err('Bu faturaya bağlı bir çek zaten var', 409)
    if (invoice.currency !== (body.currency || 'TRY') || Math.abs(invoice.total - amount) > 0.01) {
      return err(`Çek tutarı fatura toplamıyla aynı olmalı (${invoice.total} ${invoice.currency})`)
    }
    invoiceId = invoice.id
    customerId = invoice.customer.id
    party ||= invoice.customer.name
  }
  if (!party) return err(body.direction === 'alinan' ? 'Kimden alındığını yazın' : 'Kime verildiğini yazın')

  const cheque = await db.cheque.create({
    data: {
      tenantId: user!.tenantId,
      direction: body.direction,
      kind: body.kind === 'senet' ? 'senet' : 'cek',
      number, party, customerId, invoiceId, amount, dueDate, issueDate,
      bank: text(body.bank) || null,
      currency: CURRENCIES.includes(body.currency) ? body.currency : 'TRY',
      note: text(body.note, 500) || null,
      status: initialStatus(body.direction as ChequeDirection),
    },
  })
  await writeAuditLog({
    tenantId: user!.tenantId, actorId: user!.id, action: 'create', entity: 'cheque', entityId: cheque.id, after: cheque,
  })
  return ok(cheque, 201)
}
