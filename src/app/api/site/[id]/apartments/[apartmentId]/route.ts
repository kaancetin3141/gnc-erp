import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'

// TENANT İZOLASYONU (S2) + H-4: superadmin bypass'ı eklendi (dues/complaints
// uçlarındaki desenle hizalandı)
async function checkApartmentForUser(apartmentId: string, tenantId: string, isSuperadmin: boolean) {
  const apt = await db.apartment.findUnique({
    where: { id: apartmentId },
    include: { site: true },
  })
  if (!apt) return null
  if (apt.site.tenantId !== tenantId && !isSuperadmin) return null
  return apt
}

// ============================================================
// PATCH — daire güncelle (site.manage)
// ============================================================
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; apartmentId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, apartmentId } = await params
  const apt = await checkApartmentForUser(apartmentId, user.tenantId, user.role === 'superadmin')
  if (!apt || apt.siteId !== id) return err('Daire bulunamadı', 404)

  const body = await req.json()
  const { number, floor, type, area, blockId, residentId } = body as {
    number?: string; floor?: number; type?: string; area?: number
    blockId?: string; residentId?: string | null
  }

  // Eğer blok değişiyorsa, yeni blok aynı siteye ait olmalı
  if (blockId && blockId !== apt.blockId) {
    const block = await db.block.findUnique({ where: { id: blockId } })
    if (!block || block.siteId !== apt.siteId) return err('Blok bu siteye ait değil', 400)
  }

  // H-5: numara değişiyorsa (veya blok değişimiyle çakışma ihtimali varsa)
  // aynı blokta mükerrer numara kontrolü — POST'ta varken PATCH'ta yoktu
  const newNumber = typeof number === 'string' && number.trim() ? number.trim() : null
  const effectiveBlockId = blockId || apt.blockId
  if (newNumber && (newNumber !== apt.number || effectiveBlockId !== apt.blockId)) {
    const dup = await db.apartment.findFirst({
      where: { blockId: effectiveBlockId, number: newNumber, NOT: { id: apartmentId } },
    })
    if (dup) return err('Bu blokta aynı numaraya sahip daire zaten var', 400)
  }

  // Eğer residentId verildiyse, o resident bu siteye ait olmalı
  if (residentId !== undefined && residentId !== null) {
    const resident = await db.resident.findUnique({ where: { id: residentId } })
    if (!resident || resident.siteId !== apt.siteId) return err('Sakin bu siteye ait değil', 400)
  }

  // H-5: sakin atama + daire güncelleme TEK transaction içinde. Eskiden
  // residentId değiştirilirken sakinin eski dairesi temizlenmiyordu — başka
  // daireye bağlı sakini bu daireye atamak Apartment.residentId @unique
  // ihlali (P2002) fırlatıp yakalanmamış 500 üretiyordu.
  let updated
  try {
    updated = await db.$transaction(async (tx) => {
      // 1) Hedef sakin başka bir daireye bağlıysa önce oradan çöz
      if (residentId && residentId !== apt.residentId) {
        const target = await tx.resident.findUnique({
          where: { id: residentId },
          include: { apartment: { select: { id: true } } },
        })
        if (target?.apartment && target.apartment.id !== apartmentId) {
          await tx.apartment.update({
            where: { id: target.apartment.id },
            data: { residentId: null },
          })
        }
      }
      // 2) Daireyi güncelle — hedef dairedeki eski sakin mevcut davranış
      // gereği sessizce ayrılır (residentId üzerine yazılır)
      return await tx.apartment.update({
        where: { id: apartmentId },
        data: {
          ...(newNumber ? { number: newNumber } : {}),
          ...(typeof floor === 'number' ? { floor } : {}),
          ...(typeof type === 'string' && type.trim() ? { type: type.trim() } : {}),
          ...(typeof area === 'number' ? { area } : {}),
          ...(blockId ? { blockId } : {}),
          ...(residentId !== undefined ? { residentId: residentId || null } : {}),
        },
        include: {
          block: { select: { id: true, name: true } },
          resident: { select: { id: true, name: true, phone: true } },
        },
      })
    })
  } catch (e) {
    // P2002: Apartment.residentId unique ihlali (yarış durumu) → anlamlı
    // mesajla 400 dön, yakalanmamış 500 yerine
    if ((e as { code?: string }).code === 'P2002') {
      return err('Bu sakin başka bir daireye kayıtlı', 400)
    }
    throw e
  }

  return ok(updated)
}

// ============================================================
// DELETE — daire sil (site.manage)
// ============================================================
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; apartmentId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, apartmentId } = await params
  const apt = await checkApartmentForUser(apartmentId, user.tenantId, user.role === 'superadmin')
  if (!apt || apt.siteId !== id) return err('Daire bulunamadı', 404)

  // H-8: MALİ GEÇMİŞ KORUMASI — daire silinirse cascade aidat geçmişini de
  // sessizce siler; kontrol + silme transaction içinde atomik yapılır
  // (kontrol ile silme arasında aidat üretilemez).
  const result = await db.$transaction(async (tx) => {
    const duesCount = await tx.dues.count({ where: { apartmentId } })
    if (duesCount > 0) return { blocked: true as const }
    await tx.apartment.delete({ where: { id: apartmentId } })
    return { blocked: false as const }
  })
  if (result.blocked) {
    return err('Bu daireye ait mali kayıt (aidat) var, silinemez', 400)
  }
  return ok({ success: true })
}
