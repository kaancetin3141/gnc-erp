import { expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as publicBooking from '@/app/api/public/appointments/route'
import * as adminBooking from '@/app/api/appointments/providers/[id]/appointments/route'
import * as appointment from '@/app/api/appointments/providers/[id]/appointments/[appointmentId]/route'
import { dateToLocalISO } from '@/lib/format'
import { call, makeCompany } from './helpers'

const tomorrow = dateToLocalISO(new Date(Date.now() + 24 * 60 * 60_000))

async function makeSalon(name: string, opts: { onLeave?: boolean } = {}) {
  const c = await makeCompany()
  const provider = await db.serviceProvider.create({ data: { tenantId: c.tenant.id, name, slug: name } })
  const service = await db.service.create({ data: { providerId: provider.id, name: 'Saç', duration: 30, price: 100 } })
  const staff = await db.staff.create({ data: { providerId: provider.id, name: 'Usta' } })
  await db.staffService.create({ data: { staffId: staff.id, serviceId: service.id } })
  if (opts.onLeave) {
    await db.staffTimeOff.create({ data: { providerId: provider.id, staffId: staff.id, date: new Date(`${tomorrow}T00:00:00`) } })
  }
  const book = (time = '10:00') =>
    call(publicBooking.POST, {
      body: { providerSlug: name, serviceId: service.id, date: tomorrow, time, customerName: 'Ali', customerPhone: '05321234567' },
    })
  return { ...c, provider, service, staff, book }
}

test('aynı saate aynı anda gelen isteklerden yalnız biri randevu alır', async () => {
  const s = await makeSalon('salon-yaris')
  const rs = await Promise.all([s.book(), s.book(), s.book()])
  expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409])
})

test('tüm personel izinliyken sahipsiz randevu açılmaz', async () => {
  const s = await makeSalon('salon-izin', { onLeave: true })
  expect((await s.book()).status).toBe(409)
  expect(await db.appointment.count({ where: { providerId: s.provider.id } })).toBe(0)
})

test('iptal edilen randevu, saati dolduysa geri açılamaz', async () => {
  const s = await makeSalon('salon-iptal')
  const first = (await s.book()).data
  const patch = (status: string) =>
    call(appointment.PATCH, { token: s.token, method: 'PATCH', params: { id: s.provider.id, appointmentId: first.id }, body: { status } })
  await patch('iptal')
  expect((await s.book()).status).toBe(200)
  expect((await patch('onaylandi')).status).toBe(409)
})

test('işletme panelinden aynı anda girilen iki randevu çakışmaz', async () => {
  const s = await makeSalon('salon-panel')
  const create = () =>
    call(adminBooking.POST, {
      token: s.token, params: { id: s.provider.id },
      body: { staffId: s.staff.id, serviceId: s.service.id, customerName: 'Veli', customerPhone: '05330000000', date: `${tomorrow}T11:00:00` },
    })
  const rs = await Promise.all([create(), create()])
  expect(rs.map((r) => r.status).sort()).toEqual([200, 409])
})
