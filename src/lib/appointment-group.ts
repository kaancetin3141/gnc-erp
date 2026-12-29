import { db } from '@/lib/db'
import { safeJsonParse } from '@/lib/api-utils'
import { findClosureConflict, timeOffCoversRange } from '@/lib/appointment-timeoff'
import { type WorkingHours, dayKeyFromDate, slotToDateTime } from '@/lib/appointment-utils'

export const MAX_GROUP = 4

/** 1 dışında bir değer yalnız 2..MAX_GROUP tam sayısıysa geçerlidir; değilse null */
export function parsePeople(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return 1
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= MAX_GROUP ? n : null
}

export interface GroupSeat { staffId: string | null; start: Date; end: Date }

// Grup randevusu: aynı saatte boş personel kadar kişi birlikte alınır, kalanlar
// hemen ardından gelir. Dönen işlev, verilen saatte grup sığmıyorsa null verir.
export async function groupPlanner(o: {
  providerId: string
  workingHours: string
  date: string // YYYY-MM-DD
  service: { id: string; duration: number }
  staffId?: string | null
  people: number
}): Promise<(start: Date) => GroupSeat[] | null> {
  const day = safeJsonParse<WorkingHours>(o.workingHours, {})[dayKeyFromDate(new Date(`${o.date}T12:00:00`))]
  if (!day || day.closed || !day.start || !day.end) return () => null
  const open = slotToDateTime(o.date, day.start)
  const close = slotToDateTime(o.date, day.end)
  const around = { gte: new Date(open.getTime() - 86_400_000), lte: new Date(close.getTime() + 86_400_000) }

  const [links, appts, timeOffs, closures] = await Promise.all([
    db.staffService.findMany({
      where: { serviceId: o.service.id, staff: { providerId: o.providerId, isActive: true } },
      select: { staffId: true },
    }),
    db.appointment.findMany({
      where: { providerId: o.providerId, status: { notIn: ['iptal', 'reddedildi', 'gelmedi'] }, date: around },
      select: { staffId: true, date: true, endTime: true },
    }),
    db.staffTimeOff.findMany({ where: { providerId: o.providerId } }),
    db.providerClosure.findMany({ where: { providerId: o.providerId, date: around } }),
  ])
  // Personel tanımlı değilse işletmenin kendisi tek kaynaktır (null)
  const all: (string | null)[] = links.length ? links.map((l) => l.staffId) : [null]
  const resources = o.staffId ? all.filter((id) => id === o.staffId) : all

  const free = (id: string | null, start: Date, end: Date) =>
    !timeOffs.some((t) => (!id || t.staffId === id) && timeOffCoversRange(t, start.getTime(), end.getTime())) &&
    !appts.some((a) => (!id || a.staffId === id) && a.date < end && start < (a.endTime ?? new Date(a.date.getTime() + 30 * 60_000)))

  return (first) => {
    const seats: GroupSeat[] = []
    for (let start = first; seats.length < o.people; ) {
      const end = new Date(start.getTime() + o.service.duration * 60_000)
      if (start < open || end > close || findClosureConflict(closures, start.getTime(), end.getTime())) return null
      const ready = resources.filter((id) => free(id, start, end)).slice(0, o.people - seats.length)
      if (!ready.length) return null
      seats.push(...ready.map((staffId) => ({ staffId, start, end })))
      start = end
    }
    return seats
  }
}
