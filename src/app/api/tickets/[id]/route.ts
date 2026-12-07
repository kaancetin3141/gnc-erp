import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, requirePermission, ok, err } from '@/lib/api-utils'
import { hasPermission } from '@/lib/rbac'
import { writeAuditLog } from '@/lib/auth'

const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed']
const PRIORITIES = ['low', 'normal', 'high', 'urgent']

// PATCH alan yetki matrisi (UI'daki seçicilerle birebir uyumlu):
// · tickets.manage → tüm alanlar (durum, öncelik, atama, müşteri, konu, açıklama) + silme
// · tickets.view + talebin atananı/oluşturanı/oluşturanın yöneticisi → yalnızca DURUM
//   (yorum ekleme ayrı uçta: POST /api/tickets/[id]/comments — tickets.view yeterli)
const MANAGE_ONLY_FIELDS = ['priority', 'assigneeId', 'subject', 'description', 'customerId']

// GET — talep detayı + yorumlar
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  const viewErr = requirePermission(user, 'tickets.view')
  if (viewErr) return viewErr

  const { id } = await params
  const ticket = await db.ticket.findFirst({
    where: { id, tenantId: user!.tenantId },
    include: {
      customer: { select: { id: true, name: true } },
      assignee: { select: { id: true, name: true } },
      comments: { orderBy: { createdAt: 'asc' } },
    },
  })
  if (!ticket) return err('Talep bulunamadı', 404)

  return ok(ticket)
}

// PATCH — talebi güncelle
// Yumuşatılmış izin modeli: tickets.manage tüm alanları; tickets.view sahibi ve
// talebin atananı / oluşturanı / oluşturanın yöneticisi ise yalnızca durumu güncelleyebilir.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  const viewErr = requirePermission(user, 'tickets.view')
  if (viewErr) return viewErr
  const canManage = hasPermission(user!, 'tickets.manage')

  const { id } = await params
  const existing = await db.ticket.findFirst({
    where: { id, tenantId: user!.tenantId },
    include: { createdBy: { select: { id: true, managerId: true } } },
  })
  if (!existing) return err('Talep bulunamadı', 404)

  const isRelated =
    existing.assigneeId === user!.id ||
    existing.createdById === user!.id ||
    (existing.createdBy?.managerId != null && existing.createdBy.managerId === user!.id)
  if (!canManage && !isRelated) {
    return err('Bu talebi güncelleme yetkiniz yok', 403)
  }

  const body = await req.json().catch(() => null)
  if (!body) return err('Geçersiz istek')

  // Yönetici olmayanlar yalnızca DURUM gönderabilir; başka alan istenirse reddet
  if (!canManage && MANAGE_ONLY_FIELDS.some((k) => body[k] !== undefined)) {
    return err('Yalnızca talebin durumunu güncelleyebilirsiniz', 403)
  }

  const data: Record<string, unknown> = {}
  if (body.status) {
    if (!STATUSES.includes(body.status)) return err('Geçersiz durum')
    data.status = body.status
    if (body.status === 'resolved' || body.status === 'closed') {
      data.resolvedAt = existing.resolvedAt ?? new Date()
    } else {
      data.resolvedAt = null
    }
  }
  if (body.priority) {
    if (!PRIORITIES.includes(body.priority)) return err('Geçersiz öncelik')
    data.priority = body.priority
  }
  if (body.assigneeId !== undefined) {
    if (body.assigneeId) {
      // Superadmin platform tenant'ına bağlıdır ve her şirkete atanabilir
      const assignee = await db.user.findFirst({
        where: {
          id: body.assigneeId,
          OR: [{ tenantId: user!.tenantId }, { role: 'superadmin' }],
        },
        select: { id: true },
      })
      if (!assignee) return err('Atanacak kullanıcı bulunamadı', 404)
    }
    data.assigneeId = body.assigneeId || null
  }
  if (body.customerId !== undefined) {
    if (body.customerId) {
      // Superadmin tüm şirketlerin müşterilerini görebilir/ilişkilendirebilir
      const customer = await db.customer.findFirst({
        where: user!.role === 'superadmin'
          ? { id: body.customerId }
          : { id: body.customerId, tenantId: user!.tenantId },
        select: { id: true },
      })
      if (!customer) return err('Müşteri bulunamadı', 404)
    }
    data.customerId = body.customerId || null
  }
  if (typeof body.subject === 'string' && body.subject.trim()) data.subject = body.subject.trim()
  if (typeof body.description === 'string') data.description = body.description.trim() || null

  const ticket = await db.ticket.update({
    where: { id },
    data,
    include: {
      customer: { select: { id: true, name: true } },
      assignee: { select: { id: true, name: true } },
    },
  })

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'update',
    entity: 'ticket',
    entityId: id,
    before: { status: existing.status, priority: existing.priority },
    after: data,
  })

  return ok(ticket)
}

// DELETE — talebi sil
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  const permErr = requirePermission(user, 'tickets.manage')
  if (permErr) return permErr

  const { id } = await params
  const existing = await db.ticket.findFirst({ where: { id, tenantId: user!.tenantId } })
  if (!existing) return err('Talep bulunamadı', 404)

  await db.ticket.delete({ where: { id } })
  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'delete',
    entity: 'ticket',
    entityId: id,
    before: { code: existing.code, subject: existing.subject },
  })

  return ok({ deleted: true })
}
