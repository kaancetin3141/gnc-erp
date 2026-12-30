import { dealPercent, dealPrice, parseDeals } from '@/lib/deals'
import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { ok, err, safeJsonParse } from '@/lib/api-utils'
import { slugify } from '@/lib/slug'
import {
  type WorkingHours,
  dayKeyFromDate,
  rangesOverlap,
} from '@/lib/appointment-utils'
import {
  findClosureConflict,
  findTimeOffConflict,
  timeOffLabel,
} from '@/lib/appointment-timeoff'
import { whatsappLink } from '@/lib/format'
import { sendMail, buildAppointmentEmailHtml } from '@/lib/mailer'
import { writeIfSlotFree } from '@/lib/appointment-booking'
import { groupPlanner, MAX_GROUP, parsePeople } from '@/lib/appointment-group'
import { withLock } from '@/lib/with-lock'
import { bearerToken, verifyToken } from '@/lib/member-auth'

// ============================================================
// PUBLIC (auth gerektirmez) — müşteri randevu oluşturma (slug-bazlı)
// Body: { providerSlug, serviceId, staffId?, date, time, customerName,
//         customerPhone, customerEmail?, customerNote?, website?,
//         memberToken?, people? }
// - people (2..4): aynı hizmetten grup randevusu; ya herkese yer bulunur ya hiç
//   kayıt açılmaz. Kişi başına ayrı randevu oluşur, yanıtta group listesi döner
// - "date" YYYY-MM-DD, "time" HH:mm formatında (URL'den gelen parametreler)
// - ÜYE BAĞLAMA: gövdedeki memberToken (ya da Authorization Bearer) ile GEÇERLİ
//   üye token'ı varsa randevu üyeye kalıcı bağlanır (memberId FK); token
//   yoksa/geçersizse akış değişmez (misafir randevu, memberId=null)
// - autoApprove=true + çalışma saatleri içindeyse 'onaylandi', aksi halde 'beklemede'
// - WhatsApp confirmation link döner (wa.me) — provider telefonuna
// - Returns: { id, status, providerName, serviceName, date, time, whatsappLink }
// ============================================================

interface BookBody {
  providerSlug?: string
  serviceId?: string
  staffId?: string | null
  date?: string // YYYY-MM-DD
  time?: string // HH:mm
  customerName?: string
  customerPhone?: string
  customerEmail?: string
  customerNote?: string
  website?: string // honeypot
  people?: number
  memberToken?: string // opsiyonel üye token'ı (girişli üye randevusu)
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as BookBody | null
  if (!body) return err('Geçersiz istek gövdesi', 400)

  const {
    providerSlug,
    serviceId,
    staffId,
    date,
    time,
    customerName,
    customerPhone,
    customerEmail,
    customerNote,
    website,
  } = body

  // Honeypot: bot ise sessizce "başarılıymış" gibi davran (HTTP 400 de dönebilirdik)
  if (website) return err('Geçersiz istek', 400)

  const people = parsePeople(body.people)
  if (!people) return err(`Kişi sayısı 1 ile ${MAX_GROUP} arasında olmalı`, 400)

  if (!providerSlug) return err('İşletme (providerSlug) gerekli', 400)
  if (!serviceId) return err('Hizmet seçimi (serviceId) gerekli', 400)
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return err('Geçerli bir tarih (YYYY-MM-DD) gerekli', 400)
  }
  if (!time || !/^\d{2}:\d{2}$/.test(time)) {
    return err('Geçerli bir saat (HH:mm) gerekli', 400)
  }
  // GÜVENLİK (sec-audit D1-D/D1-E, DÜŞÜK): "25:99" / "2026-13-45" gibi değerler
  // JS Date normalleşmesiyle sessizce kabul ediliyordu — artık açık aralık kontrolü.
  {
    const [y, m, d] = date!.split('-').map(Number)
    const [hh, mm] = time!.split(':').map(Number)
    if (y < 2020 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) {
      return err('Geçersiz takvim tarihi', 400)
    }
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return err('Geçersiz saat aralığı (00:00-23:59)', 400)
    }
    // Ayın gerçek gün sayısı kontrolü (örn. 31.02 reddedilir)
    const probe = new Date(Date.UTC(y, m - 1, d))
    if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
      return err('Geçersiz takvim tarihi', 400)
    }
  }
  if (!customerName || !customerName.trim()) return err('Ad soyad gerekli', 400)
  // GÜVENLİK (sec-audit D1-C, ORTA): girdi uzunluk sınırları — 10KB isim
  // alanı DB'ye yazılabiliyordu (abuse/DoS vektörü).
  if (customerName.trim().length > 120) return err('Ad soyad en fazla 120 karakter olabilir', 400)
  if (customerNote && customerNote.length > 2000) return err('Not en fazla 2000 karakter olabilir', 400)
  if (!customerPhone || !customerPhone.trim()) return err('Telefon gerekli', 400)
  if (customerPhone.trim().length > 30) return err('Geçersiz telefon numarası', 400)

  // Provider lookup (slug → id)
  let provider = await db.serviceProvider.findFirst({
    where: { slug: providerSlug },
    select: {
      id: true,
      name: true,
      phone: true,
      address: true,
      workingHours: true,
      isActive: true,
      tenantId: true,
      slug: true,
      autoApprove: true, deals: true,
    },
  })
  if (!provider) {
    // Fallback slugify(name) === providerSlug
    const all = await db.serviceProvider.findMany({
      where: { isActive: true },
      select: { id: true, name: true, slug: true },
    })
    const match = all.find((p) => (p.slug ?? slugify(p.name)) === providerSlug)
    if (!match) return err('İşletme bulunamadı', 404)
    provider = await db.serviceProvider.findFirst({
      where: { id: match.id },
      select: {
        id: true,
        name: true,
        phone: true,
        address: true,
        workingHours: true,
        isActive: true,
        tenantId: true,
        slug: true,
        autoApprove: true, deals: true,
      },
    })
    if (!provider) return err('İşletme bulunamadı', 404)
  }
  if (!provider.isActive) return err('İşletme aktif değil', 404)

  // Hizmet kontrolü
  const service = await db.service.findUnique({ where: { id: serviceId } })
  if (!service || service.providerId !== provider.id || !service.isActive) {
    return err('Hizmet bulunamadı', 400)
  }

  // Tarih/saat → DateTime
  const startDate = (() => {
    const [y, m, d] = date!.split('-').map(Number)
    const [hh, mm] = time!.split(':').map(Number)
    return new Date(y, m - 1, d, hh, mm, 0, 0)
  })()
  if (isNaN(startDate.getTime())) return err('Geçersiz tarih/saat', 400)
  const endDate = new Date(startDate.getTime() + service.duration * 60_000)

  // Geçmiş kontrolü
  if (startDate.getTime() < Date.now() - 60_000) {
    return err('Geçmiş tarih için randevu oluşturulamaz', 400)
  }

  // İŞLETME TATİLİ (R1) — bayram/tadilat gününde slot üretilmez ama doğrudan
  // API çağrısıyla rezervasyon açılabiliyordu; artık açıkça reddedilir.
  const closureDayStart = new Date(startDate.getTime())
  closureDayStart.setHours(0, 0, 0, 0)
  const closures = await db.providerClosure.findMany({
    where: {
      providerId: provider.id,
      date: {
        gte: new Date(closureDayStart.getTime() - 24 * 60 * 60_000),
        lte: new Date(closureDayStart.getTime() + 24 * 60 * 60_000),
      },
    },
  })
  const closureHit = findClosureConflict(closures, startDate.getTime(), endDate.getTime())
  if (closureHit) {
    return err(`İşletme bu saatte kapalı (${timeOffLabel(closureHit)})`, 409)
  }

  // PERSONEL İZİNLERİ (R1) — izinli personele rezervasyon yapılamaz
  const staffTimeOffs = await db.staffTimeOff.findMany({
    where: { providerId: provider.id },
  })

  // Staff çözümle
  // SANAL PERSONEL MODU: yeni açılan işletmelerde personel kaydı ya da
  // hizmet-personel bağlantısı olmayabilir — bu hâlde hata vermek yerine
  // işletmeyi tek kaynak (staffId=null) olarak ele alıp rezervasyonu oluştur.
  let finalStaffId: string | null = null
  const isAny = !staffId || staffId === 'any'
  if (!isAny) {
    const staff = await db.staff.findUnique({ where: { id: staffId! } })
    if (!staff || staff.providerId !== provider.id || !staff.isActive) {
      return err('Personel bulunamadı', 400)
    }
    const canProvide = await db.staffService.findUnique({
      where: { staffId_serviceId: { staffId: staffId!, serviceId } },
    })
    if (!canProvide) return err('Bu personel seçilen hizmeti veremiyor', 400)
    // Personel izinli mi? (R1 — id-bazlı akışta vardı, slug akışında eksikti)
    const leaveHit = findTimeOffConflict(staffTimeOffs, staffId!, startDate.getTime(), endDate.getTime())
    if (leaveHit) {
      return err(`Personel bu saatte izinli (${timeOffLabel(leaveHit)})`, 409)
    }
    finalStaffId = staffId!
  } else {
    // "any" — bu hizmeti verebilen ilk müsait personeli seç
    const candidates = await db.staffService.findMany({
      where: { serviceId },
      include: { staff: { select: { id: true, isActive: true } } },
    })
    const linkedStaff = candidates.filter((c) => c.staff.isActive)
    // İzinli personel aday değildir (R1)
    const activeStaffIds = linkedStaff
      .filter((c) => !findTimeOffConflict(staffTimeOffs, c.staff.id, startDate.getTime(), endDate.getTime()))
      .map((c) => c.staff.id)
    if (linkedStaff.length > 0 && activeStaffIds.length === 0) {
      // Personel var ama hepsi izinli: sahipsiz randevu açılmasın
      return err('Seçilen zaman için müsait personel yok', 409)
    }
    if (activeStaffIds.length === 0) {
      // Sanal personel modu — aşağıdaki işletme bazlı çakışma kontrolü devreye girer
      finalStaffId = null
    } else {

    // Çakışmayan birini bul
    const dayStartQ = new Date(startDate.getTime() - 24 * 60 * 60_000)
    const dayEndQ = new Date(startDate.getTime() + 24 * 60 * 60_000)
    const dayAppts = await db.appointment.findMany({
      where: {
        staffId: { in: activeStaffIds },
        status: { notIn: ['iptal', 'reddedildi', 'gelmedi'] },
        date: { gte: dayStartQ, lte: dayEndQ },
      },
      select: { staffId: true, date: true, endTime: true },
    })
    const freeStaff = activeStaffIds.find((sId) => {
      const staffAppts = dayAppts.filter((a) => a.staffId === sId)
      return !staffAppts.some((a) => {
        const aEnd = a.endTime ? new Date(a.endTime) : new Date(a.date.getTime() + service.duration * 60_000)
        return rangesOverlap(startDate, endDate, a.date, aEnd)
      })
    })
    if (!freeStaff) return err('Seçilen zaman için müsait personel yok', 409)
    finalStaffId = freeStaff
    }
  }

  // Çakışma kontrolü — belirli personel SEÇİLDİYSE personel bazlı;
  // sanal personel modunda (staffId=null) işletme genelinde kontrol:
  if (finalStaffId === null) {
    const providerAppts = await db.appointment.findMany({
      where: {
        providerId: provider.id,
        status: { notIn: ['iptal', 'reddedildi', 'gelmedi'] },
        date: {
          gte: new Date(startDate.getTime() - 24 * 60 * 60_000),
          lte: new Date(startDate.getTime() + 24 * 60 * 60_000),
        },
      },
      select: { date: true, endTime: true },
    })
    const conflict = providerAppts.some((c) => {
      const cEnd = c.endTime ? new Date(c.endTime) : new Date(c.date.getTime() + service.duration * 60_000)
      return rangesOverlap(startDate, endDate, c.date, cEnd)
    })
    if (conflict) return err('Seçilen zaman dolu, lütfen başka saat deneyin', 409)
  } else if (!isAny && finalStaffId) {
    const candidates = await db.appointment.findMany({
      where: {
        staffId: finalStaffId,
        status: { notIn: ['iptal', 'reddedildi', 'gelmedi'] },
        date: {
          gte: new Date(startDate.getTime() - 24 * 60 * 60_000),
          lte: new Date(startDate.getTime() + 24 * 60 * 60_000),
        },
      },
    })
    for (const c of candidates) {
      const cEnd = c.endTime ? new Date(c.endTime) : new Date(c.date.getTime() + service.duration * 60_000)
      if (rangesOverlap(startDate, endDate, c.date, cEnd)) {
        return err('Seçilen zaman dolu, lütfen başka saat deneyin', 409)
      }
    }
  }

  // Çalışma saatleri içinde mi?
  const wh = safeJsonParse<WorkingHours>(provider.workingHours, {})
  const dayKey = dayKeyFromDate(startDate)
  const daySched = wh[dayKey]
  // KAPALI GÜN (R7) — işletme o gün kapalıysa "beklemede" bile oluşmamalı;
  // müşteri yanlış bilgiyle gelmez, işletme iptal etmek zorunda kalmaz.
  if (daySched && daySched.closed) {
    return err('İşletme seçilen gün kapalı — lütfen başka bir gün seçin', 409)
  }
  const startMin = startDate.getHours() * 60 + startDate.getMinutes()
  const endMin = endDate.getHours() * 60 + endDate.getMinutes()
  const inWorkingHours = !!daySched && !daySched.closed && !!daySched.start && !!daySched.end &&
    startMin >= (daySched.start ? parseInt(daySched.start.split(':')[0]) * 60 + parseInt(daySched.start.split(':')[1] || '0') : 0) &&
    endMin <= (daySched.end ? parseInt(daySched.end.split(':')[0]) * 60 + parseInt(daySched.end.split(':')[1] || '0') : 24 * 60)
  // OTOMATİK ONAY ANAHTARI (işletme ayarı):
  // · autoApprove=true  → çalışma saatleri içindeyse randevu anında onaylanır
  // · autoApprove=false → randevu BEKLEMEDE oluşur; işletme onaylamadıkça
  //   müşteriye WhatsApp bilgilendirmesi yapılmaz.
  const status = provider.autoApprove && inWorkingHours ? 'onaylandi' : 'beklemede'

  // Telefon normalizasyonu (display için)
  const normalize = (p: string) => {
    let cleaned = p.replace(/[\s\-()]/g, '')
    if (cleaned.startsWith('00')) cleaned = '+' + cleaned.slice(2)
    if (cleaned.startsWith('0') && !cleaned.startsWith('+')) cleaned = '+90' + cleaned.slice(1)
    if (!cleaned.startsWith('+')) cleaned = '+90' + cleaned
    return cleaned
  }
  const customerPhoneNorm = normalize(customerPhone!.trim())

  // Üye bağlama — gövdedeki memberToken (ya da Authorization Bearer başlığı)
  // GEÇERLİ üye token'ı ise randevu o üyeye kalıcı olarak bağlanır (memberId FK
  // üzerinden Randevularım'da da görünür). Token yok, süresi dolmuş ya da üye
  // silinmişse misafir akışı aynen devam eder.
  let memberId: string | null = null
  const memberToken =
    (typeof body.memberToken === 'string' && body.memberToken.trim()) ||
    bearerToken(req)
  if (memberToken) {
    const mid = verifyToken(memberToken)
    if (mid) {
      const m = await db.member.findUnique({
        where: { id: mid },
        select: { id: true, isActive: true },
      })
      if (m?.isActive) memberId = m.id
    }
  }

  // Oluştur
  const create = (seat = { staffId: finalStaffId, start: startDate, end: endDate }, n = 1) => db.appointment.create({
    data: {
      providerId: provider.id,
      staffId: seat.staffId,
      serviceId,
      customerName: n > 1 ? `${customerName!.trim()} (${n}. kişi)` : customerName!.trim(),
      customerPhone: customerPhone!.trim(),
      // Grupta onay ve hatırlatma e-postası bir kez gider
      customerEmail: n > 1 ? null : customerEmail?.trim() || null,
      customerNote: customerNote?.trim() || null,
      memberId,
      date: seat.start,
      endTime: seat.end,
      status,
      price: dealPrice(service.price, dealPercent(parseDeals(provider.deals), seat.start)),
      source: 'web',
    },
    include: {
      staff: { select: { id: true, name: true, title: true, photo: true } },
      service: { select: { id: true, name: true, duration: true, price: true } },
    },
  })
  const group = people === 1
    ? await writeIfSlotFree({ providerId: provider.id, staffId: finalStaffId, start: startDate, end: endDate }, async () => [await create()])
    : await withLock(`appointment:${provider.id}`, async () => {
        const plan = await groupPlanner({
          providerId: provider.id, workingHours: provider.workingHours, date: date!, service, staffId: isAny ? null : staffId, people,
        })
        const seats = plan(startDate)
        return seats && db.$transaction(seats.map((seat, i) => create(seat, i + 1)))
      })
  if (!group) {
    return err(people === 1 ? 'Seçilen zaman dolu, lütfen başka saat deneyin' : `Bu saatte ${people} kişilik yer kalmadı, lütfen başka saat deneyin`, 409)
  }
  const appointment = group[0]
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const seatList = group.map((a) => ({ time: hhmm(a.date), staffName: a.staff?.name ?? null, appointmentCode: a.id.slice(-8).toUpperCase() }))
  const groupText = people === 1 ? '' : `Kişi sayısı: ${people} (${seatList.map((s) => (s.staffName ? `${s.time} ${s.staffName}` : s.time)).join(', ')})`

  // WhatsApp confirmation link — provider'ın telefonuna müşteri randevuyu bildirir
  // Müşteri de kendi telefonundan açabilir (öne çıkan amaç: provider'a bildirim)
  const dateLabel = `${String(startDate.getDate()).padStart(2, '0')}.${String(startDate.getMonth() + 1).padStart(2, '0')}.${startDate.getFullYear()}`
  const timeLabel = `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`
  const waText = `Merhaba, ${provider.name} için ${dateLabel} ${timeLabel} tarihinde randevu oluşturdum.\n` +
    `Hizmet: ${service.name}\n` +
    (groupText && `${groupText}\n`) +
    `Ad Soyad: ${customerName!.trim()}\n` +
    `Telefon: ${customerPhone!.trim()}\n` +
    (appointment.staff ? `Personel: ${appointment.staff.name}\n` : '') +
    `Durum: ${status === 'onaylandi' ? 'Onaylandı' : 'Beklemede'}\n` +
    `Randevu No: ${appointment.id.slice(-8).toUpperCase()}`
  const waLink = whatsappLink(provider.phone, waText)
  // Müşteri telefonuna WhatsApp link (müşteriye hatırlatma)
  const custWaText = `Randevunuz oluşturuldu!\n${provider.name}\n${dateLabel} ${timeLabel}\nHizmet: ${service.name}${groupText && `\n${groupText}`}${appointment.staff ? `\nPersonel: ${appointment.staff.name}` : ''}\nDurum: ${status === 'onaylandi' ? 'Onaylandı' : 'Beklemede'}\nRandevu No: ${appointment.id.slice(-8).toUpperCase()}`
  const customerWaLink = whatsappLink(customerPhoneNorm, custWaText)

  // Audit log
  try {
    await db.auditLog.create({
      data: {
        tenantId: provider.tenantId,
        actorId: null,
        action: 'public_booking',
        entity: 'appointment',
        entityId: appointment.id,
        after: JSON.stringify({
          customerName: appointment.customerName,
          customerPhone: appointment.customerPhone,
          memberId: appointment.memberId,
          date: appointment.date.toISOString(),
          staffId: appointment.staffId,
          serviceId: appointment.serviceId,
          providerSlug: provider.slug ?? providerSlug,
          ...(people > 1 ? { group: group.map((a) => a.id) } : {}),
        }),
      },
    })
  } catch {
    // sessiz geç
  }

  // Onay e-postası — YALNIZCA best-effort: randevu yanıtını bekletmez ve
  // SMTP tanımlı değilse sessizce atlar (sendMail Türkçe hata fırlatır).
  const mailTo = appointment.customerEmail?.trim() || ''
  if (mailTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailTo)) {
    void sendMail({
      tenantId: provider.tenantId,
      to: mailTo,
      subject:
        status === 'onaylandi'
          ? `Randevunuz onaylandı — ${provider.name} · ${dateLabel} ${timeLabel}`
          : `Randevu talebiniz alındı — ${provider.name} · ${dateLabel} ${timeLabel}`,
      html: buildAppointmentEmailHtml({
        kind: 'confirmation',
        businessName: provider.name,
        businessPhone: provider.phone,
        customerName: appointment.customerName,
        serviceName: service.name,
        staffName: appointment.staff?.name ?? null,
        dateLabel,
        timeLabel,
        status,
        appointmentNo: appointment.id.slice(-8).toUpperCase(),
        note: [groupText, appointment.customerNote].filter(Boolean).join(' · ') || null,
        address: provider.address,
      }),
    }).catch((e) => {
      console.error('[randevu-email] onay e-postası gönderilemedi:', e instanceof Error ? e.message : e)
    })
  }

  return ok({
    id: appointment.id,
    status: appointment.status,
    providerName: provider.name,
    providerPhone: provider.phone,
    serviceName: service.name,
    staffName: appointment.staff?.name ?? null,
    staffTitle: appointment.staff?.title ?? null,
    date: dateLabel,
    time: timeLabel,
    isoDate: appointment.date.toISOString(),
    price: group.reduce((sum, a) => sum + a.price, 0),
    people,
    group: people > 1 ? seatList : undefined,
    currency: service.currency,
    customerName: appointment.customerName,
    customerPhone: appointment.customerPhone,
    whatsappLink: waLink,
    customerWhatsappLink: customerWaLink,
    appointmentCode: appointment.id.slice(-8).toUpperCase(),
  })
}

// GET → 405 placeholder (sadece POST destekleniyor)
export async function GET() {
  return err('Bu endpoint sadece POST destekler', 405)
}
