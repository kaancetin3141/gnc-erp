import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { getFxToTry } from '@/lib/fx-server'

// GET — kasa hareketleri (hesap/tip/tarih filtreli)
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  // CRM-6: kasa bakiyeleri/parasal veriler yalnız gider görme yetkisi
  // olan rollerde erişilebilir (satış temsilcisi göremez)
  const authErr = requirePermission(user, 'expenses.view')
  if (authErr) return authErr

  const url = new URL(req.url)
  const accountId = url.searchParams.get('accountId') || ''
  const type = url.searchParams.get('type') || ''
  const startDate = url.searchParams.get('startDate') || ''
  const endDate = url.searchParams.get('endDate') || ''
  const limit = parseInt(url.searchParams.get('limit') || '200')

  const where: Record<string, unknown> = user!.role === 'superadmin' ? {} : { tenantId: user!.tenantId }
  if (accountId) where.accountId = accountId
  if (type === 'gelir' || type === 'gider') where.type = type
  if (startDate || endDate) {
    where.date = {}
    if (startDate) (where.date as Record<string, unknown>).gte = new Date(startDate)
    if (endDate) (where.date as Record<string, unknown>).lte = new Date(endDate + 'T23:59:59')
  }

  const [items, totals] = await Promise.all([
    db.cashTransaction.findMany({
      where,
      include: { account: { select: { id: true, name: true, type: true } } },
      orderBy: { date: 'desc' },
      take: Math.min(limit, 500),
    }),
    db.cashTransaction.groupBy({
      by: ['type', 'accountId'],
      where,
      _sum: { amount: true },
    }),
  ])

  // Özet TRY karşılığıdır: her hesabın tutarı kendi para biriminden çevrilir
  const [{ rates }, accounts] = await Promise.all([
    getFxToTry(),
    db.cashAccount.findMany({
      where: { id: { in: totals.map((t) => t.accountId) } },
      select: { id: true, currency: true },
    }),
  ])
  const rateOf = new Map(accounts.map((a) => [a.id, rates[a.currency] ?? 1]))
  const sumOf = (kind: string) =>
    totals
      .filter((t) => t.type === kind)
      .reduce((s, t) => s + (t._sum.amount ?? 0) * (rateOf.get(t.accountId) ?? 1), 0)
  const income = sumOf('gelir')
  const outcome = sumOf('gider')

  return ok({ items, summary: { income, outcome, net: income - outcome } })
}

// POST — manuel gelir/gider kaydı
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  const permErr = requirePermission(user, 'expenses.manage')
  if (permErr) return permErr

  const body = await req.json().catch(() => null)
  if (!body?.accountId) return err('Hesap seçilmelidir')
  if (!body?.description?.trim()) return err('Açıklama zorunludur')
  if (body.type !== 'gelir' && body.type !== 'gider') return err('Geçersiz hareket tipi')
  const amount = parseFloat(body.amount)
  if (isNaN(amount) || amount <= 0) return err('Geçersiz tutar')

  const account = await db.cashAccount.findFirst({
    where: { id: body.accountId, tenantId: user!.tenantId, archived: false },
  })
  if (!account) return err('Hesap bulunamadı', 404)

  const tx = await db.cashTransaction.create({
    data: {
      tenantId: user!.tenantId,
      accountId: account.id,
      type: body.type,
      category: body.category?.trim() || null,
      amount,
      description: String(body.description).trim(),
      date: body.date ? new Date(body.date) : new Date(),
      refType: 'manual',
      userId: user!.id,
    },
    include: { account: { select: { id: true, name: true, type: true } } },
  })

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'create',
    entity: 'cash_transaction',
    entityId: tx.id,
    after: { type: tx.type, amount, description: tx.description },
  })

  return ok(tx, 201)
}
