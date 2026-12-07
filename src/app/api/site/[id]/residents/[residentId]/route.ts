import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import bcrypt from 'bcryptjs'

// TENANT İZOLASYONU (S2): sakin bu tenant'a ait mi? (superadmin bypass'lı —
// H-4: dues/complaints uçlarındaki desenle hizalandı)
async function checkResidentForUser(residentId: string, tenantId: string, isSuperadmin: boolean) {
  const r = await db.resident.findUnique({
    where: { id: residentId },
    include: { site: true, apartment: { include: { block: true } } },
  })
  if (!r) return null
  if (r.tenantId !== tenantId && !isSuperadmin) return null
  return r
}

// ============================================================
// PATCH — sakin güncelle (site.manage)
// ============================================================
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; residentId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, residentId } = await params
  const resident = await checkResidentForUser(residentId, user.tenantId, user.role === 'superadmin')
  if (!resident) return err('Sakin bulunamadı', 404)
  // H-6: URL'deki siteId ile sakinin siteId'si uyuşmalı — aksi halde başka
  // sitenin bağlamında bu sakin manipüle edilebilirdi
  if (resident.siteId !== id) return err('Sakin bulunamadı', 404)

  const body = await req.json()
  const { name, email, phone, password, type, isActive, apartmentId } = body as {
    name?: string; email?: string; phone?: string; password?: string
    type?: string; isActive?: boolean; apartmentId?: string | null
  }

  // Email/telefon benzersizlik kontrolü
  if (email && email.trim() && email !== resident.email) {
    const existing = await db.resident.findFirst({
      where: { email: email.trim(), siteId: resident.siteId, NOT: { id: residentId } },
    })
    if (existing) return err('Bu e-posta adresiyle kayıtlı başka sakin var', 400)
  }
  if (phone && phone.trim() && phone !== resident.phone) {
    const existing = await db.resident.findFirst({
      where: { phone: phone.trim(), siteId: resident.siteId, NOT: { id: residentId } },
    })
    if (existing) return err('Bu telefon ile kayıtlı başka sakin var', 400)
  }

  // Daire değişimi — FK Apartment tarafında (Apartment.residentId)
  // Hedef daireyi yazım başlamadan ÖNCE doğrula (eski kod bu kontrolü eski
  // daireyi boşalttıktan SONRA yapıyordu — hata durumunda sakin daresiz kalıyordu)
  if (apartmentId) {
    const apt = await db.apartment.findUnique({ where: { id: apartmentId } })
    if (!apt || apt.siteId !== resident.siteId) return err('Daire bu siteye ait değil', 400)
  }

  // H-6: tüm çok-adımlı yazımlar (eski daireyi boşalt, hedef daireyi boşalt,
  // ata, sakini güncelle) TEK transaction içinde — yarıda kalma durumunda
  // sakin daresiz kalmaz, eşzamanlı istekler aynı daireye iki sakin atayamaz
  let updated
  try {
    updated = await db.$transaction(async (tx) => {
      if (apartmentId !== undefined) {
        // Eski daireden temizle — sakinin ŞU ANKİ dairesi transaction
        // içinde taze okunur (yarış koşullarına karşı)
        const currentApt = await tx.apartment.findFirst({
          where: { residentId },
          select: { id: true },
        })
        if (currentApt) {
          await tx.apartment.update({
            where: { id: currentApt.id },
            data: { residentId: null },
          })
        }
        // Yeni daireye ata
        if (apartmentId) {
          // Hedef dairede başkası varsa önce onu boşalt (mevcut davranış)
          const target = await tx.apartment.findUnique({
            where: { id: apartmentId },
            select: { residentId: true },
          })
          if (target?.residentId && target.residentId !== residentId) {
            await tx.apartment.update({
              where: { id: apartmentId },
              data: { residentId: null },
            })
          }
          await tx.apartment.update({
            where: { id: apartmentId },
            data: { residentId },
          })
        }
      }

      return await tx.resident.update({
        where: { id: residentId },
        data: {
          ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
          ...(email !== undefined ? { email: email?.trim() || null } : {}),
          ...(phone !== undefined ? { phone: phone?.trim() || null } : {}),
          ...(password !== undefined && password && password.trim()
            ? { passwordHash: bcrypt.hashSync(password, 10), password: null }
            : {}),
          ...(type === 'kiraci' ? { type: 'kiraci', isOwner: false } : {}),
          ...(type === 'mal_sahibi' ? { type: 'mal_sahibi', isOwner: true } : {}),
          ...(typeof isActive === 'boolean' ? { isActive } : {}),
        },
        include: {
          apartment: { select: { id: true, number: true, block: { select: { id: true, name: true } } } },
        },
      })
    })
  } catch (e) {
    // P2002: Apartment.residentId unique ihlali — eşzamanlı taşıma çakışması
    if ((e as { code?: string }).code === 'P2002') {
      return err('Daire ataması çakıştı (sakin başka daireye taşınıyor olabilir), tekrar deneyin', 409)
    }
    throw e
  }

  // Audit log'a şifre/hash YAZILMAZ — tam nesne yerine hassas alanlar strip edilir
  const { password: _rPw, passwordHash: _rPh, ...residentSafe } = resident
  const { password: _uPw, passwordHash: _uPh, ...updatedSafe } = updated
  await writeAuditLog({
    tenantId: user.tenantId, actorId: user.id, action: 'update',
    entity: 'resident', entityId: residentId, before: residentSafe, after: updatedSafe,
  })

  return ok({ ...updatedSafe, hasPassword: !!updated.passwordHash || !!updated.password })
}

// ============================================================
// DELETE — sakin sil (site.manage)
// ============================================================
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; residentId: string }> },
) {
  const user = await getSession(req)
  // H-4: superadmin bypass'ı — dues/complaints uçlarındaki desenle hizalandı
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, residentId } = await params
  const resident = await checkResidentForUser(residentId, user.tenantId, user.role === 'superadmin')
  if (!resident) return err('Sakin bulunamadı', 404)
  // H-6: URL'deki siteId ile sakinin siteId'si uyuşmalı
  if (resident.siteId !== id) return err('Sakin bulunamadı', 404)

  await db.resident.delete({ where: { id: residentId } })

  await writeAuditLog({
    tenantId: user.tenantId, actorId: user.id, action: 'delete',
    entity: 'resident', entityId: residentId, before: { name: resident.name },
  })

  return ok({ success: true })
}
