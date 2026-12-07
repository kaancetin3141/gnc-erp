import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'

// TENANT İZOLASYONU: site bu tenant'a ait mi? (superadmin bypass'lı)
async function checkSite(siteId: string, tenantId: string, isSuperadmin: boolean) {
  const site = await db.site.findUnique({ where: { id: siteId } })
  if (!site) return null
  if (site.tenantId !== tenantId && !isSuperadmin) return null
  return site
}

// Duyuru tipi whitelist'i — denetim bulgusu: API'ye serbest metin yazılabiliyordu
const ANNOUNCEMENT_TYPES = ['genel', 'acil', 'aidat', 'bakim', 'etkinlik']

// Duyuruyu site bağlamında doğrula (tenant izolasyonu + URL siteId uyuşumu)
async function checkAnnouncement(announcementId: string, siteId: string) {
  const ann = await db.announcement.findUnique({ where: { id: announcementId } })
  if (!ann || ann.siteId !== siteId) return null
  return ann
}

// ============================================================
// PATCH — duyuru güncelle (site.manage)
// Body: title, content, type, isPinned, expiryDate
// ============================================================
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; announcementId: string }> },
) {
  const user = await getSession(req)
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, announcementId } = await params
  const site = await checkSite(id, user.tenantId, user.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const ann = await checkAnnouncement(announcementId, id)
  if (!ann) return err('Duyuru bulunamadı', 404)

  const body = await req.json()
  const { title, content, type, isPinned, expiryDate } = body as {
    title?: string; content?: string; type?: string
    isPinned?: boolean; expiryDate?: string | null
  }

  // Validasyon — boş başlık/içerik kabul edilmez
  if (title !== undefined && !String(title).trim()) return err('Başlık boş olamaz', 400)
  if (content !== undefined && !String(content).trim()) return err('İçerik boş olamaz', 400)
  // Denetim bulgusu: type whitelist yoktu — API'ye istediğimiz değer yazılabiliyordu
  if (type !== undefined && !ANNOUNCEMENT_TYPES.includes(type)) {
    return err(`Geçersiz duyuru tipi (geçerli: ${ANNOUNCEMENT_TYPES.join(', ')})`, 400)
  }

  const updated = await db.announcement.update({
    where: { id: announcementId },
    data: {
      ...(title !== undefined ? { title: String(title).trim() } : {}),
      ...(content !== undefined ? { content: String(content).trim() } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(isPinned !== undefined ? { isPinned: !!isPinned } : {}),
      ...(expiryDate !== undefined ? { expiryDate: expiryDate ? new Date(expiryDate) : null } : {}),
    },
  })

  await writeAuditLog({
    tenantId: site.tenantId,
    actorId: user.id,
    action: 'update',
    entity: 'announcement',
    entityId: announcementId,
    before: { title: ann.title, type: ann.type, isPinned: ann.isPinned },
    after: { title: updated.title, type: updated.type, isPinned: updated.isPinned },
  })

  return ok(updated)
}

// ============================================================
// DELETE — duyuru sil (site.manage)
// ============================================================
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; announcementId: string }> },
) {
  const user = await getSession(req)
  if (!user || (!user.permissions.includes('site.manage') && user.role !== 'superadmin')) {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id, announcementId } = await params
  const site = await checkSite(id, user.tenantId, user.role === 'superadmin')
  if (!site) return err('Site bulunamadı', 404)

  const ann = await checkAnnouncement(announcementId, id)
  if (!ann) return err('Duyuru bulunamadı', 404)

  await db.announcement.delete({ where: { id: announcementId } })

  await writeAuditLog({
    tenantId: site.tenantId,
    actorId: user.id,
    action: 'delete',
    entity: 'announcement',
    entityId: announcementId,
    before: { title: ann.title, content: ann.content, siteId: id },
  })

  return ok({ success: true })
}
