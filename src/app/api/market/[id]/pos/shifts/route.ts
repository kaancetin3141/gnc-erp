import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { closeShift } from '@/lib/pos-shift'
import { nextNumber } from '@/lib/doc-number'
import { getSession, requirePermission, ok, err } from '@/lib/api-utils'

// ============================================================
// GET — vardiyalar (status filtresi: ?status=acik|kapali)
// ============================================================
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'market.view')
  if (permErr) return permErr

  const { id } = await params
  const market = await db.market.findUnique({ where: { id } })
  if (!market || market.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Market bulunamadı', 404)

  const { status } = Object.fromEntries(new URL(req.url).searchParams)
  const where: Record<string, unknown> = { marketId: id }
  if (status === 'acik' || status === 'kapali') where.status = status

  const shifts = await db.posShift.findMany({
    where,
    orderBy: { openingTime: 'desc' },
    include: {
      _count: { select: { sales: true } },
    },
    take: 100,
  })

  return ok({ items: shifts })
}

// ============================================================
// POST — vardiya aç (market.pos)
// Body: { openingCash, notes }
// ============================================================
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'market.pos')
  if (permErr) return permErr

  const { id } = await params
  const market = await db.market.findUnique({ where: { id } })
  if (!market || market.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Market bulunamadı', 404)

  // Açık vardiya var mı?
  const openShift = await db.posShift.findFirst({
    where: { marketId: id, status: 'acik' },
  })
  if (openShift) return err('Bu markette zaten açık vardiya var. Önce kapatın.', 409)

  const body = await req.json()
  const { openingCash, notes } = body as { openingCash?: number; notes?: string }

  // Negatif/NaN açılış nakdi Z raporundaki tüm nakit farklarını sapıtır
  const openingCashNum = Number(openingCash ?? 0)
  if (!Number.isFinite(openingCashNum) || openingCashNum < 0) {
    return err('Geçersiz açılış nakdi (negatif olamaz)', 400)
  }

  // Vardiya numarası: V-001, V-002...
  const existingNumbers = await db.posShift.findMany({ where: { marketId: id }, select: { number: true } })
  const number = nextNumber(existingNumbers.map((r) => r.number), 'V-')

  const shift = await db.posShift.create({
    data: {
      marketId: id,
      userId: user!.id,
      number,
      status: 'acik',
      openingCash: openingCashNum,
      notes: notes?.trim() || null,
    },
  })

  return ok(shift)
}

// ============================================================
// PATCH — toplu güncelleme (kapatma dahil)
// Body: { action: 'close', closingCash, notes }
// ============================================================
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'market.pos')
  if (permErr) return permErr

  const { id } = await params
  const market = await db.market.findUnique({ where: { id } })
  if (!market || market.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Market bulunamadı', 404)

  const body = await req.json()
  const { action, closingCash, notes } = body as {
    action?: string
    closingCash?: number
    notes?: string
  }

  if (action === 'close') {
    const openShift = await db.posShift.findFirst({
      where: { marketId: id, status: 'acik' },
    })
    if (!openShift) return err('Açık vardiya yok', 404)

    return ok(await closeShift(openShift, closingCash, notes))
  }

  return err('Geçersiz işlem', 400)
}
