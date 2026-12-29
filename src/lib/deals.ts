import { DAY_KEYS, dayKeyFromDate, timeToMinutes } from './appointment-utils'

// Fırsat saatleri: işletmenin sakin saatlerine tanımladığı indirim.
// Yalnız müşterinin kendi aldığı online randevularda uygulanır.
export interface Deal {
  day: string // mon..sun
  start: string // "HH:mm"
  end: string // "HH:mm" (bu saatte başlayan randevu dahil değil)
  percent: number
}

export const MAX_DEALS = 14
export const MAX_DEAL_PERCENT = 70

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function dealError(d: Deal): string | null {
  if (!(DAY_KEYS as readonly string[]).includes(d.day)) return 'Fırsat saati için gün seçin'
  if (!TIME.test(d.start) || !TIME.test(d.end)) return 'Fırsat saatinin başlangıç ve bitişini girin'
  if (timeToMinutes(d.end) <= timeToMinutes(d.start)) return 'Fırsat saatinin bitişi başlangıçtan sonra olmalı'
  if (!Number.isInteger(d.percent) || d.percent < 5 || d.percent > MAX_DEAL_PERCENT) {
    return `İndirim %5 ile %${MAX_DEAL_PERCENT} arasında olmalı`
  }
  return null
}

/** İstemciden gelen listeyi denetler; geçersizse Türkçe hata döner. */
export function validateDeals(input: unknown): { deals: Deal[] } | { error: string } {
  if (!Array.isArray(input)) return { error: 'Fırsat saatleri okunamadı' }
  if (input.length > MAX_DEALS) return { error: `En fazla ${MAX_DEALS} fırsat saati eklenebilir` }
  const deals: Deal[] = []
  for (const x of input) {
    const d: Deal = { day: String(x?.day), start: String(x?.start), end: String(x?.end), percent: Number(x?.percent) }
    const e = dealError(d)
    if (e) return { error: e }
    deals.push(d)
  }
  return { deals }
}

/** Veritabanındaki JSON metnini okur; bozuk kayıt yok sayılır. */
export function parseDeals(json: string | null | undefined): Deal[] {
  try {
    const list = JSON.parse(json || '[]')
    return Array.isArray(list) ? list.filter((d) => d && dealError(d) === null) : []
  } catch {
    return []
  }
}

/** Randevu başlangıcına uyan en yüksek indirim yüzdesi (yoksa 0). */
export function dealPercent(deals: Deal[], start: Date): number {
  const day = dayKeyFromDate(start)
  const min = start.getHours() * 60 + start.getMinutes()
  return deals.reduce(
    (best, d) =>
      d.day === day && min >= timeToMinutes(d.start) && min < timeToMinutes(d.end) ? Math.max(best, d.percent) : best,
    0,
  )
}

/** İndirimli fiyat, tam liraya yuvarlanır. */
export function dealPrice(price: number, percent: number): number {
  return percent > 0 ? Math.round(price * (1 - percent / 100)) : price
}
