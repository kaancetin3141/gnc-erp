import { db } from '@/lib/db'
import { withLock } from '@/lib/with-lock'

interface Slot {
  providerId: string
  staffId: string | null // null: işletme tek kaynak sayılır (personel tanımlı değil)
  start: Date
  end: Date
  excludeId?: string
}

async function isTaken({ providerId, staffId, start, end, excludeId }: Slot) {
  const rows = await db.appointment.findMany({
    where: {
      providerId,
      ...(staffId ? { staffId } : {}),
      ...(excludeId ? { id: { not: excludeId } } : {}),
      status: { in: ['beklemede', 'onaylandi'] },
      date: { gte: new Date(start.getTime() - 24 * 60 * 60_000), lt: end },
    },
    select: { date: true, endTime: true, service: { select: { duration: true } } },
  })
  return rows.some((a) => {
    const aEnd = a.endTime ?? new Date(a.date.getTime() + (a.service?.duration ?? 30) * 60_000)
    return start < aEnd
  })
}

// Son çakışma kontrolü ile yazma arasına başka istek giremez: iki müşteri aynı
// anda aynı saati seçerse biri kaydedilir, diğeri için null döner.
export function writeIfSlotFree<T>(slot: Slot, write: () => Promise<T>): Promise<T | null> {
  return withLock(`appointment:${slot.providerId}`, async () => ((await isTaken(slot)) ? null : write()))
}
