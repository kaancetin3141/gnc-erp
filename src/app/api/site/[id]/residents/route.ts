import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import bcrypt from 'bcryptjs'

// GÜVENLİK (sızma testi bulgusu): eski sha256 hash yerine bcrypt (salted) kullanılır.
// Yeni şifreler passwordHash alanına yazılır; legacy password alanı null'a çekilir.

// TENANT İZOLASYONU (S2): site bu tenant'a ait mi? (superadmin bypass'lı —
// H-4: dues/complaints uçlarındaki desenle hizalandı)
async function checkSite(siteId: string, tenantId: string, isSuperadmin: boolean) {
  const site = await db.site.findUnique({ where: { id: siteId } })
  if (!site) return null
  if (site.tenantId !== tenantId && !isSuperadmin) return null
  return site
}

// ============================================================
// GET — site sakinleri listesi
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

  const residents = await db.resident.findMany({
    where: { siteId: id },
    orderBy: { name: 'asc' },
    include: {
      apartment: {
        select: { id: true, number: true, block: { select: { id: true, name: true } } },
      },
      _count: { select: { dues: true, complaints: true } },
    },
  })

  // Şifre hariç tut
  const safe = residents.map((r) => {
    const { password, passwordHash, ...rest } = r
    return { ...rest, hasPassword: !!passwordHash || !!password }
  })

  return ok({ items: safe })
}

// ============================================================
// POST — yeni sakin ekle (site.manage)
// Body: name, email, phone, password, type, apartmentId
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
  const { name, email, phone, password, type, apartmentId } = body as {
    name?: string; email?: string; phone?: string
    password?: string; type?: string; apartmentId?: string
  }

  if (!name || !name.trim()) return err('Sakin adı gerekli', 400)

  // Email benzersiz mi?
  if (email && email.trim()) {
    const existing = await db.resident.findFirst({
      where: { email: email.trim(), siteId: id },
    })
    if (existing) return err('Bu e-posta adresiyle kayıtlı sakin var', 400)
  }

  // Telefon benzersiz mi?
  if (phone && phone.trim()) {
    const existing = await db.resident.findFirst({
      where: { phone: phone.trim(), siteId: id },
    })
    if (existing) return err('Bu telefon ile kayıtlı sakin var', 400)
  }

  // Eğer daire seçildiyse, o daire boşta olmalı ve bu siteye ait olmalı
  if (apartmentId) {
    const apt = await db.apartment.findUnique({ where: { id: apartmentId } })
    if (!apt || apt.siteId !== id) return err('Daire bu siteye ait değil', 400)
    if (apt.residentId) return err('Bu dairede zaten bir sakin var', 400)
  }

  const newPwHash = password && password.trim() ? bcrypt.hashSync(password, 10) : null

  // H-6: sakin oluşturma + daireye atama TEK transaction içinde — eskiden
  // iki ayrı yazımdı; create başarılı olup apartment.update patlarsa sakin
  // daresiz kalıyordu, iki eşzamanlı istek aynı boş daireye iki sakin
  // atayabiliyordu. tenantId olarak sitenin tenant'ı kullanılır (normal
  // kullanıcı için user.tenantId ile birebir aynı; superadmin'de doğru tenant'a
  // yazmayı garanti eder).
  const result = await db.$transaction(async (tx) => {
    // Yarış savunması: daire transaction içinde HÂLÂ boş mu?
    if (apartmentId) {
      const aptNow = await tx.apartment.findUnique({
        where: { id: apartmentId },
        select: { residentId: true },
      })
      if (aptNow?.residentId) {
        return { ok: false as const, error: 'Bu dairede zaten bir sakin var' }
      }
    }

    const resident = await tx.resident.create({
      data: {
        tenantId: site.tenantId,
        siteId: id,
        name: name.trim(),
        email: email?.trim() || null,
        phone: phone?.trim() || null,
        password: null, // legacy alan artık kullanılmıyor
        passwordHash: newPwHash,
        type: type === 'kiraci' ? 'kiraci' : 'mal_sahibi',
        isOwner: type !== 'kiraci',
      },
      include: {
        apartment: { select: { id: true, number: true, block: { select: { id: true, name: true } } } },
      },
    })

    // Daireye ata
    if (apartmentId) {
      await tx.apartment.update({
        where: { id: apartmentId },
        data: { residentId: resident.id },
      })
    }

    return { ok: true as const, resident }
  })

  if (!result.ok) return err(result.error, 400)
  const resident = result.resident

  await writeAuditLog({
    tenantId: user.tenantId, actorId: user.id, action: 'create',
    entity: 'resident', entityId: resident.id,
    after: { name: resident.name, siteId: id },
  })

  const { password: _pw, passwordHash: _pwh, ...safe } = resident
  return ok({ ...safe, hasPassword: !!newPwHash })
}
