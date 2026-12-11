import { NextRequest } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok } from '@/lib/api-utils'
import { isAdminRole } from '@/lib/rbac'

// ============================================================
// GET /api/appointments/feed?since=<ISO>
// YENİ RANDEVU AKIŞI — bildirim zili + otomatik liste yenileme.
//
// Mantık: istemci önce since olmadan çağırır → boş liste + sunucu
// saati (baseline) döner. Sonraki poll'lerde bu saati since olarak
// geri gönderir; o andan sonra OLUŞTURULAN randevular döner.
//
// Kapsam (rol bazlı):
//   superadmin      → platform geneli (tüm işletmeler)
//   admin           → kendi şirketinin tüm işletmeleri
//   usta/çırak      → yalnız kendi personel kaydına bağlı randevular
//
// Kullanıcının KENDİ oluşturduğu manuel randevular (createdByUserId)
// bildirime girmez — zil yalnız "dışarıdan gelen" randevularda çalar.
// ============================================================

export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  // Sunucu saati ÖLÇÜMDEN ÖNCE alınır → sorgu çalışırken oluşan
  // randevular bir sonraki turda yakalanır (boşluk/çift sayım olmaz).
  const now = new Date()

  const { searchParams } = new URL(req.url)
  const sinceParam = searchParams.get('since')
  let since: Date | null = null
  if (sinceParam) {
    const parsed = new Date(sinceParam)
    if (!isNaN(parsed.getTime())) since = parsed
  }

  // Baseline turu: since yok/geçersiz → sadece saat ver, liste boş.
  // (İstemci ilk açılışta eski randevular için zil çalmasın.)
  if (!since) return ok({ items: [], now: now.toISOString() })

  const where: Prisma.AppointmentWhereInput = {
    createdAt: { gt: since },
    // NULL tuzağı: Prisma'da { not: id } NULL satırları eler —
    // web randevuları (createdByUserId=null) dahil edilmeli.
    OR: [{ createdByUserId: null }, { createdByUserId: { not: user!.id } }],
  }
  if (user!.role === 'superadmin') {
    // Program admini — platform geneli
  } else if (isAdminRole(user!.role)) {
    // Şirket admini — kendi şirketinin işletmeleri
    where.provider = { tenantId: user!.tenantId }
  } else {
    // Personel (usta/çırak) — yalnız kendi randevuları
    where.staff = { userId: user!.id }
  }

  const items = await db.appointment.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 20,
    include: {
      service: { select: { id: true, name: true } },
      staff: { select: { id: true, name: true } },
      provider: { select: { id: true, name: true } },
    },
  })

  return ok({
    items: items.map((a) => ({
      id: a.id,
      customerName: a.customerName,
      customerPhone: a.customerPhone,
      date: a.date,
      status: a.status,
      source: a.source,
      createdAt: a.createdAt,
      providerId: a.providerId,
      providerName: a.provider.name,
      service: a.service,
      staff: a.staff,
    })),
    now: now.toISOString(),
  })
}
