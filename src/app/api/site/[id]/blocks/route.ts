import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'

// TENANT İZOLASYONU (S2): site bu tenant'a ait mi? (superadmin bypass'lı —
// H-4: dues/complaints uçlarındaki desenle hizalandı)
async function checkSite(siteId: string, tenantId: string, isSuperadmin: boolean) {
  const site = await db.site.findUnique({ where: { id: siteId } })
  if (!site) return null
  if (site.tenantId !== tenantId && !isSuperadmin) return null
  return site
}

// ============================================================
// GET — sitenin blokları
// ============================================================
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.view') && user.role !== 'superadmin')) {
    return err('Bu modül için yetkiniz yok', 403)
  }

  const { id } = await params
  const site = await checkSite(id, user.tenantId, user.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const blocks = await db.block.findMany({
    where: { siteId: id },
    orderBy: { name: 'asc' },
    include: {
      _count: { select: { apartments: true } },
      apartments: {
        orderBy: { number: 'asc' },
        include: {
          resident: { select: { id: true, name: true, phone: true, type: true } },
        },
      },
    },
  })

  // Sayısal daire sıralaması: string orderBy "10" < "2" sıraladığı için
  // her bloğun daireleri JS tarafında localeCompare(numeric) ile sıralanır.
  for (const b of blocks) {
    b.apartments.sort((x, y) => x.number.localeCompare(y.number, 'tr', { numeric: true }))
  }

  return ok({ items: blocks })
}

// ============================================================
// POST — yeni blok ekle (site.manage)
// ============================================================
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id } = await params
  const site = await checkSite(id, user.tenantId, user.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const body = await req.json()
  const { name, floors } = body as { name?: string; floors?: number }

  if (!name || !name.trim()) return err('Blok adı gerekli', 400)

  const block = await db.block.create({
    data: {
      siteId: id,
      name: name.trim(),
      floors: typeof floors === 'number' && floors > 0 ? floors : 5,
    },
  })

  return ok(block)
}
