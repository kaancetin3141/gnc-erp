import { expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as publicBooking from '@/app/api/public/appointments/route'
import * as availability from '@/app/api/public/providers/[slug]/availability/route'
import * as provider from '@/app/api/appointments/providers/[id]/route'
import { dayKeyFromDate } from '@/lib/appointment-utils'
import { dealPrice, parseDeals } from '@/lib/deals'
import { dateToLocalISO } from '@/lib/format'
import { call, makeCompany } from './helpers'

const day = new Date(Date.now() + 24 * 60 * 60_000)
const date = dateToLocalISO(day)
const key = dayKeyFromDate(day)

test('fırsat saatinde alınan online randevu indirimli, dışındaki tam fiyatlı açılır', async () => {
  const c = await makeCompany()
  const p = await db.serviceProvider.create({
    data: { tenantId: c.tenant.id, name: 'firsat', slug: 'firsat', workingHours: JSON.stringify({ [key]: { start: '09:00', end: '18:00' } }) },
  })
  const s = await db.service.create({ data: { providerId: p.id, name: 'Saç', duration: 30, price: 250 } })
  const save = (deals: unknown, token = c.token) =>
    call(provider.PATCH, { token, method: 'PATCH', params: { id: p.id }, body: { deals } })
  expect((await save([{ day: key, start: '10:00', end: '12:00', percent: 25 }])).status).toBe(200)

  const slots = (await call(availability.GET, { params: { slug: 'firsat' }, url: `http://localhost/x?date=${date}&serviceId=${s.id}` })).data.slots
  const off = (t: string) => slots.find((x: { time: string }) => x.time === t).discount
  expect([off('09:30'), off('10:00'), off('11:30'), off('12:00')]).toEqual([0, 25, 25, 0])

  const book = (time: string) =>
    call(publicBooking.POST, { body: { providerSlug: 'firsat', serviceId: s.id, date, time, price: 1, customerName: 'Ali', customerPhone: '05321234567' } })
  expect((await book('10:00')).data.price).toBe(188)
  expect((await book('12:00')).data.price).toBe(250)

  // geçersiz kayıt eskisini bozmaz
  expect((await save([{ day: key, start: '12:00', end: '10:00', percent: 25 }])).status).toBe(400)
  expect((await save([{ day: key, start: '10:00', end: '12:00', percent: 100 }])).status).toBe(400)
  const other = await makeCompany()
  expect((await save([], other.token)).status).toBe(403)
  expect(parseDeals((await db.serviceProvider.findUniqueOrThrow({ where: { id: p.id } })).deals)).toHaveLength(1)
})

test('bozuk kayıt indirim sayılmaz', () => {
  expect(parseDeals('x')).toEqual([])
  expect(parseDeals('[null,{"day":"mon","start":"10:00","end":"12:00","percent":"20"}]')).toEqual([])
  expect(dealPrice(199, 0)).toBe(199)
})
