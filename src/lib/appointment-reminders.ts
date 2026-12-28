import type { Prisma } from '@prisma/client'
import { db } from './db'
import { writeAuditLog } from './auth'
import { normalizePhone } from './format'
import { buildAppointmentEmailHtml, getSmtpConfig, sendMail } from './mailer'

// ============================================================
// YAKLAŞAN RANDEVU HATIRLATMASI
//
// · Yalnız GELECEKTEKİ onaylı randevular; geçmişe dönük gönderim olmaz.
//   Servis günlerce kapalı kalsa bile birikmiş hatırlatma gönderilmez.
// · Bir günden önce alınan randevu 24 saat kala, aynı gün/ertesi gün için
//   alınan randevu 3 saat kala hatırlatılır. 3 saatten az kala alınan
//   randevuya hatırlatma gitmez (müşteri zaten az önce aldı).
// · Kanal: işletmenin SMTP ayarı ve müşterinin e-postası varsa e-posta;
//   yoksa WhatsApp Merkezi kuyruğu (personel tek tıkla gönderir).
// · reminderSentAt ÖNCE yazılır: iki çalışma çakışsa da müşteriye ikinci
//   kez gönderilmez.
// ============================================================

const HOUR = 60 * 60 * 1000
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const include = {
  provider: { select: { name: true, phone: true, address: true, tenantId: true } },
  staff: { select: { name: true } },
  service: { select: { name: true } },
} satisfies Prisma.AppointmentInclude

type Appt = Prisma.AppointmentGetPayload<{ include: typeof include }>

const pad = (n: number) => String(n).padStart(2, '0')
const dateLabel = (d: Date) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`
const timeLabel = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const apptNo = (a: { id: string }) => a.id.slice(-8).toUpperCase()

/** Hatırlatma zamanı geldi mi? */
export function isReminderDue(a: { date: Date; createdAt: Date }, now: Date): boolean {
  const left = a.date.getTime() - now.getTime()
  const notice = a.date.getTime() - a.createdAt.getTime()
  if (left <= 0 || notice <= 3 * HOUR) return false
  return left <= (notice > 24 * HOUR ? 24 : 3) * HOUR
}

/** Şu an gönderilecek hatırlatmalar */
export async function findDueReminders(now = new Date()): Promise<Appt[]> {
  const upcoming = await db.appointment.findMany({
    where: {
      status: 'onaylandi',
      reminderSentAt: null,
      date: { gt: now, lte: new Date(now.getTime() + 24 * HOUR) },
    },
    include,
    orderBy: { date: 'asc' },
  })
  return upcoming.filter((a) => isReminderDue(a, now))
}

// Geçmişte kalan, iptal edilen veya saati değişen randevunun kuyrukta bekleyen
// hatırlatması artık yanlıştır — personel yanlışlıkla göndermesin.
async function cancelOutdatedQueue(now: Date): Promise<number> {
  const queued = await db.whatsAppMessage.findMany({
    where: { contextType: 'randevu_hatirlatma', status: 'kuyrukta' },
    select: { id: true, contextId: true },
  })
  if (queued.length === 0) return 0
  const valid = await db.appointment.findMany({
    where: {
      id: { in: queued.flatMap((q) => q.contextId ?? []) },
      status: 'onaylandi',
      date: { gt: now },
      reminderSentAt: { not: null },
    },
    select: { id: true },
  })
  const validIds = new Set(valid.map((v) => v.id))
  const ids = queued.filter((q) => !q.contextId || !validIds.has(q.contextId)).map((q) => q.id)
  if (ids.length > 0) {
    await db.whatsAppMessage.updateMany({ where: { id: { in: ids } }, data: { status: 'iptal' } })
  }
  return ids.length
}

async function emailReminder(a: Appt): Promise<void> {
  await sendMail({
    tenantId: a.provider.tenantId,
    to: a.customerEmail!.trim(),
    subject: `Randevu hatırlatması — ${a.provider.name} · ${dateLabel(a.date)} ${timeLabel(a.date)}`,
    html: buildAppointmentEmailHtml({
      kind: 'reminder',
      businessName: a.provider.name,
      businessPhone: a.provider.phone,
      customerName: a.customerName,
      serviceName: a.service?.name ?? null,
      staffName: a.staff?.name ?? null,
      dateLabel: dateLabel(a.date),
      timeLabel: timeLabel(a.date),
      status: a.status,
      appointmentNo: apptNo(a),
      note: a.customerNote,
      address: a.provider.address,
    }),
  })
}

async function queueWhatsApp(a: Appt, phone: string): Promise<void> {
  await db.whatsAppMessage.create({
    data: {
      tenantId: a.provider.tenantId,
      customerName: a.customerName,
      phone,
      title: `Randevu Hatırlatma — ${dateLabel(a.date)} ${timeLabel(a.date)}`,
      body:
        `Merhaba ${a.customerName},\n\n` +
        `${a.provider.name} randevunuzu hatırlatırız:\n` +
        `${dateLabel(a.date)} ${timeLabel(a.date)}\n` +
        (a.service ? `Hizmet: ${a.service.name}\n` : '') +
        (a.staff ? `Personel: ${a.staff.name}\n` : '') +
        `Randevu No: ${apptNo(a)}\n\nGörüşmek üzere!`,
      contextType: 'randevu_hatirlatma',
      contextId: a.id,
      contextNo: apptNo(a),
      status: 'kuyrukta',
      createdByName: 'Otomatik hatırlatma',
    },
  })
}

export interface ReminderResult {
  emailed: number
  queued: number
  unreachable: number
  outdatedCancelled: number
}

export async function sendAppointmentReminders(now = new Date()): Promise<ReminderResult> {
  const result: ReminderResult = {
    emailed: 0,
    queued: 0,
    unreachable: 0,
    outdatedCancelled: await cancelOutdatedQueue(now),
  }
  // E-postası bu turda çalışmayan şirketler: her randevuda zaman aşımı beklenmesin
  const noMail = new Set<string>()

  for (const a of await findDueReminders(now)) {
    const claimed = await db.appointment.updateMany({
      where: { id: a.id, status: 'onaylandi', date: a.date, reminderSentAt: null },
      data: { reminderSentAt: now },
    })
    if (claimed.count === 0) continue

    const tenantId = a.provider.tenantId
    let channel: 'email' | 'whatsapp' | null = null

    if (EMAIL_RE.test(a.customerEmail?.trim() ?? '') && !noMail.has(tenantId)) {
      try {
        if (await getSmtpConfig(tenantId)) {
          await emailReminder(a)
          channel = 'email'
        } else {
          noMail.add(tenantId)
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        // Sunucu/şifre sorunu hepsini etkiler; tek adresin reddi diğerlerini durdurmaz
        if (message.startsWith('SMTP')) noMail.add(tenantId)
        console.error('[randevu-hatirlatma] e-posta gönderilemedi:', message)
      }
    }
    if (!channel) {
      const phone = normalizePhone(a.customerPhone)
      if (phone) {
        await queueWhatsApp(a, phone)
        channel = 'whatsapp'
      }
    }

    if (channel === 'email') result.emailed++
    else if (channel === 'whatsapp') result.queued++
    else result.unreachable++

    await writeAuditLog({
      tenantId,
      actorId: null,
      action: 'reminder',
      entity: 'appointment',
      entityId: a.id,
      after: { source: 'cron_reminder', appointmentNo: apptNo(a), date: a.date.toISOString(), channel },
    })
  }
  return result
}
