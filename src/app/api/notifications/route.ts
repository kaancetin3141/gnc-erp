import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, getVisibilityFilter } from '@/lib/api-utils'
import { dateToLocalISO } from '@/lib/format'

// GET /api/notifications — real notification feed for the bell icon
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const visFilter = await getVisibilityFilter(user!)
  const now = new Date()
  const staleDate = new Date()
  staleDate.setDate(staleDate.getDate() - 30)
  const next3Days = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)

  const taskFilter = {
    tenantId: user!.tenantId,
    status: 'acik',
    ...(visFilter.ownerId ? { assigneeId: visFilter.ownerId } : {}),
  }

  const customerFilter = {
    tenantId: user!.tenantId,
    ...(visFilter.ownerId ? { ownerId: visFilter.ownerId } : {}),
  }

  const dealFilter = {
    tenantId: user!.tenantId,
    stage: { notIn: ['kazanıldı', 'kaybedildi'] },
    ...(visFilter.ownerId ? { ownerId: visFilter.ownerId } : {}),
  }

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

  const [overdueTasks, reminderTasks, dueSoonTasks, staleCustomers, dealsClosingSoon, wonDealsToday, pendingAppointments, upcomingAppointments, openedSlots] = await Promise.all([
    db.task.findMany({
      where: { ...taskFilter, dueDate: { lt: now } },
      include: { customer: { select: { id: true, name: true } } },
      orderBy: { dueDate: 'asc' },
      take: 5,
    }),
    // Hatırlatma saati konmuş, bugünün görevleri (saati gelenler aşağıda seçilir)
    db.task.findMany({
      where: { ...taskFilter, reminderTime: { not: null }, dueDate: { gte: todayStart, lt: todayEnd } },
      include: { customer: { select: { id: true, name: true } } },
      orderBy: { reminderTime: 'asc' },
      take: 20,
    }),
    db.task.findMany({
      where: { ...taskFilter, dueDate: { gte: now, lte: next3Days } },
      include: { customer: { select: { id: true, name: true } } },
      orderBy: { dueDate: 'asc' },
      take: 5,
    }),
    db.customer.count({
      where: {
        ...customerFilter,
        OR: [{ lastActivityAt: { lt: staleDate } }, { lastActivityAt: null }],
      },
    }),
    db.deal.findMany({
      where: { ...dealFilter, expectedCloseDate: { gte: now, lte: next3Days } },
      include: { customer: { select: { id: true, name: true } } },
      orderBy: { expectedCloseDate: 'asc' },
      take: 5,
    }),
    db.deal.count({
      where: {
        ...dealFilter,
        stage: 'kazanıldı',
        updatedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
      },
    }),
    // Onay bekleyen randevular (işletmeye uyarı)
    db.appointment.findMany({
      where: {
        status: 'beklemede',
        date: { gte: now },
        provider: { tenantId: user!.tenantId },
      },
      include: {
        provider: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: { date: 'asc' },
      take: 5,
    }),
    // Önümüzdeki 24 saatteki onaylı randevular (hatırlatma)
    db.appointment.findMany({
      where: {
        status: 'onaylandi',
        date: { gte: now, lte: new Date(now.getTime() + 24 * 60 * 60 * 1000) },
        provider: { tenantId: user!.tenantId },
      },
      include: {
        provider: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: { date: 'asc' },
      take: 5,
    }),
    // Yeni açılan slotlar — son 48 saatte iptal edilmiş GELECEK randevular
    // (bekleme listesinde aynı gün bekleyen varsa "Açılan slot" bildirimi üretilir)
    db.appointment.findMany({
      where: {
        status: 'iptal',
        date: { gte: now },
        updatedAt: { gte: new Date(now.getTime() - 48 * 60 * 60 * 1000) },
        provider: { tenantId: user!.tenantId },
      },
      include: {
        provider: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    }),
  ])

  const notifications: Array<{
    id: string
    type: 'overdue_task' | 'due_soon_task' | 'task_reminder' | 'stale_customer' | 'deal_closing' | 'won_deal' | 'appointment_pending' | 'appointment_reminder' | 'waitlist_ready' | 'whatsapp_queued'
    severity: 'urgent' | 'warning' | 'info' | 'success'
    title: string
    description: string
    entityId?: string
    entityType?: 'task' | 'customer' | 'deal' | 'appointment' | 'whatsapp'
    meta?: Record<string, unknown>
  }> = []

  for (const t of overdueTasks) {
    const daysOver = Math.floor((now.getTime() - new Date(t.dueDate).getTime()) / (1000 * 60 * 60 * 24))
    notifications.push({
      id: `ot_${t.id}`,
      type: 'overdue_task',
      severity: 'urgent',
      title: t.title,
      description: `${daysOver} gün gecikmiş görev${t.customer ? ` · ${t.customer.name}` : ''}`,
      entityId: t.customer?.id,
      entityType: 'customer',
      meta: { taskId: t.id, priority: t.priority, daysOver },
    })
  }

  const today = dateToLocalISO(now)
  const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  for (const t of reminderTasks) {
    if (t.reminderTime! > clock) continue
    notifications.push({
      id: `tr_${t.id}_${today}`,
      type: 'task_reminder',
      severity: 'warning',
      title: t.title,
      description: `Hatırlatma ${t.reminderTime}${t.customer ? ` · ${t.customer.name}` : ''}`,
      entityId: t.customer?.id,
      entityType: 'customer',
      meta: { taskId: t.id, priority: t.priority },
    })
  }

  for (const t of dueSoonTasks) {
    const hoursLeft = Math.floor((new Date(t.dueDate).getTime() - now.getTime()) / (1000 * 60 * 60))
    notifications.push({
      id: `ds_${t.id}`,
      type: 'due_soon_task',
      severity: hoursLeft < 24 ? 'warning' : 'info',
      title: t.title,
      description: `${hoursLeft < 24 ? `${hoursLeft} saat` : `${Math.floor(hoursLeft / 24)} gün`} içinde${t.customer ? ` · ${t.customer.name}` : ''}`,
      entityId: t.customer?.id,
      entityType: 'customer',
      meta: { taskId: t.id, priority: t.priority, hoursLeft },
    })
  }

  if (staleCustomers > 0) {
    notifications.push({
      id: 'stale_customers',
      type: 'stale_customer',
      severity: 'warning',
      title: `${staleCustomers} iletişimsiz müşteri`,
      description: '30+ gündür iletişim kurulmamış',
      entityType: 'customer',
    })
  }

  for (const d of dealsClosingSoon) {
    const daysLeft = Math.floor((new Date(d.expectedCloseDate!).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    notifications.push({
      id: `dc_${d.id}`,
      type: 'deal_closing',
      severity: 'info',
      title: d.title,
      description: `${daysLeft === 0 ? 'Bugün' : daysLeft === 1 ? 'Yarın' : `${daysLeft} gün`} kapanış · ${d.customer.name}`,
      entityId: d.customer.id,
      entityType: 'customer',
      meta: { dealId: d.id, value: d.value, currency: d.currency },
    })
  }

  if (wonDealsToday > 0) {
    notifications.push({
      id: `won_today_${today}`,
      type: 'won_deal',
      severity: 'success',
      title: `${wonDealsToday} fırsat kazanıldı!`,
      description: 'Son 24 saatte',
    })
  }

  // Onay bekleyen randevular — otomatik onay kapalıysa işletme onaylamalı
  for (const a of pendingAppointments) {
    const hoursWaiting = Math.floor((now.getTime() - new Date(a.createdAt).getTime()) / (1000 * 60 * 60))
    notifications.push({
      id: `ap_${a.id}`,
      type: 'appointment_pending',
      severity: 'urgent',
      title: `Onay bekleyen randevu — ${a.customerName}`,
      description: `${a.service?.name ?? 'Hizmet'} · ${formatDateTimeLabel(a.date)} · ${hoursWaiting} saatten uzun süredir bekliyor`,
      entityType: 'appointment',
      meta: { appointmentId: a.id, providerName: a.provider.name, appointmentNo: a.id.slice(-8).toUpperCase() },
    })
  }

  // Yaklaşan onaylı randevular — hatırlatma
  for (const a of upcomingAppointments) {
    const hoursLeft = Math.floor((new Date(a.date).getTime() - now.getTime()) / (1000 * 60 * 60))
    notifications.push({
      id: `ar_${a.id}`,
      type: 'appointment_reminder',
      severity: hoursLeft <= 3 ? 'warning' : 'info',
      title: `Yaklaşan randevu — ${a.customerName}`,
      description: `${a.service?.name ?? 'Hizmet'} · ${formatDateTimeLabel(a.date)} · ${hoursLeft <= 0 ? 'şimdi' : `${hoursLeft} saat sonra`}`,
      entityType: 'appointment',
      meta: { appointmentId: a.id, providerName: a.provider.name, appointmentNo: a.id.slice(-8).toUpperCase(), reminderSent: a.reminderSent },
    })
  }

  // Açılan slotlar — iptal edilen gelecek randevu için aynı gün + aynı işletmede
  // 'waiting' durumdaki bekleme müşterisi varsa işletmeyi uyar (slot kapatılmadan arayın)
  for (const a of openedSlots) {
    const dayStart = new Date(Date.UTC(a.date.getUTCFullYear(), a.date.getUTCMonth(), a.date.getUTCDate()))
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000)
    const waitingCount = await db.waitlistEntry.count({
      where: {
        providerId: a.providerId,
        status: 'waiting',
        preferredDate: { gte: dayStart, lt: dayEnd },
      },
    })
    if (waitingCount > 0) {
      notifications.push({
        id: `wr_${a.id}`,
        type: 'waitlist_ready',
        severity: 'warning',
        title: `Açılan slot: ${waitingCount} bekleyen müşteri`,
        description: `${a.service?.name ?? 'Hizmet'} · ${formatDateTimeLabel(a.date)} iptal edildi — bekleme listesinden arayın`,
        entityType: 'appointment',
        meta: {
          appointmentId: a.id,
          providerName: a.provider.name,
          appointmentNo: a.id.slice(-8).toUpperCase(),
          waitlistCount: waitingCount,
        },
      })
    }
  }

  // Kuyrukta bekleyen WhatsApp mesajları — Merkez'den gönderilmeyi bekliyor
  const [statsQueuedWa, oldestQueuedWa, newestQueuedWa] = await Promise.all([
    db.whatsAppMessage.count({
      where: { tenantId: user!.tenantId, status: 'kuyrukta' },
    }),
    db.whatsAppMessage.findFirst({
      where: { tenantId: user!.tenantId, status: 'kuyrukta' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, customerName: true, contextNo: true },
    }),
    db.whatsAppMessage.findFirst({
      where: { tenantId: user!.tenantId, status: 'kuyrukta' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    }),
  ])
  if (oldestQueuedWa) {
    const waitingHours = Math.floor((now.getTime() - new Date(oldestQueuedWa.createdAt).getTime()) / (1000 * 60 * 60))
    notifications.push({
      // Kimlik en yeni mesaja bağlı: okunduktan sonra yeni mesaj gelirse zil yeniden yanar
      id: `whatsapp_queued_${newestQueuedWa?.id}`,
      type: 'whatsapp_queued',
      severity: waitingHours >= 24 ? 'warning' : 'info',
      title: `${statsQueuedWa} gönderilmemiş WhatsApp mesajı`,
      description: waitingHours >= 1
        ? `En eski: ${oldestQueuedWa.customerName ?? oldestQueuedWa.contextNo ?? '—'} · ${waitingHours} saattir kuyrukta`
        : 'WhatsApp Merkezinden tek tıkla gönderebilirsiniz',
      entityType: 'whatsapp',
      meta: { queuedCount: statsQueuedWa, oldestAt: oldestQueuedWa.createdAt },
    })
  }

  const urgentCount = notifications.filter((n) => n.severity === 'urgent').length
  const totalCount = notifications.length

  return ok({ notifications, urgentCount, totalCount })
}

function formatDateTimeLabel(d: Date | string) {
  const dt = new Date(d)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(dt.getDate())}.${pad(dt.getMonth() + 1)} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}
