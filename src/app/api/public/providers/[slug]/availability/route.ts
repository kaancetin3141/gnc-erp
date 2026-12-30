import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { ok, err, safeJsonParse } from '@/lib/api-utils'
import { dealPercent, parseDeals } from '@/lib/deals'
import { groupPlanner, MAX_GROUP, parsePeople } from '@/lib/appointment-group'
import { slugify } from '@/lib/slug'
import { dateToLocalISO } from '@/lib/format'
import { timeOffCoversRange, findClosureConflict, timeOffLabel } from '@/lib/appointment-timeoff'
import {
  type WorkingHours,
  type DaySchedule,
  dayKeyFromDate,
  generateSlots,
  timeToMinutes,
  slotToDateTime,
  minutesToTime,
} from '@/lib/appointment-utils'

// ============================================================
// PUBLIC (auth gerektirmez) — slug-bazlı müsait slot listesi
// Query: ?date=YYYY-MM-DD&serviceId=xxx&staffId=yyy&people=1..4
// people > 1: slot ancak bütün grup sığıyorsa müsaittir; seats kişilerin saat ve indirimleridir
// Returns: [{ time: "09:00", available: true }, ...]
// Slot interval: service.duration'a göre 15/30/60 dk'lık parçalar
//   - duration <= 20 → 15 dk
//   - duration <= 45 → 30 dk
//   - duration >  45 → 60 dk
// Mevcut randevular elenir.
// ============================================================

function slotIntervalForDuration(duration: number): number {
  if (duration <= 20) return 15
  if (duration <= 45) return 30
  return 60
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params

  // Provider lookup: önce slug, sonra slugify(name) fallback
  let provider = await db.serviceProvider.findFirst({
    where: { slug },
    select: { id: true, workingHours: true, deals: true, isActive: true, name: true },
  })
  if (!provider) {
    const all = await db.serviceProvider.findMany({
      where: { isActive: true },
      select: { id: true, name: true, slug: true },
    })
    const match = all.find((p) => (p.slug ?? slugify(p.name)) === slug)
    if (!match) return err('İşletme bulunamadı', 404)
    provider = await db.serviceProvider.findFirst({
      where: { id: match.id },
      select: { id: true, workingHours: true, deals: true, isActive: true, name: true },
    })
    if (!provider) return err('İşletme bulunamadı', 404)
  }
  if (!provider.isActive) return err('İşletme aktif değil', 404)

  const { searchParams } = new URL(req.url)
  const dateStr = searchParams.get('date')
  const serviceId = searchParams.get('serviceId') || undefined
  const staffIdQ = searchParams.get('staffId') || undefined
  const people = parsePeople(searchParams.get('people'))
  if (!people) return err(`Kişi sayısı 1 ile ${MAX_GROUP} arasında olmalı`, 400)
  // "any" → herhangi bir personel
  const staffIsAny = !staffIdQ || staffIdQ === 'any'

  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return err('date parametresi YYYY-MM-DD formatında olmalı', 400)
  }

  const wh = safeJsonParse<WorkingHours>(provider.workingHours, {})
  const dateObj = new Date(dateStr + 'T12:00:00')
  const dayKey = dayKeyFromDate(dateObj)
  const daySched: DaySchedule | undefined = wh[dayKey]

  if (!daySched || daySched.closed || !daySched.start || !daySched.end) {
    return ok({
      slots: [] as { time: string; available: boolean }[],
      workingHours: daySched ?? { closed: true },
      dayKey,
    })
  }

  // Service var mı + duration çek
  let serviceDuration = 30
  if (serviceId) {
    const service = await db.service.findUnique({ where: { id: serviceId } })
    if (!service || service.providerId !== provider.id || !service.isActive) {
      return err('Hizmet bulunamadı', 400)
    }
    serviceDuration = service.duration
  }

  const slotInterval = slotIntervalForDuration(serviceDuration)
  const allSlots = generateSlots(daySched, slotInterval)

  const now = new Date()
  // Yerel tarih karşılaştırması (UTC kayması düzeltmesi — detay: id rotasında)
  const isToday = dateStr === dateToLocalISO(now)
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  const dayEndMin = timeToMinutes(daySched.end!)

  // Hangi personeller bu hizmeti verebilir?
  let staffIds: string[] = []
  if (!staffIsAny && staffIdQ) {
    const staff = await db.staff.findUnique({ where: { id: staffIdQ } })
    if (!staff || staff.providerId !== provider.id || !staff.isActive) {
      return ok({
        slots: [] as { time: string; available: boolean }[],
        workingHours: daySched,
        dayKey,
      })
    }
    staffIds = [staffIdQ]
    // Belirli personel bu hizmeti verebilir mi?
    if (serviceId) {
      const canProvide = await db.staffService.findUnique({
        where: { staffId_serviceId: { staffId: staffIdQ, serviceId } },
      })
      if (!canProvide) {
        return ok({
          slots: [] as { time: string; available: boolean }[],
          workingHours: daySched,
          dayKey,
          reason: 'Bu personel bu hizmeti veremiyor',
        })
      }
    }
  } else {
    const staffList = await db.staff.findMany({
      where: { providerId: provider.id, isActive: true },
      select: { id: true },
    })
    staffIds = staffList.map((s) => s.id)
    if (serviceId) {
      const links = await db.staffService.findMany({
        where: { serviceId, staffId: { in: staffIds } },
        select: { staffId: true },
      })
      staffIds = links.map((l) => l.staffId)
    }
  }

  // SANAL PERSONEL MODU:
  // Yeni açılan işletmelerde genellikle personel kaydı yoktur ya da hizmet-
  // personel bağlantısı (StaffService) yapılmamıştır. Bu hâlde personel
  // filtresi boş kalır ve TÜM saatler "dolu" görünerek randevu alınamazdı.
  // Çözüm: işletmeyi TEK kaynak (sanal personel) olarak ele al — çakışma
  // kontrolü işletme genelindeki aktif randevularla yapılır.
  const virtualMode = staffIds.length === 0

  // Gün içindeki mevcut randevular (personel varsa personel bazlı; sanal modda işletme bazlı)
  const dayStart = slotToDateTime(dateStr, daySched.start)
  const dayEnd = slotToDateTime(dateStr, daySched.end)
  const appointments = await db.appointment.findMany({
    where: {
      providerId: provider.id,
      ...(virtualMode ? {} : { staffId: { in: staffIds } }),
      status: { notIn: ['iptal', 'reddedildi', 'gelmedi'] },
      date: { gte: dayStart, lte: dayEnd },
    },
    select: { staffId: true, date: true, endTime: true },
  })

  // ── İZİN & TATİL ELEMESİ (id-bazlı rotadan taşındı) ──
  // ESKİ BUG: bu kontroller yoktu — izinli personelin ve tatil gününün slotları
  // müşteriye "müsait" gösterilir, seçip onaylayınca book rotasındaki kontrol 409 döndürürdü
  // ("slot göster ama rezervasyonu reddet" UX'i).
  const staffTimeOffs = await db.staffTimeOff.findMany({
    where: {
      providerId: provider.id,
      ...(virtualMode || staffIds.length === 0 ? {} : { staffId: { in: staffIds } }),
    },
  })
  const closureDayStart = new Date(dateStr + 'T00:00:00')
  const closures = await db.providerClosure.findMany({
    where: {
      providerId: provider.id,
      date: {
        gte: new Date(closureDayStart.getTime() - 24 * 60 * 60_000),
        lte: new Date(closureDayStart.getTime() + 24 * 60 * 60_000),
      },
    },
  })
  // Günün tamamı tatilse yanıta etiketle (UI'da gösterilir)
  const slotClosureHit: { label: string } | null = (() => {
    const first = allSlots[0]
    const last = allSlots[allSlots.length - 1]
    if (!first || !last) return null
    const probeStart = slotToDateTime(dateStr, first).getTime()
    const probeEnd = slotToDateTime(dateStr, last).getTime() + serviceDuration * 60_000
    const hit = findClosureConflict(closures, probeStart, probeEnd)
    return hit ? { label: timeOffLabel(hit) } : null
  })()

  const singleSlots = allSlots.map((slot): { time: string; available: boolean; seats?: { time: string; discount: number }[] } => {
    const slotStartMin = timeToMinutes(slot)
    const slotEndMin = slotStartMin + serviceDuration
    if (slotEndMin > dayEndMin) return { time: slot, available: false }
    if (isToday && slotStartMin < nowMinutes) return { time: slot, available: false }
    if (staffIds.length === 0 && !virtualMode) return { time: slot, available: false }

    const slotStart = slotToDateTime(dateStr, slot)
    const slotEnd = new Date(slotStart.getTime() + serviceDuration * 60_000)

    // İŞLETME TATİLİ — slot tatil aralığıyla kesişiyorsa müsait değil
    if (findClosureConflict(closures, slotStart.getTime(), slotEnd.getTime())) {
      return { time: slot, available: false }
    }

    // Sanal mod: işletme tek kaynak — herhangi bir çakışan randevu VEYA herhangi bir
    // personel izni slotu doldurur (sanal modda personel listesi boş olduğundan izin
    // kontrolü işletme genelinde yapılır)
    if (virtualMode) {
      const conflict = appointments.some((a) => {
        const aEnd = a.endTime ? new Date(a.endTime) : new Date(a.date.getTime() + 30 * 60_000)
        return a.date < slotEnd && slotStart < aEnd
      })
      const anyLeave = staffTimeOffs.some((t) => timeOffCoversRange(t, slotStart.getTime(), slotEnd.getTime()))
      return { time: slot, available: !conflict && !anyLeave }
    }

    let anyAvailable = false
    for (const sId of staffIds) {
      // İzinli personel bu slot için aday değil
      const onLeave = staffTimeOffs.some(
        (t) => t.staffId === sId && timeOffCoversRange(t, slotStart.getTime(), slotEnd.getTime()),
      )
      if (onLeave) continue
      const staffAppts = appointments.filter((a) => a.staffId === sId)
      const conflict = staffAppts.some((a) => {
        const aEnd = a.endTime ? new Date(a.endTime) : new Date(a.date.getTime() + 30 * 60_000)
        return a.date < slotEnd && slotStart < aEnd
      })
      if (!conflict) {
        anyAvailable = true
        break
      }
    }
    return { time: slot, available: anyAvailable }
  })

  // Grup için hizmet süresi şart; hizmetsiz sorguda yalnız tek kişilik müsaitlik bilinir
  const plan = people > 1 && serviceId
    ? await groupPlanner({
        providerId: provider.id, workingHours: provider.workingHours, date: dateStr,
        service: { id: serviceId, duration: serviceDuration }, staffId: staffIsAny ? null : staffIdQ, people,
      })
    : null
  const deals = parseDeals(provider.deals)
  const slotsWithAvail = !plan ? singleSlots : singleSlots.map((s) => {
    const seats = s.available ? plan(slotToDateTime(dateStr, s.time)) : null
    return { time: s.time, available: !!seats, seats: seats?.map((x) => ({ time: minutesToTime(x.start.getHours() * 60 + x.start.getMinutes()), discount: dealPercent(deals, x.start) })) }
  })

  return ok({
    // discount: fırsat saatiyse indirim yüzdesi, değilse 0
    slots: slotsWithAvail.map((s) => ({ ...s, discount: dealPercent(deals, slotToDateTime(dateStr, s.time)) })),
    people,
    workingHours: daySched,
    dayKey,
    closure: slotClosureHit,
    serviceDuration,
    slotInterval,
    nextAvailable: slotsWithAvail.find((s) => s.available)?.time ?? null,
    nextAvailableLabel: (() => {
      const first = slotsWithAvail.find((s) => s.available)
      if (!first) return null
      const end = minutesToTime(timeToMinutes(first.time) + serviceDuration)
      return `${first.time} (${end} bitiş)`
    })(),
  })
}
