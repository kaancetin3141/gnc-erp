import { validateDeals } from '@/lib/deals'
import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err, safeJsonParse } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { getAppointmentContext } from '@/lib/appointment-perms'
import { ensureUniqueSlug } from '@/lib/slug'
import { geocodeAddress, addressQuery } from '@/lib/geocode'

async function geocodeProvider(id: string, query: string): Promise<void> {
  try {
    const hit = await geocodeAddress(query)
    await db.serviceProvider.update({
      where: { id },
      data: hit
        ? { lat: hit.lat, lng: hit.lng, geoCheckedAt: new Date() }
        : { geoCheckedAt: new Date() },
    })
    if (hit) console.log('[geocode]', id, hit.label)
  } catch (e) {
    console.error('[geocode] başarısız:', e instanceof Error ? e.message : e)
  }
}

// GET — tek hizmet veren (staff + services + appointments dahil)
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id } = await params
  const provider = await db.serviceProvider.findUnique({
    where: { id },
    include: {
      staff: { orderBy: { sortOrder: 'asc' } },
      services: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } },
      _count: { select: { appointments: true } },
    },
  })

  if (!provider) return err('İşletme bulunamadı', 404)
  if (provider.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Erişim reddedildi', 403)

  return ok({ ...provider, workingHoursParsed: safeJsonParse(provider.workingHours, {}) })
}

// PATCH — güncelle (İŞLETME AYARLARI — yalnız şirket admini / firma sahibi)
// Usta/çırak işletme ayarlarını (çalışma saatleri, otomatik onay vb.) değiştiremez.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id } = await params
  const existing = await db.serviceProvider.findUnique({ where: { id } })
  if (!existing) return err('İşletme bulunamadı', 404)
  if (existing.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Erişim reddedildi', 403)

  const ctx = await getAppointmentContext(user!, id)
  if (!ctx) return err('İşletme bulunamadı', 404)
  if (!ctx.isProviderAdmin) {
    return err('İşletme ayarları yalnızca işletme sahibi (şirket admini) tarafından değiştirilir', 403)
  }

  const body = await req.json()
  const updateData: Record<string, unknown> = {}
  const allowed = ['name', 'type', 'address', 'city', 'district', 'phone', 'email', 'photo', 'about', 'workingHours', 'isActive', 'autoApprove']
  for (const key of allowed) {
    if (key in body) updateData[key] = body[key]
  }
  // Çalışma saatleri — obje gelirse JSON string'e çevir (DB kolonu String)
  if (updateData.workingHours && typeof updateData.workingHours === 'object') {
    updateData.workingHours = JSON.stringify(updateData.workingHours)
  }

  if ('deals' in body) {
    const v = validateDeals(body.deals)
    if ('error' in v) return err(v.error, 400)
    updateData.deals = JSON.stringify(v.deals)
  }

  // Adres/il/ilçe değişti mi? Değiştiyse koordinatı yeniden bul.
  const addressTouched =
    ('address' in body && String(body.address ?? '') !== String(existing.address ?? '')) ||
    ('city' in body && String(body.city ?? '') !== String(existing.city ?? '')) ||
    ('district' in body && String(body.district ?? '') !== String(existing.district ?? ''))

  // Alan adı (slug) yoksa isimden otomatik üret — randevu sitesi adresi dolsun
  if (!existing.slug && (updateData.name || existing.name)) {
    updateData.slug = await ensureUniqueSlug(String(updateData.name ?? existing.name), async (s) =>
      !!(await db.serviceProvider.findUnique({ where: { slug: s }, select: { id: true } })),
    )
  }

  const updated = await db.serviceProvider.update({ where: { id }, data: updateData })

  // Arka planda geocode — ayarların kaydını bekletmez
  if (addressTouched) {
    const q = addressQuery([updated.address, updated.district, updated.city, 'Türkiye'])
    if (q) void geocodeProvider(id, q)
  }

  return ok(updated)
}

// DELETE (işletme silme — yalnız şirket admini)
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id } = await params
  const existing = await db.serviceProvider.findUnique({ where: { id } })
  if (!existing) return err('İşletme bulunamadı', 404)
  if (existing.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Erişim reddedildi', 403)

  const ctx = await getAppointmentContext(user!, id)
  if (!ctx) return err('İşletme bulunamadı', 404)
  if (!ctx.isProviderAdmin) {
    return err('İşletme silme yalnızca işletme sahibi (şirket admini) tarafından yapılır', 403)
  }

  await db.serviceProvider.delete({ where: { id } })
  return ok({ success: true })
}
