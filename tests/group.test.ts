import { expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as booking from '@/app/api/public/appointments/route'
import * as availability from '@/app/api/public/providers/[slug]/availability/route'
import { dayKeyFromDate, slotToDateTime } from '@/lib/appointment-utils'
import { dateToLocalISO } from '@/lib/format'
import { call, makeCompany } from './helpers'

const day = new Date(Date.now() + 24 * 60 * 60_000)
const date = dateToLocalISO(day)

// 09:00-11:00 arası açık, 30 dakikalık hizmet
async function salon(slug: string, staff: number) {
  const c = await makeCompany()
  const p = await db.serviceProvider.create({
    data: { tenantId: c.tenant.id, name: slug, slug, workingHours: JSON.stringify({ [dayKeyFromDate(day)]: { start: '09:00', end: '11:00' } }) },
  })
  const s = await db.service.create({ data: { providerId: p.id, name: 'Saç', duration: 30, price: 200 } })
  const team = await Promise.all(Array.from({ length: staff }, (_, i) =>
    db.staff.create({ data: { providerId: p.id, name: `Usta ${i + 1}`, staffServices: { create: { serviceId: s.id } } } })))
  const book = (time: string, o = {}) => call(booking.POST, {
    body: { providerSlug: slug, serviceId: s.id, date, time, customerName: 'Ayşe', customerPhone: '05321234567', customerEmail: 'a@example.test', ...o },
  })
  const slots = async (q: string) =>
    (await call(availability.GET, { params: { slug }, url: `http://localhost/x?date=${date}&serviceId=${s.id}&${q}` })).data
  const open = async (q: string) => (await slots(q)).slots.filter((x: { available: boolean }) => x.available).map((x: { time: string }) => x.time)
  const count = () => db.appointment.count({ where: { providerId: p.id } })
  return { p, s, team, book, slots, open, count }
}

test('grup aynı anda, sığmayan kişi hemen ardından alınır', async () => {
  const x = await salon('grup-iki', 2)
  const { slots, people } = await x.slots('people=3')
  expect(people).toBe(3)
  expect(slots.map((s: { available: boolean }) => s.available)).toEqual([true, true, true, false]) // 10:30'da üçüncüye yer yok
  expect(slots[0].seats.map((s: { time: string }) => s.time)).toEqual(['09:00', '09:00', '09:30'])

  const { status, data } = await x.book('09:00', { people: 3 })
  expect(status).toBe(200)
  expect(data.price).toBe(600)
  expect(data.group.map((g: { time: string }) => g.time)).toEqual(['09:00', '09:00', '09:30'])
  const rows = await db.appointment.findMany({ where: { providerId: x.p.id }, orderBy: { customerName: 'asc' } })
  expect(rows.map((r) => r.customerName)).toEqual(['Ayşe', 'Ayşe (2. kişi)', 'Ayşe (3. kişi)'])
  expect(rows.filter((r) => r.customerEmail)).toHaveLength(1)
  expect(new Set(rows.slice(0, 2).map((r) => r.staffId)).size).toBe(2)
})

test('yer yetmezse hiç kayıt açılmaz; aynı anda iki grup çakışmaz', async () => {
  const x = await salon('grup-yaris', 2)
  expect((await x.book('10:30', { people: 3 })).status).toBe(409)
  expect(await x.count()).toBe(0)
  const both = await Promise.all([1, 2].map(() => x.book('10:00', { people: 4 })))
  expect(both.map((r) => r.status).sort()).toEqual([200, 409])
  expect(await x.count()).toBe(4)
})

test('seçilen usta ve personelsiz işletmede grup peş peşe alınır', async () => {
  const x = await salon('grup-usta', 2)
  expect(await x.open(`people=2&staffId=${x.team[0].id}`)).toEqual(['09:00', '09:30', '10:00'])
  await db.staffTimeOff.create({ data: { providerId: x.p.id, staffId: x.team[1].id, date: slotToDateTime(date, '00:00'), isFullDay: true } })
  expect((await x.book('09:00', { people: 2 })).data.group.map((g: { time: string }) => g.time)).toEqual(['09:00', '09:30'])

  const solo = await salon('grup-tek', 0)
  await solo.book('09:30')
  expect(await solo.open('people=2')).toEqual(['10:00'])
})

test('geçersiz kişi sayısı reddedilir, tek kişilik yanıt değişmez', async () => {
  const x = await salon('grup-sinir', 1)
  for (const people of [0, 5, 1.5, 'x']) expect((await x.book('09:00', { people })).status).toBe(400)
  expect((await x.slots('people=9')).error).toBeDefined()
  const one = await x.slots('')
  expect(one.slots[0]).toEqual({ time: '09:00', available: true, discount: 0 })
  expect((await x.book('09:00')).data.group).toBeUndefined()
})
