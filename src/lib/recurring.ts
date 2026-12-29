// Tekrarlayan fatura kuralları. Fatura kendiliğinden kesilmez: günü gelen dönem
// Faturalar ekranında listelenir, kullanıcı keser ya da atlar.
import { addDays, dayKey, occurrence } from '@/lib/cashflow'

export const REPEAT_LABELS = { weekly: 'Her hafta', monthly: 'Her ay', quarterly: 'Üç ayda bir', yearly: 'Her yıl' } as const
export type RepeatEvery = keyof typeof REPEAT_LABELS
export const isRepeat = (v: unknown): v is RepeatEvery => typeof v === 'string' && Object.hasOwn(REPEAT_LABELS, v)

export function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'string' ? parseFloat(v) : v
  return typeof n === 'number' && isFinite(n) ? n : fallback
}
export const round2 = (n: number) => Math.round(n * 100) / 100

export function invoiceTotals(lines: { qty?: unknown; unitPrice?: unknown; taxRate?: unknown }[]) {
  let subtotal = 0
  let taxTotal = 0
  for (const l of lines) {
    const lineTotal = toNum(l.qty, 1) * toNum(l.unitPrice)
    subtotal += lineTotal
    taxTotal += lineTotal * (toNum(l.taxRate) / 100)
  }
  return { subtotal: round2(subtotal), taxTotal: round2(taxTotal), total: round2(subtotal + taxTotal) }
}

interface Plan { every: string; startDay: string; count: number; dueDays: number | null }

export function nextPeriod(p: Plan) {
  const day = occurrence(p.startDay, p.every, p.count)
  return { day, dueDay: p.dueDays == null ? null : addDays(day, p.dueDays), due: day <= dayKey(new Date()) }
}

/** Durdurulan plan yeniden açılınca kaçan dönemler birikmez: bugünden sonraki ilk dönemden sürer */
export function countFromToday(p: Plan) {
  const today = dayKey(new Date())
  let n = p.count
  while (occurrence(p.startDay, p.every, n) < today) n++
  return n
}
