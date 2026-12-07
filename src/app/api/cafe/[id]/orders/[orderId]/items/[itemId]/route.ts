import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { notifyCafe } from '@/lib/cafe-realtime'

const VALID_ITEM_STATUSES = ['bekliyor', 'hazirlaniyor', 'hazir', 'servis_edildi']

// ============================================================
// PATCH — sipariş kalemi durumu güncelle
//  barmen: 'hazirlaniyor' → 'hazir'  (bar istasyonu, kasa görür)
//  komi: 'hazir' → 'servis_edildi'   (müşteriye teslim)
//  mutfak: 'hazirlaniyor' → 'hazir'  (kitchen istasyonu)
// ============================================================
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; orderId: string; itemId: string }> },
) {
  const user = await getSession(req)
  // HATA-10: oturum kontrolü — requireAuth yoksa oturumsuz istekte aşağıdaki
  // user!.tenantId erişimi null patlar (TypeError → 500). Diğer cafe route'ları
  // ile aynı desen: oturum yoksa düzgün 401 döner.
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id, orderId, itemId } = await params
  const cafe = await db.cafe.findUnique({ where: { id } })
  if (!cafe || cafe.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Kafe bulunamadı', 404)

  // Yetki: barmen 'cafe.bar', komi/kasa 'cafe.kitchen', admin her ikisi de
  const hasBar = !!user && user.permissions.includes('cafe.bar')
  const hasKitchen = !!user && user.permissions.includes('cafe.kitchen')
  if (!hasBar && !hasKitchen) return err('Bu işlem için yetkiniz yok', 403)

  const order = await db.cafeOrder.findUnique({ where: { id: orderId } })
  if (!order || order.cafeId !== id) return err('Sipariş bulunamadı', 404)

  // Ödenmiş/iptal edilmiş adisyonun kalemleri değiştirilemez (K12) —
  // geçmiş ciro ve mutfak kayıtları bozulur.
  if (!['acik', 'hazirlaniyor', 'hazir'].includes(order.status)) {
    return err('Ödenmiş veya iptal edilmiş adisyonun kalemleri değiştirilemez', 400)
  }

  const item = await db.cafeOrderItem.findUnique({ where: { id: itemId } })
  if (!item || item.orderId !== orderId) return err('Sipariş kalemi bulunamadı', 404)

  const body = await req.json()
  const { status } = body as { status?: string }
  if (!status || !VALID_ITEM_STATUSES.includes(status)) {
    return err('Geçersiz durum', 400)
  }

  // İstasyon kontrolü — barmen sadece bar, mutfak sadece kitchen/dessert
  if (hasBar && !hasKitchen && item.station !== 'bar') {
    return err('Bu kalem bar istasyonuna ait değil', 403)
  }
  if (hasKitchen && !hasBar && item.station === 'bar') {
    return err('Bu kalem bar istasyonuna ait', 403)
  }

  // 'servis_edildi' için öncül 'hazir' olmalı (sadece komi yapar)
  if (status === 'servis_edildi' && item.status !== 'hazir') {
    return err('Kalem önce hazırlanmalı (hazir) sonra servis edilebilir', 400)
  }

  const updated = await db.cafeOrderItem.update({
    where: { id: itemId },
    data: { status },
  })

  // Siparişin tüm kalemleri 'hazir' mi? -> order.status='hazir'
  // (tümü 'servis_edildi' olmuşsa da 'hazir' kalır — ödeme beklenir;
  // eski iki dal aynı sonucu üretiyordu, tekilleştirildi)
  if (status === 'hazir') {
    const allItems = await db.cafeOrderItem.findMany({
      where: { orderId },
      select: { status: true },
    })
    const allReady =
      allItems.length > 0 &&
      allItems.every((i) => i.status === 'hazir' || i.status === 'servis_edildi')
    if (allReady) {
      await db.cafeOrder.update({
        where: { id: orderId },
        data: { status: 'hazir' },
      })
    }
  }

  // Kalem hazırlanmaya alındıysa sipariş 'hazirlaniyor'a düşer —
  // order 'hazir' iken bir kalem yeniden hazırlanmaya alınırsa 'hazir'
  // görünmesi yanıltıcıdır (mutfak/bar hâlâ çalışıyor).
  if (status === 'hazirlaniyor' && (order.status === 'acik' || order.status === 'hazir')) {
    await db.cafeOrder.update({
      where: { id: orderId },
      data: { status: 'hazirlaniyor' },
    })
  }

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'update',
    entity: 'cafe_order_item',
    entityId: itemId,
    before: { status: item.status },
    after: { status: updated.status },
  })

  // Canlı bildirim: bar/mutfak/komi/kasa kalem durumu akışı anında senkronize olur
  notifyCafe(user!.tenantId, id, 'order-update', {
    orderId,
    action: 'item-status',
    itemId,
    number: order.number,
    itemName: item.name,
    before: item.status,
    after: updated.status,
    actorName: user!.name,
  })

  return ok(updated)
}
