import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'

// TENANT İZOLASYONU (S2) + H-4: superadmin bypass'ı eklendi
async function checkBlockForUser(blockId: string, tenantId: string, isSuperadmin: boolean) {
  const block = await db.block.findUnique({
    where: { id: blockId },
    include: { site: true },
  })
  if (!block) return null
  if (block.site.tenantId !== tenantId && !isSuperadmin) return null
  return block
}

// ============================================================
// PATCH — blok güncelle (site.manage)
// ============================================================
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; blockId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, blockId } = await params
  const block = await checkBlockForUser(blockId, user.tenantId, user.role === 'superadmin')
  if (!block || block.siteId !== id) return err('Blok bulunamadı', 404)

  const body = await req.json()
  const { name, floors } = body as { name?: string; floors?: number }

  const updated = await db.block.update({
    where: { id: blockId },
    data: {
      ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
      ...(typeof floors === 'number' && floors > 0 ? { floors } : {}),
    },
  })

  return ok(updated)
}

// ============================================================
// DELETE — blok sil (site.manage)
// ============================================================
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; blockId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, blockId } = await params
  const block = await checkBlockForUser(blockId, user.tenantId, user.role === 'superadmin')
  if (!block || block.siteId !== id) return err('Blok bulunamadı', 404)

  // H-8: MALİ GEÇMİŞ KORUMASI — blok silinirse cascade dairelerin aidat
  // geçmişini de sessizce siler. Site silmede duesCount guard varken blok
  // silmede yoktu; kontrol + silme transaction içinde atomik yapılır (kontrol
  // ile silme arasında aidat üretilemez).
  const result = await db.$transaction(async (tx) => {
    const duesCount = await tx.dues.count({ where: { apartment: { blockId } } })
    if (duesCount > 0) return { blocked: true as const }
    await tx.block.delete({ where: { id: blockId } })
    return { blocked: false as const }
  })
  if (result.blocked) {
    return err('Bu bloğa ait mali kayıt (aidat) var, silinemez', 400)
  }
  return ok({ success: true })
}
